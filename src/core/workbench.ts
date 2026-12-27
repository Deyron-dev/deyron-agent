import { copyFile, lstat, mkdir, mkdtemp, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Repository } from './discover.ts';
import { git, gitLine, gitRaw, GitError } from './git.ts';

export interface MergeResult {
  clean: boolean;
  tree: string;
  conflictFiles: string[];
}

/** The branch itself prevents its scratch copy from being prepared as asked. */
export class SetupError extends Error {}

/** Stops early when the options are wrong, because that is not the fault of any branch. */
export function checkLinks(root: string, links: string[]): void {
  for (const link of links) {
    if (!existsSync(linkPaths(root, root, link).source)) throw new Error(`Cannot link "${link}": it does not exist in ${root}`);
  }
}

const IDENTITY = ['-c', 'user.name=DEYRON', '-c', 'user.email=deyron@localhost', '-c', 'commit.gpgsign=false'];

/** Settings that change how files are written or read, so scratch copies match the original. */
const COPIED_SETTINGS = new Set([
  'core.autocrlf', 'core.eol', 'core.safecrlf', 'core.filemode', 'core.symlinks', 'core.ignorecase', 'core.precomposeunicode',
  'extensions.objectformat',
]);

const quote = (value: string) => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

/**
 * A scratch repository that borrows the original's objects through Git alternates.
 * Everything DEYRON creates (merges, checkouts) lands here, so the original is only read.
 */
export class Workbench {
  readonly dir: string;
  readonly warnings: string[] = [];
  private readonly repo: Repository;
  private readonly bench: string;
  private readonly settings: Map<string, string>;
  private counter = 0;
  private keep = false;

  private constructor(repo: Repository, dir: string, settings: Map<string, string>) {
    this.repo = repo;
    this.dir = dir;
    this.bench = join(dir, 'b');
    this.settings = settings;
  }

  static async open(repo: Repository): Promise<Workbench> {
    // Short names leave room for deep project paths on Windows.
    const dir = await mkdtemp(join(tmpdir(), 'dy-'));
    try {
      const settings = new Map<string, string>();
      for (const entry of (await git(repo.root, ['config', '--list', '-z'])).split('\0')) {
        const split = entry.indexOf('\n');
        const key = split === -1 ? entry : entry.slice(0, split);
        if (COPIED_SETTINGS.has(key)) settings.set(key, split === -1 ? 'true' : entry.slice(split + 1));
      }
      const workbench = new Workbench(repo, dir, settings);
      await mkdir(join(dir, 'nohooks'));
      await workbench.init(workbench.bench, [join(repo.commonDir, 'objects')]);
      return workbench;
    } catch (error) {
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
      throw error;
    }
  }

  /** Writes an empty repository directly. `git init` plus settings would start Git about eight times per folder. */
  private async init(target: string, objectDirs: string[]): Promise<void> {
    const gitDir = join(target, '.git');
    const info = join(gitDir, 'objects', 'info');
    await mkdir(info, { recursive: true });
    await mkdir(join(gitDir, 'refs'));
    const format = this.settings.get('extensions.objectformat');
    const config = [
      '[core]',
      `repositoryformatversion = ${format ? 1 : 0}`,
      'bare = false',
      'longpaths = true',
      `hooksPath = ${quote(join(this.dir, 'nohooks').replaceAll('\\', '/'))}`,
      ...[...this.settings].filter(([key]) => key.startsWith('core.')).map(([key, value]) => `${key.slice(5)} = ${quote(value)}`),
      '[gc]',
      'auto = 0',
      ...(format ? ['[extensions]', `objectformat = ${format}`] : []),
    ];
    await Promise.all([
      writeFile(join(gitDir, 'HEAD'), 'ref: refs/heads/deyron\n'),
      writeFile(join(gitDir, 'config'), config.join('\n') + '\n'),
      writeFile(join(info, 'alternates'), objectDirs.map((path) => path.replaceAll('\\', '/')).join('\n') + '\n'),
    ]);
    const shallow = join(this.repo.commonDir, 'shallow');
    if (existsSync(shallow)) await copyFile(shallow, join(gitDir, 'shallow'));
  }

