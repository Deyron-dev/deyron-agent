import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { suite, test, type TestContext } from 'node:test';
import { inspect, type InspectOptions } from '../src/core/index.ts';
import { findEditableFolders } from '../src/core/python.ts';
import { Places } from '../src/core/paths.ts';
import { fakeCheck, otherNames, TestRepo, type Files } from './helpers.ts';

const run = (repo: TestRepo, options: Partial<InspectOptions> = {}) =>
  inspect({ repository: repo.dir, check: 'node check.cjs', links: ['node_modules'], ...options });

const DEP = 'node_modules/dep/index.js';
const IGNORE: Files = { '.gitignore': 'node_modules\n.venv\n' };

/** A project that passes while the installed package says 1. */
function project(t: TestContext): TestRepo {
  const repo = new TestRepo(t, { ...IGNORE, 'check.cjs': fakeCheck("if (require('dep') !== 1) fail = 1;") });
  repo.write({ [DEP]: 'module.exports = 1;\n', 'node_modules/other/index.js': '1' });
  repo.branch('a', { 'a.txt': '1' });
  return repo;
}

suite('a saved pass counts only for the exact packages it was made with', { concurrency: 3 }, () => {
  const changes: Record<string, (repo: TestRepo) => void> = {
    edited: (repo) => repo.write({ [DEP]: 'module.exports = 2;\n' }),
    removed: (repo) => rmSync(join(repo.dir, 'node_modules', 'dep'), { recursive: true }),
    'replaced by another version': (repo) => {
      rmSync(join(repo.dir, 'node_modules', 'dep'), { recursive: true });
      repo.write({ [DEP]: 'module.exports = 3;\n' });
    },
  };
  for (const [name, change] of Object.entries(changes)) {
    test(`a package that was ${name}`, async (t) => {
      const repo = project(t);
      assert.equal((await run(repo)).branches[0]?.verdict, 'checked');
      change(repo);
      const status = await run(repo, { run: false });
      assert.equal(status.branches[0]?.verdict, 'unverified', 'status must not show the old pass');
      const again = await run(repo);
      assert.equal(again.stats.reusedResults, 0);
      assert.notEqual(again.branches[0]?.verdict, 'checked');
    });
  }

  test('nothing changed, so the pass is used again, however the folder is spelled', async (t) => {
    const repo = project(t);
    assert.equal((await run(repo)).branches[0]?.verdict, 'checked');
    for (const links of [['node_modules'], ['node_modules/'], ['./node_modules'], ['node_modules', './node_modules/']]) {
      const again = await run(repo, { links });
      assert.equal(again.stats.checkRuns, 0, links.join());
      assert.equal(again.branches[0]?.verdict, 'checked');
    }
  });

  test('a change under another spelling is noticed too', async (t) => {
    const repo = project(t);
    await run(repo, { links: ['node_modules'] });
    repo.write({ [DEP]: 'module.exports = 2;\n' });
    assert.notEqual((await run(repo, { links: ['node_modules/'] })).branches[0]?.verdict, 'checked');
    repo.write({ [DEP]: 'module.exports = 1;\n' });
    // The files say the same as at first, but were installed again: main and the branch both run.
    assert.equal((await run(repo, { links: ['./node_modules'] })).stats.checkRuns, 2);
  });

  test('one linked folder inside another is refused', async (t) => {
    const repo = project(t);
    await assert.rejects(run(repo, { links: ['node_modules', 'node_modules/dep'] }), /one is inside the other/);
  });
});

test('a package that moved or was added is not blamed on the branch', async (t) => {
  const repo = new TestRepo(t, {
    ...IGNORE,
    'package.json': '{"workspaces":["packages/*"]}',
    'packages/lib/package.json': '{"name":"lib","main":"index.js"}',
    'packages/lib/index.js': 'module.exports = 1;\n',
    'check.cjs': fakeCheck("try { if (require('lib') !== 1) fail = 1; if (has('uses-new.txt')) require('fresh'); } catch { fail = 1; }"),
  });
  mkdirSync(join(repo.dir, 'node_modules'));
  symlinkSync(join(repo.dir, 'packages', 'lib'), join(repo.dir, 'node_modules', 'lib'), 'junction');
  repo.branch('adds', { 'uses-new.txt': '1', 'packages/fresh/package.json': '{"name":"fresh","main":"index.js"}', 'packages/fresh/index.js': '1' });
  repo.branch('breaks', { 'packages/lib/index.js': 'module.exports = 2;\n' });
  repo.branch('moves', {
    'packages/lib/package.json': null, 'packages/lib/index.js': null,
    'packages/core/package.json': '{"name":"lib","main":"index.js"}', 'packages/core/index.js': 'module.exports = 1;\n',
  });
  const report = await run(repo);
  const verdicts = Object.fromEntries(report.branches.map((branch) => [branch.name, branch.verdict]));
  assert.deepEqual(verdicts, { adds: 'unverified', breaks: 'blocked', moves: 'unverified' });
  assert.ok(report.branches.find((branch) => branch.name === 'moves')?.reasons.some((reason) => reason.code === 'packages-differ'));
});

