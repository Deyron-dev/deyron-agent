import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import type { Places } from './paths.ts';

/** Older versions of Python write these files in the encoding of the computer. A wrong guess names a folder that does not exist. */
const ENCODINGS = ['windows-1252', 'windows-1250', 'windows-1251', 'windows-1253', 'windows-1254', 'shift_jis', 'gbk', 'big5', 'euc-kr'];

function decode(bytes: Buffer): string[] {
  const text = bytes.toString('utf8');
  return Buffer.from(text).equals(bytes) ? [text] : ENCODINGS.map((name) => new TextDecoder(name).decode(bytes));
}

/**
 * `pip install -e .` makes a Python environment load a project from the user's own folder. A check in
 * a scratch copy would then test those files, whatever the branch contains. This finds such folders,
 * as paths inside the repository, so that the branch's own copy of them can be put first.
 */
export async function findEditableFolders(env: NodeJS.ProcessEnv, places: Places): Promise<string[]> {
  const path = Object.entries(env).find(([name]) => name.toLowerCase() === 'path')?.[1] ?? '';
  const environments = new Set(
    [env['VIRTUAL_ENV'] ?? '', ...path.split(delimiter).map((folder) => dirname(folder)), ...places.roots.flatMap((root) => [join(root, '.venv'), join(root, 'venv')])]
      .filter((folder) => folder && isAbsolute(folder) && existsSync(join(folder, 'pyvenv.cfg'))),
  );
  const found = new Set<string>();
  const add = async (folder: string) => {
    if (!isAbsolute(folder)) return;
    const place = await places.locate(folder);
    if (place !== null) found.add(place.replaceAll('\\', '/'));
  };
  for (const packages of (await Promise.all([...environments].map(packageFolders))).flat()) {
    for (const file of await readdir(packages).catch(() => [])) {
      const own = file.endsWith('.pth');
      if (!own && !/^__editable__.*\.py$/.test(file)) continue;
      const versions = decode(await readFile(join(packages, file)).catch(() => Buffer.alloc(0)));
      for (const text of versions) {
        const certain = versions.length === 1;
        if (own) {
          for (const line of text.split(/\r?\n/)) if (!/^\s*(?:#|import\s)/.test(line) && (certain || existsSync(line.trim()))) await add(line.trim());
          continue;
        }
        // Newer tools write a small program that maps each package to its folder.
        for (const [, , quoted = ''] of text.matchAll(/(['"])((?:\\.|(?!\1).)*)\1/g)) {
          const target = quoted.replaceAll('\\\\', '\\');
          if (isAbsolute(target) && (certain || existsSync(target))) await add(existsSync(join(target, '__init__.py')) ? dirname(target) : target);
        }
      }
    }
  }
  return [...found].sort();
}

async function packageFolders(environment: string): Promise<string[]> {
  const versions = (await readdir(join(environment, 'lib')).catch(() => [])).filter((name) => /^python/i.test(name));
  return [join(environment, 'Lib', 'site-packages'), ...versions.map((name) => join(environment, 'lib', name, 'site-packages'))].filter((path) => existsSync(path));
}
