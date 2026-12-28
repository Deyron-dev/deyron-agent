import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Places } from '../src/core/paths.ts';
import { findEditableFolders } from '../src/core/python.ts';
import { openLink } from '../src/core/links.ts';
import { openRepository } from '../src/core/discover.ts';
import { Workbench } from '../src/core/workbench.ts';
import { otherNames, TestRepo } from './helpers.ts';

test('a folder is recognised under every name it has', async (t) => {
  const repo = new TestRepo(t, { 'packages/lib/index.js': '1' });
  const names = otherNames(repo);
  const places = await Places.of([repo.dir]);
  for (const root of [repo.dir, ...Object.values(names)]) {
    assert.equal(await places.locate(root), '');
    assert.equal(await places.locate(join(root, 'packages', 'lib')), join('packages', 'lib'));
    assert.equal(await places.locate(join(root, 'does', 'not', 'exist')), join('does', 'not', 'exist'));
    // The other way round: the repository was opened under this name.
    assert.equal(await (await Places.of([root])).locate(join(repo.dir, 'packages')), 'packages');
    assert.equal((await openLink(repo.dir, join(root, 'packages'))).name, 'packages');
  }
  const deep = join(repo.parent, 'deep');
  symlinkSync(join(repo.dir, 'packages'), deep, 'junction');
  assert.equal(await places.locate(join(deep, 'lib')), join('packages', 'lib'));
  // Only where the file system itself takes both for one folder.
  const upper = repo.dir.toUpperCase();
  assert.equal(await places.locate(join(upper, 'x')), existsSync(upper) ? 'x' : null);
});

test('other folders are not mistaken for the repository', async (t) => {
  const repo = new TestRepo(t, { 'a.txt': '1' });
  const neighbour = `${repo.dir} 2`;
  mkdirSync(neighbour);
  const places = await Places.of([repo.dir]);
  for (const path of [neighbour, repo.parent, join(repo.dir, '..', 'x'), tmpdir(), 'relative', '']) assert.equal(await places.locate(path), null, path);
  // A folder of the project that is really somewhere else keeps its place in the project.
  symlinkSync(neighbour, join(repo.dir, 'node_modules'), 'junction');
  assert.equal(await places.locate(join(repo.dir, 'node_modules', '.bin')), join('node_modules', '.bin'));
  // With a working copy inside another one, the inner one counts.
  const inner = join(repo.dir, 'worktrees', 'one');
  mkdirSync(inner, { recursive: true });
  assert.equal(await (await Places.of([repo.dir, inner])).locate(join(inner, 'src')), 'src');
});

test('scratch folders have one name, also when the temporary folder has two', async (t) => {
  const repo = new TestRepo(t, { 'a.txt': '1' });
  mkdirSync(join(repo.parent, 'real temp'));
  const link = join(repo.parent, 'temp');
  symlinkSync(join(repo.parent, 'real temp'), link, 'junction');
  const names = process.platform === 'win32' ? ['TEMP', 'TMP'] : ['TMPDIR'];
  const before = names.map((name) => process.env[name]);
  for (const name of names) process.env[name] = link;
  try {
    const bench = await Workbench.open(await openRepository(repo.dir));
    try {
      assert.equal(bench.dir, realpathSync.native(bench.dir));
    } finally {
      await bench.close();
    }
  } finally {
    names.forEach((name, index) => {
      if (before[index] === undefined) delete process.env[name];
      else process.env[name] = before[index];
    });
  }
});

test('editable installs are found when Python wrote the path in an older encoding', async (t) => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'deyron-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'prøject');
  const packages = join(root, '.venv', 'Lib', 'site-packages');
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(packages, { recursive: true });
  writeFileSync(join(root, '.venv', 'pyvenv.cfg'), '');
  const places = await Places.of([root]);
  for (const encoding of ['utf8', 'latin1'] as const) {
    writeFileSync(join(packages, 'shop.pth'), Buffer.from(`${join(root, 'src')}\n`, encoding));
    assert.deepEqual(await findEditableFolders({}, places), ['src'], encoding);
  }
});