test("a tool from the project's own .bin folder runs the version of the branch", async (t) => {
  const repo = new TestRepo(t, {
    ...IGNORE,
    'tool/cli.cjs': fakeCheck(''),
    'package.json': '{}',
  });
  // Launchers as npm writes them, for both kinds of shell.
  repo.write({
    'node_modules/.bin/own-tool.cmd': '@node "%~dp0\\..\\tool\\cli.cjs" %*\r\n',
    'node_modules/.bin/own-tool': '#!/bin/sh\nexec node "$(dirname "$0")/../tool/cli.cjs" "$@"\n',
  });
  if (process.platform !== 'win32') execFileSync('chmod', ['+x', join(repo.dir, 'node_modules/.bin/own-tool')]);
  symlinkSync(join(repo.dir, 'tool'), join(repo.dir, 'node_modules', 'tool'), 'junction');
  repo.branch('breaks-tool', { 'tool/cli.cjs': fakeCheck('fail = 1;') });
  const name = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
  const before = process.env[name];
  t.after(() => { process.env[name] = before; });
  // The same folder can be in PATH under any of its names.
  const names = { 'its own name': repo.dir, ...otherNames(repo) };
  const direct = join(repo.parent, 'bin');
  symlinkSync(join(repo.dir, 'node_modules', '.bin'), direct, 'junction');
  for (const [kind, folder] of [...Object.entries(names).map(([kind, root]) => [kind, join(root, 'node_modules', '.bin')]), ['a link to .bin itself', direct]] as Array<[string, string]>) {
    process.env[name] = `${folder}${delimiter}${before}`;
    const report = await run(repo, { check: 'own-tool', fresh: true });
    assert.equal(report.base.evidence?.outcome, 'passed', kind);
    assert.equal(report.branches[0]?.verdict, 'blocked', kind);
  }
});

const PYTHON = ['python', 'python3'].find((name) => spawnSync(name, ['-c', 'import venv']).status === 0);

test('a Python project installed in editable mode is tested as the branch has it', { skip: PYTHON ? false : 'needs Python' }, async (t) => {
  // Older versions of Python cannot read every folder name from these files, so this one is plain.
  const repo = new TestRepo(t, {
    ...IGNORE,
    'src/shop/__init__.py': 'fee = 5\n',
    'tests/test_fee.py': 'import unittest\nimport shop\nclass Fee(unittest.TestCase):\n    def test_fee(self):\n        self.assertEqual(shop.fee, 5)\n',
  }, 'my project');
  repo.branch('breaks', { 'src/shop/__init__.py': 'fee = 0\n' });
  const environment = join(repo.dir, '.venv');
  execFileSync(PYTHON as string, ['-m', 'venv', '--without-pip', environment]);
  const windows = process.platform === 'win32';
  const python = join(environment, windows ? 'Scripts' : 'bin', windows ? 'python.exe' : 'python');
  // Written as bytes, because Python prints text in the encoding of the console.
  const packages = execFileSync(python, ['-c', "import sys, sysconfig; sys.stdout.buffer.write(sysconfig.get_path('purelib').encode('utf-8'))"], { encoding: 'utf8' });
  const check = `"${python}" -m unittest discover -s tests`;

  const places = await Places.of([repo.dir]);
  for (const [kind, root] of Object.entries({ 'its own name': repo.dir, ...otherNames(repo) })) {
    writeFileSync(join(packages, '__editable__.shop-1.0.pth'), `${join(root, 'src')}\n`);
    assert.deepEqual(await findEditableFolders({}, places), ['src'], kind);
    const plain = await run(repo, { check, links: [], fresh: true });
    assert.equal(plain.base.evidence?.outcome, 'passed', plain.base.evidence?.outputTail);
    assert.equal(plain.branches[0]?.verdict, 'blocked', kind);
  }

  // The form that newer versions of setuptools write.
  writeFileSync(join(packages, '__editable__.shop-1.0.pth'), 'import __editable___shop_1_0_finder\n');
  writeFileSync(join(packages, '__editable___shop_1_0_finder.py'), `import sys\nMAPPING = {'shop': ${JSON.stringify(join(repo.dir, 'src', 'shop'))}}\nfor place in MAPPING.values():\n    sys.path.append(place.rsplit(${JSON.stringify(windows ? '\\' : '/')}, 1)[0])\n`);
  assert.deepEqual(await findEditableFolders({}, places), ['src']);
  const finder = await run(repo, { check, links: [], fresh: true });
  assert.equal(finder.base.evidence?.outcome, 'passed', finder.base.evidence?.outputTail);
  assert.equal(finder.branches[0]?.verdict, 'blocked');
});