  /** Three-way merge in memory: no checkout, no hooks. */
  async merge(ours: string, theirs: string): Promise<MergeResult> {
    const args = ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', ours, theirs];
    const result = await gitRaw(this.bench, args);
    if (result.code !== 0 && result.code !== 1) throw new GitError(args, result);
    const [tree = '', ...files] = result.stdout.split('\0').filter(Boolean);
    return { clean: result.code === 0, tree, conflictFiles: [...new Set(files)] };
  }

  commit(tree: string, parents: string[]): Promise<string> {
    return gitLine(this.bench, [
      ...IDENTITY, 'commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', 'DEYRON scratch merge',
    ]);
  }

  treeOf(commit: string): Promise<string> {
    return gitLine(this.bench, ['rev-parse', `${commit}^{tree}`]);
  }

  async mergeBase(a: string, b: string): Promise<string | null> {
    const result = await gitRaw(this.bench, ['merge-base', a, b]);
    return result.code === 0 ? result.stdout.trim() : null;
  }

  run(args: string[]): Promise<string> {
    return git(this.bench, args);
  }

  /** Content of a file in a commit, or null when it is missing there. */
  async read(commit: string, path: string): Promise<string | null> {
    const result = await gitRaw(this.bench, ['cat-file', 'blob', `${commit}:${path}`]);
    return result.code === 0 ? result.stdout : null;
  }

  /** Folders that belong to other repositories. They stay empty in a scratch copy. */
  async submodules(commit: string): Promise<string[]> {
    return (await this.run(['ls-tree', '-r', '-z', '--full-tree', commit]))
      .split('\0')
      .filter((line) => line.startsWith('160000 '))
      .map((line) => line.slice(line.indexOf('\t') + 1));
  }

  /** A fresh folder with exactly the files of `commit`. */
  async checkout(commit: string, links: string[]): Promise<{ path: string; dispose: () => Promise<void> }> {
    const path = join(this.dir, `r${++this.counter}`);
    const linked: string[] = [];
    const dispose = async () => {
      // Links first: a recursive delete must never reach the real folder behind them.
      try {
        for (const link of linked) await removeLink(link);
      } catch {
        this.keep = true;
        this.warnings.push(`Left a scratch folder in place, because the link inside it could not be removed: ${path}`);
        return;
      }
      try {
        await rm(path, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
      } catch {
        this.warnings.push(`Could not delete a scratch folder, possibly because a process is still using it: ${path}`);
      }
    };
    try {
      await this.init(path, [join(this.bench, '.git', 'objects'), join(this.repo.commonDir, 'objects')]);
      await git(path, ['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', '--force', commit]);
      for (const link of links) {
        const { source, target } = linkPaths(this.repo.root, path, link);
        if (existsSync(target)) throw new SetupError(`Cannot link "${link}": the branch already contains it`);
        await mkdir(dirname(target), { recursive: true });
        await symlink(source, target, 'junction');
        linked.push(target);
      }
    } catch (error) {
      await dispose();
      throw error;
    }
    return { path, dispose };
  }

  async close(): Promise<void> {
    if (this.keep) return;
    try {
      await rm(this.dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    } catch {
      this.warnings.push(`Could not delete the scratch folder: ${this.dir}`);
    }
  }
}

function linkPaths(root: string, checkout: string, link: string): { source: string; target: string } {
  const source = resolve(root, link);
  const inside = relative(root, source);
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) {
    throw new Error(`A linked folder must be inside the repository: ${link}`);
  }
  return { source, target: join(checkout, inside) };
}

async function removeLink(path: string): Promise<void> {
  try {
    if (!(await lstat(path)).isSymbolicLink()) return;
    // Windows junctions are removed as folders, POSIX links as files.
    await (process.platform === 'win32' ? rmdir(path) : unlink(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}
