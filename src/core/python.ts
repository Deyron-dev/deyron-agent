import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { inside } from './links.ts';

/**
 * `pip install -e .` makes a Python environment load a project from the user's own folder. A check in
 * a scratch copy would then test those files, whatever the branch contains. This finds such folders,
 * as paths inside the repository, so that the branch's own copy of them can be put first.
 */
export async function findEditableFolders(env: NodeJS.ProcessEnv, roots: string[]): Promise<string[]> {
  const path = Object.entries(env).find(([name]) => name.toLowerCase() === 'path')?.[1] ?? '';
  const environments = new Set(
    [env['VIRTUAL_ENV'] ?? '', ...path.split(delimiter).map((folder) => dirname(folder)), ...roots.flatMap((root) => [join(root, '.venv'), join(root, 'venv')])]
      .filter((folder) => folder && isAbsolute(folder) && existsSync(join(folder, 'pyvenv.cfg'))),
  );
  const found = new Set<string>();
  const add = (folder: string) => {
    if (!isAbsolute(folder)) return;
    const place = inside(roots, folder);
    if (place !== null) found.add(place.replaceAll('\\', '/'));
  };
  for (const packages of (await Promise.all([...environments].map(packageFolders))).flat()) {
    for (const file of await readdir(packages).catch(() => [])) {
      const own = file.endsWith('.pth');
      if (!own && !/^__editable__.*\.py$/.test(file)) continue;
      const text = await readFile(join(packages, file), 'utf8').catch(() => '');
      if (own) text.split(/\r?\n/).filter((line) => !/^\s*(?:#|import\s)/.test(line)).forEach((line) => add(line.trim()));
      // Newer tools write a small program that maps each package to its folder.
      else for (const [, , quoted = ''] of text.matchAll(/(['"])((?:\\.|(?!\1).)*)\1/g)) {
        const target = quoted.replaceAll('\\\\', '\\');
        if (isAbsolute(target)) add(existsSync(join(target, '__init__.py')) ? dirname(target) : target);
      }
    }
  }
  return [...found].sort();
}

async function packageFolders(environment: string): Promise<string[]> {
  const versions = (await readdir(join(environment, 'lib')).catch(() => [])).filter((name) => /^python/i.test(name));
  return [join(environment, 'Lib', 'site-packages'), ...versions.map((name) => join(environment, 'lib', name, 'site-packages'))].filter((path) => existsSync(path));
}
