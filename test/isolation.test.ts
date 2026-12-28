import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { suite, test, type TestContext } from 'node:test';
import { openRepository } from '../src/core/discover.ts';
import { inspect, type InspectOptions, type Report } from '../src/core/index.ts';
import { checkLink, openLink } from '../src/core/links.ts';
import { SetupError, Workbench } from '../src/core/workbench.ts';
import { fakeCheck, TestRepo, type Files } from './helpers.ts';

const run = (repo: TestRepo, options: Partial<InspectOptions> = {}): Promise<Report> =>
  inspect({ repository: repo.dir, check: 'node check.cjs', links: ['node_modules'], ...options });
const outcomes = (report: Report) => Object.fromEntries(report.branches.map((item) => [item.name, item.verdict]));
const stored = (repo: TestRepo): unknown[] => {
  const file = join(repo.dir, '.git/deyron/evidence.json');
  return existsSync(file) ? Object.values(JSON.parse(readFileSync(file, 'utf8')).results) : [];
};

const IGNORE: Files = { '.gitignore': 'node_modules\n' };
const DEP = 'node_modules/dep/index.js';
const PAUSE = 'const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);';

suite('a process that one branch leaves behind cannot reach another branch', { concurrency: 3 }, () => {
  /**
   * `a` starts a process that DEYRON cannot see. For a few seconds it rewrites value.txt in the folder of `a`,
   * as soon as the files of `z` are there. `z` runs next and gives it time to do so.
   */
  const leftover = async (t: TestContext, write: string, own: Files, next: Files, options: Partial<InspectOptions>) => {
    const repo = new TestRepo(t, {
      ...IGNORE,
      'value.txt': 'good',
      'stray.cjs': `const fs = require('fs'); const [, , folder, note] = process.argv; fs.writeFileSync(note, 'started');
        setInterval(() => { try { if (fs.existsSync(folder + '/next.txt')) fs.writeFileSync(folder + '/value.txt', '${write}'); } catch {} }, 10);
        setTimeout(() => process.exit(), 6000);`,
      'check.cjs': fakeCheck(`${PAUSE}
        const note = require('path').join(process.env.STRAY_NOTES, 'note');
        if (has('starts.txt') && !has('next.txt')) {
          require('child_process').spawn(process.execPath, [__dirname + '/stray.cjs', __dirname, note],
            { cwd: require('os').tmpdir(), detached: true, stdio: 'ignore', windowsHide: true }).unref();
          for (let i = 0; i < 300 && !has(note); i++) pause(20);
        }
        if (has('next.txt')) { if (!has(note)) fail = 1; pause(700); }
        if (fs.readFileSync('value.txt', 'utf8') !== 'good') fail = 1;`),
    });
    repo.write({ [DEP]: '1' });
    repo.branch('a', { 'starts.txt': '1', ...own });
    repo.branch('z', { 'next.txt': '1', ...next });
    process.env.STRAY_NOTES = repo.parent;
    const report = await run(repo, { env: ['STRAY_NOTES'], ...options });
    assert.equal(existsSync(join(repo.parent, 'note')), true, 'the process never started');
    return outcomes(report);
  };

  // One at a time, because they share an environment variable.
  test('in both directions, with and without a linked folder', async (t) => {
    await t.test('a good branch does not repair a broken one', async (t) =>
      assert.deepEqual(await leftover(t, 'good', {}, { 'value.txt': 'bad' }, {}), { a: 'checked', z: 'blocked' }));
    await t.test('a broken branch does not damage a good one', async (t) =>
      assert.deepEqual(await leftover(t, 'bad', { 'value.txt': 'bad' }, {}, {}), { a: 'blocked', z: 'checked' }));
    await t.test('a good branch does not damage another good one', async (t) =>
      assert.deepEqual(await leftover(t, 'bad', {}, {}, {}), { a: 'checked', z: 'checked' }));
    await t.test('without a linked folder', async (t) =>
      assert.deepEqual(await leftover(t, 'good', {}, { 'value.txt': 'bad' }, { links: [] }), { a: 'checked', z: 'blocked' }));
  });

  test('every run gets a folder that was never used before', async (t) => {
    const repo = new TestRepo(t, {
      ...IGNORE,
      'check.cjs': fakeCheck("fs.appendFileSync(process.env.USED_FOLDERS, __dirname + '\\n'); if (has('fails.txt')) fail = 1;"),
    });
    repo.write({ [DEP]: '1' });
    for (const name of ['a', 'b', 'c']) repo.branch(name, { [`${name}.txt`]: '1' });
    repo.branch('fails', { 'fails.txt': '1' });
    const list = join(repo.parent, 'folders');
    process.env.USED_FOLDERS = list;
    for (const jobs of [1, 3]) {
      writeFileSync(list, '');
      const report = await run(repo, { jobs, fresh: true, env: ['USED_FOLDERS'] });
      assert.deepEqual(outcomes(report), { a: 'checked', b: 'checked', c: 'checked', fails: 'blocked' });
      const folders = readFileSync(list, 'utf8').trim().split('\n');
      assert.equal(folders.length, report.stats.checkRuns);
      // main, four branches, the repeat of the failure, and the good ones together.
      assert.equal(folders.length, 7);
      assert.equal(new Set(folders).size, folders.length);
    }
  });

  test('an edit that puts the old modification time back does not reach the next run', async (t) => {
    const repo = new TestRepo(t, {
      ...IGNORE,
      'check.cjs': fakeCheck(`const file = '${DEP}'; if (fs.readFileSync(file, 'utf8') !== 'AAAA') fail = 1;
        fs.writeFileSync(file, 'BBBB'); fs.utimesSync(file, 1_700_000_000, 1_700_000_000);`),
    });
    repo.write({ [DEP]: 'AAAA' });
    // Whole seconds, because restoring a time read with fractions leaves it slightly different.
    utimesSync(join(repo.dir, DEP), 1_700_000_000, 1_700_000_000);
    repo.branch('a', { 'a.txt': '1' });
    repo.branch('b', { 'b.txt': '1' });
    assert.deepEqual(outcomes(await run(repo)), { a: 'checked', b: 'checked' });
    assert.equal(readFileSync(join(repo.dir, DEP), 'utf8'), 'AAAA');
  });

  test('cleaning up after one branch leaves the folder of another alone', async (t) => {
    const repo = new TestRepo(t, {
      ...IGNORE,
      // `a` links to the folder of `b` while `b` is running, and is cleaned up first.
      'check.cjs': fakeCheck(`${PAUSE}
        const path = require('path'); const above = path.dirname(__dirname);
        const until = (done) => { for (let i = 0; i < 500; i++) { if (done()) return true; pause(20); } fail = 1; return false; };
        const find = (name) => fs.readdirSync(above).map((folder) => path.join(above, folder)).find((folder) => has(path.join(folder, name)));
        if (has('a.txt') && !has('b.txt')) {
          if (until(() => find('b-ready'))) {
            const other = find('b-ready');
            fs.symlinkSync(other, 'to-b', 'junction'); fs.symlinkSync(other, 'node_modules/to-b', 'junction');
            fs.writeFileSync(path.join(other, 'linked'), __dirname);
          }
        } else if (has('b.txt') && !has('a.txt')) {
          fs.writeFileSync('b-ready', '');
          if (until(() => has('linked') && fs.readFileSync('linked', 'utf8'))) {
            const folder = fs.readFileSync('linked', 'utf8');
            until(() => !has(folder));
            if (!has('b.txt') || !has('value.txt') || !has('${DEP}')) fail = 1;
          }
        }`),
      'value.txt': '1',
    });
    repo.write({ [DEP]: '1' });
    repo.branch('a', { 'a.txt': '1' });
    repo.branch('b', { 'b.txt': '1' });
    const report = await run(repo, { jobs: 2 });
    assert.deepEqual(outcomes(report), { a: 'checked', b: 'checked' });
    assert.deepEqual(report.warnings, []);
  });
});

