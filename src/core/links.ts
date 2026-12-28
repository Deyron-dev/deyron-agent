import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readdir, readFile, readlink, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { mapLimit } from './git.ts';
import { Places, within } from './paths.ts';

const FILE_JOBS = 32;
const WINDOWS = process.platform === 'win32';
/** Launchers are short text files. Anything larger is a program and is copied as it is. */
const LAUNCHER_LIMIT = 64 * 1024;

/** An installed folder of the user, such as `node_modules`. It is only read. */
export interface LinkedFolder {
  name: string;
  /** Path from the top of the repository. */
  inside: string;
  /** Where its files really are, when the folder is itself a link. */
  source: string;
  /** The top of the repository, as named and as resolved. */
  roots: string[];
}

/** What a folder looks like: path to size and times, or to a link's target. */
export type Snapshot = Map<string, string>;

/** Opens the named folder. The name is written in one way, so that `node_modules/` is not a second folder. */
export async function openLink(root: string, given: string): Promise<LinkedFolder> {
  const named = resolve(root, given);
  const inside = within(root, named) ?? (await (await Places.of([root])).locate(named));
  if (!inside) throw new Error(`A linked folder must be inside the repository: ${given}`);
  const path = join(root, inside);
  const name = inside.replaceAll('\\', '/');
  const info = await stat(path).catch(() => null);
  if (!info) throw new Error(`Cannot link "${name}": it does not exist in ${root}`);
  if (!info.isDirectory()) throw new Error(`Cannot link "${name}": it is not a folder`);
  return { name, inside, source: await realpath(path), roots: [...new Set([root, await realpath(root)])] };
}

/** Opens every named folder once. Refuses one inside another, because it would be copied twice. */
export async function openLinks(root: string, names: string[]): Promise<LinkedFolder[]> {
  const folders: LinkedFolder[] = [];
  for (const name of names) {
    const folder = await openLink(root, name);
    const same = (other: LinkedFolder) => relative(join(root, other.inside), join(root, folder.inside)) === '';
    if (folders.some(same)) continue;
    const outer = folders.find((other) => within(join(root, other.inside), join(root, folder.inside)) ?? within(join(root, folder.inside), join(root, other.inside)));
    if (outer) throw new Error(`Cannot link both "${outer.name}" and "${folder.name}": one is inside the other. Name only the outer one`);
    folders.push(folder);
  }
  return folders;
}

const refuse = (folder: LinkedFolder, why: string) =>
  new Error(`Cannot use --link "${folder.name}": ${why}. Leave out --link, and install what the check needs with --setup instead`);

interface Entry {
  /** Path from the top of the walked folder. */
  path: string;
  kind: 'folder' | 'file' | 'link';
}

/** Everything in a folder, parents first. Links are listed but never followed. */
async function walk(top: string): Promise<Entry[]> {
  const found: Entry[] = [];
  let level = [''];
  while (level.length) {
    const lists = await mapLimit(level, FILE_JOBS, async (folder) =>
      (await readdir(join(top, folder), { withFileTypes: true })).flatMap((entry): Entry[] => {
        const path = join(folder, entry.name);
        if (entry.isSymbolicLink()) return [{ path, kind: 'link' }];
        if (entry.isDirectory()) return [{ path, kind: 'folder' }];
        return entry.isFile() ? [{ path, kind: 'file' }] : [];
      }));
    const entries = lists.flat();
    for (const entry of entries) found.push(entry);
    level = entries.filter((entry) => entry.kind === 'folder').map((entry) => entry.path);
  }
  return found;
}

/**
 * Where a link inside the folder has to point in a scratch copy: into the copied folder, or to the
 * branch's version of a file in the repository. Null when it leads nowhere. Refuses everything else,
 * because the check could then change or test files that do not belong to the branch.
 */
