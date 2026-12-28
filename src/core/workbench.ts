import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Repository } from './discover.ts';
import { git, gitLine, gitRaw, GitError } from './git.ts';
import { copyLink, leadsStraight, type LinkedFolder } from './links.ts';

export interface MergeResult {
  clean: boolean;
  tree: string;
  conflictFiles: string[];
}

/** The branch itself prevents its scratch copy from being prepared as asked. */
export class SetupError extends Error {}

const IDENTITY = ['-c', 'user.name=DEYRON', '-c', 'user.email=deyron@localhost', '-c', 'commit.gpgsign=false'];

/** Settings that change how files are written or read, so scratch copies match the original. */
const COPIED_SETTINGS = new Set([
  'core.autocrlf', 'core.eol', 'core.safecrlf', 'core.filemode', 'core.symlinks', 'core.ignorecase', 'core.precomposeunicode', 'core.attributesfile',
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
  /** Part of the history was never fetched. */
  readonly shallow: boolean;
  /** Files can be missing until Git fetches them, which DEYRON never does. */
  readonly partial: boolean;
  private readonly repo: Repository;
  private readonly bench: string;
  private readonly settings: Map<string, string>;
  private counter = 0;

  private constructor(repo: Repository, dir: string, settings: Map<string, string>, partial: boolean) {
    this.repo = repo;
    this.shallow = existsSync(join(repo.commonDir, 'shallow'));
    this.partial = partial;
    this.dir = dir;
    this.bench = join(dir, 'b');
    this.settings = settings;
  }

  static async open(repo: Repository): Promise<Workbench> {
    // Short names leave room for deep project paths on Windows.
    const dir = await mkdtemp(join(tmpdir(), 'dy-'));
    try {
      const settings = new Map<string, string>();
      let partial = false;
      for (const entry of (await git(repo.root, ['config', '--list', '-z'])).split('\0')) {
        const split = entry.indexOf('\n');
        const key = split === -1 ? entry : entry.slice(0, split);
        partial ||= /^(?:extensions\.partialclone|remote\..*\.promisor)$/.test(key);
        if (COPIED_SETTINGS.has(key)) settings.set(key, split === -1 ? 'true' : entry.slice(split + 1));
      }
      const workbench = new Workbench(repo, dir, settings, partial);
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
    if (this.shallow) await copyFile(join(this.repo.commonDir, 'shallow'), join(gitDir, 'shallow'));
    const attributes = join(this.repo.commonDir, 'info', 'attributes');
    if (existsSync(attributes)) {
      await mkdir(join(gitDir, 'info'));
      await copyFile(attributes, join(gitDir, 'info', 'attributes'));
    }
  }

  /** Three-way merge in memory: no checkout, no hooks. */
  async merge(ours: string, theirs: string): Promise<MergeResult> {
    // Without files on disk, Git has to be told where the rules in `.gitattributes` are.
    const rules = this.repo.readsAttributes ? [`--attr-source=${ours}`] : [];
    const args = [...rules, 'merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', ours, theirs];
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

  /** Files of a commit that a partial clone has not fetched yet. */
  async missingFiles(commit: string): Promise<number> {
    if (!this.partial) return 0;
    const objects = await this.run(['rev-list', '--objects', '--no-walk', '--missing=print', commit]);
    return objects.split('\n').filter((line) => line.startsWith('?')).length;
  }

  /** `commit` with the files at `paths` as they are in `from`. Null when that changes nothing. */
  async withFilesFrom(commit: string, from: string, paths: Set<string>): Promise<string | null> {
    const entries = (await this.run(['ls-tree', '-r', '-z', '--full-tree', from]))
      .split('\0')
      .filter((line) => paths.has(line.slice(line.indexOf('\t') + 1)));
    if (!entries.length) return null;
    const env = { GIT_INDEX_FILE: join(this.dir, `i${++this.counter}`) };
    const index = async (args: string[], input?: string) => {
      const result = await gitRaw(this.bench, args, input, { env });
      if (result.code !== 0) throw new GitError(args, result);
      return result.stdout.trim();
    };
    await index(['read-tree', commit]);
    await index(['update-index', '--replace', '-z', '--index-info'], entries.join('\0') + '\0');
    const tree = await index(['write-tree']);
    return tree === (await this.treeOf(commit)) ? null : this.commit(tree, [commit]);
  }

  /** Folders that belong to other repositories. They stay empty in a scratch copy. */
  async submodules(commit: string): Promise<string[]> {
    return (await this.run(['ls-tree', '-r', '-z', '--full-tree', commit]))
      .split('\0')
      .filter((line) => line.startsWith('160000 '))
      .map((line) => line.slice(line.indexOf('\t') + 1));
  }

  /**
   * A fresh folder with exactly the files of `commit`, plus copies of the linked folders. Its path is never used
   * again, because a process that an earlier run left behind could still change what is there.
   */
  async checkout(commit: string, links: LinkedFolder[]): Promise<{ path: string; dispose: () => Promise<void> }> {
    const path = join(this.dir, `r${++this.counter}`);
    const dispose = async () => {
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
        const target = join(path, link.inside);
        if (existsSync(target)) throw new SetupError(`Cannot link "${link.name}": the branch already contains it`);
        // A branch can contain a link that leads out of the scratch folder, so nothing is created before this is known.
        let above = dirname(link.inside);
        while (!existsSync(join(path, above))) above = dirname(above);
        if (!(await leadsStraight(path, above))) throw new SetupError(`Cannot link "${link.name}": the branch has a link on the way to it`);
        await mkdir(dirname(target), { recursive: true });
        await copyLink(link, path);
      }
    } catch (error) {
      await dispose();
      throw error;
    }
    return { path, dispose };
  }

  async close(): Promise<void> {
    try {
      await rm(this.dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    } catch {
      this.warnings.push(`Could not delete the scratch folder: ${this.dir}`);
    }
  }
}