test('a link in a branch on the way to the linked folder is refused, and nothing is created behind it', async (t) => {
  const repo = new TestRepo(t, { '.gitignore': 'packages\n' });
  repo.write({ 'packages/app/node_modules/dep/index.js': '1' });
  const outside = join(repo.parent, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'precious.txt'), 'keep');
  const bench = await Workbench.open(await openRepository(repo.dir));
  try {
    // Windows cannot always check out a link from Git, so this puts one where the checkout would.
    const inner = bench as unknown as { init: (path: string, borrowed: string[]) => Promise<void> };
    const init = inner.init.bind(bench);
    inner.init = async (path, borrowed) => {
      await init(path, borrowed);
      symlinkSync(outside, join(path, 'packages'), 'junction');
    };
    const link = await openLink(repo.dir, 'packages/app/node_modules');
    await assert.rejects(bench.checkout(repo.git('rev-parse', 'main').trim(), [link]), (error) =>
      error instanceof SetupError && /link on the way/.test(error.message));
    assert.deepEqual(readdirSync(outside), ['precious.txt']);
  } finally {
    await bench.close();
  }
  assert.deepEqual(readdirSync(outside), ['precious.txt']);
});

suite('packages that change while DEYRON runs give no result', { concurrency: 3 }, () => {
  const create = (t: TestContext): TestRepo => {
    const repo = new TestRepo(t, { ...IGNORE, 'check.cjs': fakeCheck("if (has('fails.txt')) fail = 1;") });
    repo.write({ [DEP]: 'AAAA', 'node_modules/other/index.js': '1' });
    for (const name of ['a', 'b', 'c', 'd']) repo.branch(name, { [`${name}.txt`]: '1' });
    return repo;
  };
  /** Runs `change` once, right after the run number `after` starts or ends. */
  const changing = (repo: TestRepo, change: () => void, event: 'run-started' | 'run-finished', after: number, options: Partial<InspectOptions> = {}) => {
    let seen = 0;
    return run(repo, { ...options, onEvent: (item) => void (item.type === event && ++seen === after && change()) });
  };
  const nothingTrusted = (repo: TestRepo, report: Report) => {
    assert.deepEqual(outcomes(report), { a: 'unverified', b: 'unverified', c: 'unverified', d: 'unverified' });
    assert.equal(report.base.evidence?.outcome, 'could-not-run');
    assert.equal(report.plan.combinedEvidence, null);
    assert.deepEqual(report.combinations, []);
    assert.match(report.warnings.join('\n'), /"node_modules" changed while DEYRON was running/);
    assert.deepEqual(stored(repo), []);
  };
  const edit = (repo: TestRepo) => () => writeFileSync(join(repo.dir, DEP), 'BBBB');

  for (const jobs of [1, 3]) {
    test(`during the first run, ${jobs} at once`, async (t) => {
      const repo = create(t);
      nothingTrusted(repo, await changing(repo, edit(repo), 'run-started', 1, { jobs }));
    });

    test(`after some branches already passed, ${jobs} at once`, async (t) => {
      const repo = create(t);
      nothingTrusted(repo, await changing(repo, edit(repo), 'run-finished', 3, { jobs }));
      // Nothing changes any more, so the next run is normal and starts from nothing.
      const next = await run(repo, { jobs });
      assert.deepEqual(outcomes(next), { a: 'checked', b: 'checked', c: 'checked', d: 'checked' });
      assert.equal(next.stats.reusedResults, 0);
    });
  }

  test('during the run of all branches together', async (t) => {
    const repo = create(t);
    nothingTrusted(repo, await changing(repo, edit(repo), 'run-started', 6));
  });

  test('an edit of the same size that puts the old modification time back', async (t) => {
    const repo = create(t);
    const file = join(repo.dir, DEP);
    // Whole seconds, so that the time can be put back exactly.
    utimesSync(file, 1_700_000_000, 1_700_000_000);
    const { mtimeMs } = statSync(file);
    nothingTrusted(repo, await changing(repo, () => {
      writeFileSync(file, 'BBBB');
      utimesSync(file, 1_700_000_000, 1_700_000_000);
    }, 'run-started', 2, { jobs: 3 }));
    assert.equal(statSync(file).mtimeMs, mtimeMs);
  });

  test('a package that is added, removed or moved', async (t) => {
    const changes: Array<(repo: TestRepo) => void> = [
      (repo) => repo.write({ 'node_modules/new/index.js': '1' }),
      (repo) => repo.write({ 'node_modules/other/index.js': null }),
      (repo) => renameSync(join(repo.dir, 'node_modules/other'), join(repo.dir, 'node_modules/moved')),
      (repo) => renameSync(join(repo.dir, 'node_modules'), join(repo.dir, '../moved')),
    ];
    await Promise.all(changes.map(async (change) => {
      const repo = create(t);
      nothingTrusted(repo, await changing(repo, () => change(repo), 'run-started', 2, { jobs: 3 }));
    }));
  });

  test('a check that changes the original itself', async (t) => {
    const repo = create(t);
    repo.commit({ 'check.cjs': fakeCheck(`fs.appendFileSync(${JSON.stringify(join(repo.dir, DEP))}, 'X');`) });
    nothingTrusted(repo, await run(repo));
  });

  test('a branch that fails is not blamed either', async (t) => {
    const repo = create(t);
    repo.branch('e', { 'fails.txt': '1' });
    const report = await changing(repo, edit(repo), 'run-finished', 6);
    assert.equal(outcomes(report).e, 'unverified');
    assert.deepEqual(stored(repo), []);
  });

  test('a conflict between branches is still reported', async (t) => {
    const repo = create(t);
    repo.branch('e', { 'same.txt': '1' });
    repo.branch('f', { 'same.txt': '2' });
    const report = await changing(repo, edit(repo), 'run-finished', 2);
    assert.equal(report.pairIssues.filter((issue) => issue.kind === 'conflict').length, 1);
    const reasons = report.branches.flatMap((item) => item.reasons.map((reason) => reason.code));
    assert.equal(reasons.filter((code) => code === 'branch-conflict').length, 1);
  });

  test('results that an earlier run stored are not kept when they can no longer be told apart', async (t) => {
    const repo = create(t);
    // Keeps the state of the folder itself equal, so that only looking inside shows the change.
    repo.write({ 'node_modules/.package-lock.json': '{}' });
    await run(repo);
    assert.notDeepEqual(stored(repo), []);
    // A new branch is needed, because otherwise nothing runs.
    repo.branch('e', { 'e.txt': '1' });
    const report = await changing(repo, edit(repo), 'run-started', 1);
    assert.equal(report.branches.every((item) => item.verdict === 'unverified'), true);
    assert.deepEqual(stored(repo), []);
  });

  test('files outside the linked folder may change', async (t) => {
    const repo = create(t);
    const report = await changing(repo, () => appendFileSync(join(repo.dir, 'notes.txt'), 'x'), 'run-started', 2, { jobs: 3 });
    assert.deepEqual(outcomes(report), { a: 'checked', b: 'checked', c: 'checked', d: 'checked' });
  });

  test('copying does not count as a change', async (t) => {
    const repo = create(t);
    const link = await openLink(repo.dir, 'node_modules');
    const before = await checkLink(link);
    await run(repo, { jobs: 3 });
    assert.deepEqual(await checkLink(link), before);
  });
});

test('a branch that moves a workspace package is not called checked because of the original', async (t) => {
  const repo = new TestRepo(t, {
    ...IGNORE,
    'packages/lib/index.js': 'module.exports = 1;\n',
    'check.cjs': fakeCheck("if (require('lib') !== 1) fail = 1;"),
  });
  const path = join(repo.dir, 'node_modules/lib');
  mkdirSync(dirname(path));
  symlinkSync(join(repo.dir, 'packages/lib'), path, 'junction');
  repo.git('switch', '--quiet', '-c', 'moves');
  repo.git('mv', 'packages/lib', 'packages/core');
  repo.git('commit', '--quiet', '-m', 'Move');
  repo.git('switch', '--quiet', 'main');
  repo.branch('works', { 'a.txt': '1' });
  const result = outcomes(await run(repo));
  assert.equal(result.works, 'checked');
  // The copy still points to the old place. Whether that deserves "blocked" or "unverified" is not settled here.
  assert.notEqual(result.moves, 'checked');
});