async function redirect(folder: LinkedFolder, path: string, checkout: string): Promise<string | null> {
  const from = join(folder.source, path);
  const place = (target: string): string | null => {
    const own = within(folder.source, target);
    if (own !== null) return join(checkout, folder.inside, own);
    for (const root of folder.roots) {
      const other = within(root, target);
      if (other !== null) return join(checkout, other);
    }
    return null;
  };
  const named = place(resolve(dirname(from), await readlink(from)));
  if (named) return named;
  const real = await realpath(from).catch(() => null);
  if (!real) return null;
  const placed = place(real);
  if (!placed) throw refuse(folder, `"${path}" in it is a link to ${real}, which is outside the repository`);
  return placed;
}

/** Finds what cannot be copied faithfully, before anything runs. Returns what the folder looks like now. */
export async function checkLink(folder: LinkedFolder): Promise<Snapshot> {
  const before = await describe(folder.source);
  const entries = await walk(folder.source);
  const python = entries.find((entry) => basename(entry.path) === 'pyvenv.cfg');
  if (python) {
    throw refuse(folder, `"${python.path}" shows that it is a Python environment. Its programs name their original location, so the check could use your files instead of the branch's`);
  }
  await mapLimit(entries.filter((entry) => entry.kind === 'link'), FILE_JOBS, (entry) => redirect(folder, entry.path, folder.source));
  return before;
}

/** Copies the folder into a scratch copy at `checkout`. The original is only read. */
export async function copyLink(folder: LinkedFolder, checkout: string): Promise<void> {
  const target = join(checkout, folder.inside);
  const entries = await walk(folder.source);
  await mkdir(target);
  for (const entry of entries) if (entry.kind === 'folder') await mkdir(join(target, entry.path));
  const names = launcherNames(folder, checkout);
  const places = await Places.of(folder.roots);
  await mapLimit(entries.filter((entry) => entry.kind === 'file'), FILE_JOBS, async ({ path }) => {
    const to = join(target, path);
    await copyFile(join(folder.source, path), to);
    if (basename(dirname(path)) === '.bin') await renameInLauncher(to, names, places, checkout);
  });
  await mapLimit(entries.filter((entry) => entry.kind === 'link'), FILE_JOBS, async ({ path }) => {
    const to = await redirect(folder, path, checkout);
    if (to) await makeLink(folder, path, to, join(target, path));
  });
}

async function makeLink(folder: LinkedFolder, path: string, to: string, at: string): Promise<void> {
  const isFile = await stat(join(folder.source, path)).then((info) => info.isFile(), () => false);
  if (!WINDOWS) return symlink(relative(dirname(at), to) || '.', at);
  if (!isFile) return symlink(to, at, 'junction');
  try {
    await symlink(to, at, 'file');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    throw refuse(folder, `"${path}" in it is a link to a file, and Windows allows those only in Developer Mode`);
  }
}

/** Ways in which a launcher can write the repository's path, with the same way for the scratch copy. */
function launcherNames(folder: LinkedFolder, checkout: string): Array<[RegExp, string]> {
  const forms = (path: string): string[] => {
    if (!WINDOWS) return [path];
    const slashes = path.replaceAll('\\', '/');
    const unix = slashes.replace(/^([a-z]):/i, (_, drive: string) => `/${drive.toLowerCase()}`);
    return [path, slashes, `/mnt${unix}`, `/proc/cygdrive${unix}`, unix];
  };
  const wanted = forms(checkout);
  return folder.roots.flatMap((root) => forms(root).map((form, index): [RegExp, string] => [
    new RegExp(`(?<![\\w/\\\\])${form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[\\\\/"':;\\s]|$)`, WINDOWS ? 'gi' : 'g'),
    wanted[index] as string,
  ]));
}

/** pnpm's launchers list folders of the original, where another version of a workspace package could be found. */
async function renameInLauncher(path: string, names: Array<[RegExp, string]>, places: Places, checkout: string): Promise<void> {
  if ((await stat(path)).size > LAUNCHER_LIMIT) return;
  const bytes = await readFile(path);
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes)) return;
  const renamed = await renameOthers(names.reduce((result, [from, to]) => result.replace(from, () => to), text), places, checkout);
  if (renamed !== text) await writeFile(path, renamed);
}

