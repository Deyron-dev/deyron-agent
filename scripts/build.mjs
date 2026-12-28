// Turns the TypeScript sources into JavaScript in dist/, because Node does not run TypeScript from an
// installed package. It uses only what Node itself contains: types are removed, nothing else changes.
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join } from 'node:path';

const root = join(import.meta.dirname, '..');
const dist = join(root, 'dist');
// Node calls this function experimental. That matters to this script only, not to its result.
process.removeAllListeners('warning');

const sources = [
  ...(await readdir(join(root, 'src'), { recursive: true })).filter((name) => name.endsWith('.ts')).map((name) => join('src', name)),
  join('demo', 'sample.ts'),
];
await rm(dist, { recursive: true, force: true });
for (const source of sources) {
  // Git may have written Windows line endings, which break the first line of a program on other systems.
  const text = (await readFile(join(root, source), 'utf8')).replaceAll('\r\n', '\n');
  const code = stripTypeScriptTypes(text, { mode: 'strip' });
  const target = join(dist, source.replace(/\.ts$/, '.js'));
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, code.replace(/(\bfrom\s+|\bimport\s*\(?\s*)'(\.{1,2}\/[^']+)\.ts'/g, "$1'$2.js'"));
}
console.log(`Built ${sources.length} files in dist/`);