/** Absolute paths in a launcher, up to a character that separates paths. On Windows also as Unix shells there write them. */
const WRITTEN_PATH = WINDOWS
  ? /(?<![\w/\\.$}%~])(?:[a-z]:[\\/]|(?:\/mnt|\/proc\/cygdrive)?\/[a-z]\/)(?:(?!\s(?:[a-z]:)?[\\/])[^"';:*?<>|\r\n])+/gi
  : /(?<![\w/\\.$}])\/(?:(?!\s\/)[^"';:\r\n])+/g;

/** Finds the repository under any other name it has, which only the file system can tell. */
async function renameOthers(text: string, places: Places, checkout: string): Promise<string> {
  let result = '';
  let done = 0;
  for (const { 0: written, index } of text.matchAll(WRITTEN_PATH)) {
    const unix = WINDOWS ? /^((?:\/mnt|\/proc\/cygdrive)?)\/([a-z])\//i.exec(written) : null;
    const native = unix ? `${unix[2]}:/${written.slice(unix[0].length)}` : written;
    // Everything up to a separator can be the repository, so the names are tried from the longest to the shortest.
    for (let end = native.length; end > 0; end = Math.max(native.lastIndexOf('/', end - 1), native.lastIndexOf('\\', end - 1))) {
      const name = native.slice(0, end).trimEnd();
      if (!isAbsolute(name) || !(await places.isRoot(name))) continue;
      const slashes = checkout.replaceAll('\\', '/');
      const to = unix ? `${unix[1]}/${slashes.charAt(0).toLowerCase()}${slashes.slice(2)}` : name.includes('\\') ? checkout : slashes;
      const length = name.length + (written.length - native.length);
      result += text.slice(done, index) + to;
      done = index + length;
      break;
    }
  }
  return result + text.slice(done);
}

/** A fingerprint of the exact state of the folders. Any edit, install or removal in them changes it. */
export function fingerprint(installed: Map<LinkedFolder, Snapshot>): string {
  if (!installed.size) return '';
  const state = [...installed].map(([folder, snapshot]) => [folder.name, [...snapshot].sort(([a], [b]) => (a < b ? -1 : 1))]);
  return `state|${createHash('sha256').update(JSON.stringify(state)).digest('hex')}`;
}

export async function describe(top: string): Promise<Snapshot> {
  return new Map(await mapLimit(await walk(top), FILE_JOBS, async ({ path, kind }): Promise<[string, string]> => {
    if (kind === 'folder') return [path, kind];
    if (kind === 'link') return [path, `link ${await readlink(join(top, path))}`];
    const info = await lstat(join(top, path));
    return [path, `${info.size} ${info.mtimeMs} ${info.ctimeMs}`];
  }));
}

/** Names something in the folder that is not as it was, or null. The change time also shows an edit that restores the modification time. */
export async function findChange(folder: LinkedFolder, before: Snapshot): Promise<string | null> {
  try {
    if ((await realpath(join(folder.roots[0] as string, folder.inside))) !== folder.source) return folder.name;
    const now = await describe(folder.source);
    for (const [path, state] of before) if (now.get(path) !== state) return join(folder.name, path);
    for (const path of now.keys()) if (!before.has(path)) return join(folder.name, path);
    return null;
  } catch {
    // Something disappeared while it was being read.
    return folder.name;
  }
}

/** True when nothing on the way from `checkout` to `inside` is a link, so the path cannot lead elsewhere. */
export async function leadsStraight(checkout: string, inside: string): Promise<boolean> {
  try {
    return within(join(await realpath(checkout), inside), await realpath(join(checkout, inside))) === '';
  } catch {
    return false;
  }
}
