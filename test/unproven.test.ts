import assert from 'node:assert/strict';
import { suite, test } from 'node:test';
import { inspect, type Report } from '../src/core/index.ts';
import { fakeCheck, TestRepo } from './helpers.ts';

// A branch whose check succeeds without running any test proves nothing. It must not change what is said about others.

const run = (repo: TestRepo) => inspect({ repository: repo.dir, check: 'node check.js' });
const verdicts = (report: Report) => Object.fromEntries(report.branches.map((item) => [item.name, item.verdict]));
const testsRun = (report: Report) => Object.fromEntries(report.branches.map((item) => [item.name, item.evidence?.tests?.executed]));
const clashes = (report: Report) =>
  report.pairIssues.filter((issue) => issue.kind === 'breaks-together').map((issue) => issue.branches.toSorted());
/** Ends the check successfully, with zero tests, when `path` is present. */
const noTestsWith = (path: string) => `if (has('${path}')) { console.log('# tests 0'); process.exit(0); }`;

suite('a branch without tests does not affect other branches', { concurrency: 2 }, () => {
  test('it does not hide that two other branches break together', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck(`${noTestsWith('c')} if (has('a') && has('b')) fail = 1;`) });
    repo.branch('a', { a: '1' });
    repo.branch('b', { b: '2' });
    const without = await run(repo);
    assert.deepEqual(verdicts(without), { a: 'checked', b: 'blocked' }, 'the clash is found without c');
    assert.deepEqual(clashes(without), [['a', 'b']]);

    repo.branch('c', { c: '3' });
    const report = await run(repo);
    assert.deepEqual(testsRun(report), { a: 3, b: 3, c: 0 });
    assert.deepEqual(verdicts(report), { a: 'checked', b: 'blocked', c: 'unverified' }, 'c changes nothing for a and b');
    assert.deepEqual(clashes(report), [['a', 'b']]);
  });

  test('a branch that runs only some of the tests does not hide it either', async (t) => {
    const someTests = "if (has('c')) { console.log('# tests 1\\n# fail 0'); process.exit(0); }";
    const repo = new TestRepo(t, { 'check.js': fakeCheck(`${someTests} if (has('a') && has('b')) fail = 1;`) });
    repo.branch('a', { a: '1' });
    repo.branch('b', { b: '2' });
    const without = await run(repo);
    assert.deepEqual(verdicts(without), { a: 'checked', b: 'blocked' }, 'the clash is found without c');

    repo.branch('c', { c: '3' });
    const report = await run(repo);
    assert.deepEqual(testsRun(report), { a: 3, b: 3, c: 1 });
    assert.deepEqual(verdicts(report), { a: 'checked', b: 'blocked', c: 'needs-decision' }, 'c changes nothing for a and b');
    assert.deepEqual(clashes(report), [['a', 'b']]);
  });

  test('it does not take the place of a tested branch that it conflicts with', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck(noTestsWith('empty')), 'shared.txt': 'base\n' });
    // More changed lines, so size alone would put this branch last.
    repo.branch('healthy', { 'shared.txt': 'healthy\n', 'feature.txt': 'line\n'.repeat(10) });
    assert.deepEqual(verdicts(await run(repo)), { healthy: 'checked' }, 'nothing is wrong with it alone');

    repo.branch('empty', { 'shared.txt': 'empty\n', empty: '1' });
    const report = await run(repo);
    assert.deepEqual(testsRun(report), { healthy: 3, empty: 0 });
    assert.equal(verdicts(report)['healthy'], 'checked');
    assert.notEqual(verdicts(report)['empty'], 'checked');
    assert.deepEqual(report.plan.order, ['healthy']);
    assert.deepEqual(report.pairIssues.map((issue) => issue.kind), ['conflict'], 'the conflict is still reported');
  });

  test('an unrelated alert does not excuse tests that disappear when branches are merged', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck("if (has('a') && has('b')) tests = 1;"), 'old.test.js': "test('old', () => assert(1));\n" });
    // The alert is about a deleted file. Alone, a still runs as many tests as main.
    repo.branch('a', { a: '1', 'old.test.js': null });
    repo.branch('b', { b: '2' });
    const report = await run(repo);
    assert.deepEqual(testsRun(report), { a: 3, b: 3 });
    const alerts = report.branches.flatMap((item) => item.findings.filter((finding) => finding.level === 'alert').map((finding) => [item.name, finding.code]));
    assert.deepEqual(alerts, [['a', 'tests-removed']]);
    assert.equal(report.plan.combinedEvidence?.tests?.executed, 1, 'two tests are lost together');
    assert.deepEqual(verdicts(report), { a: 'needs-decision', b: 'needs-decision' });
    assert.doesNotMatch(report.plan.summary, /check passes/);
  });

  test('the plan does not claim a plain pass when fewer tests ran', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck("if (has('c')) tests = 1;") });
    for (const name of ['a', 'b', 'c']) repo.branch(name, { [name]: '1' });
    const report = await run(repo);
    assert.deepEqual(testsRun(report), { a: 3, b: 3, c: 1 });
    assert.deepEqual(verdicts(report), { a: 'checked', b: 'checked', c: 'needs-decision' });
    assert.deepEqual(report.plan.order, ['a', 'b', 'c']);
    assert.equal(report.plan.combinedEvidence?.tests?.executed, 1);
    assert.doesNotMatch(report.plan.summary, /check passes/);
    assert.match(report.plan.summary, /only 1 test ran, down from 3/);
  });
});

/** Every claim must rest on a run of exactly the branches it names. */
const claimsMatchRuns = (report: Report) => {
  for (const { kind, branches, evidence } of report.pairIssues) {
    if (kind !== 'breaks-together') continue;
    assert.equal(evidence?.outcome, 'failed');
    assert.deepEqual(evidence?.tested.branches.map((item) => item.name).toSorted(), branches.toSorted(), 'only branches in the failing run are blamed');
  }
  assert.deepEqual(report.plan.combinedEvidence?.tested.branches.map((item) => item.name), report.plan.order, 'the plan rests on a run of its own branches');
};

suite('what is said about branches together matches what was run', { concurrency: 2 }, () => {
  test('a step that loses tests is not a passed step', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck("if (has('a') && has('b') && !has('c')) tests = 1;") });
    for (const name of ['a', 'b', 'c']) repo.branch(name, { [name]: '1' });
    const report = await inspect({ repository: repo.dir, check: 'node check.js', eachStep: true });
    assert.deepEqual(report.plan.order, ['a', 'b', 'c']);
    assert.equal(report.plan.combinedEvidence?.tests?.executed, 3, 'all together nothing is lost');
    assert.equal(report.plan.steps, 'breaks-on-the-way');
    assert.match(report.plan.caution ?? '', /after merging a, b/i);
    // The stored result of that step must not count as a pass later either.
    assert.equal((await run(repo)).plan.steps, 'whole-group-only');
  });

  test('tests that a branch adds must not disappear when it is merged with others', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck("if (has('a') && !has('b')) tests = 5;") });
    repo.branch('a', { a: '1' });
    repo.branch('b', { b: '2' });
    const report = await run(repo);
    assert.deepEqual(testsRun(report), { a: 5, b: 3 });
    assert.deepEqual(verdicts(report), { a: 'needs-decision', b: 'needs-decision' });
    assert.match(report.plan.summary, /only 3 tests ran, down from 5 with a alone/);
  });

  test('lost tests are noticed when main shows no test count', async (t) => {
    const noCount = "if (!['a', 'b', 'c'].some(has)) process.exit(0);";
    const someTests = "if (has('c')) { console.log('# tests 1'); process.exit(0); }";
    const repo = new TestRepo(t, { 'check.js': fakeCheck(`${noCount} ${someTests} if (has('a') && has('b')) fail = 1;`) });
    for (const name of ['a', 'b', 'c']) repo.branch(name, { [name]: '1' });
    const report = await run(repo);
    assert.equal(report.base.evidence?.tests, null);
    assert.deepEqual(testsRun(report), { a: 3, b: 3, c: 1 });
    assert.deepEqual(verdicts(report), { a: 'needs-decision', b: 'needs-decision', c: 'needs-decision' });
    assert.doesNotMatch(report.plan.summary, /check passes/);
  });

  test('a larger set is not accepted on a run that left one of its branches out', async (t) => {
    const someTests = "if (has('c')) { console.log('# tests 1'); process.exit(0); }";
    const repo = new TestRepo(t, {
      'check.js': fakeCheck(`${someTests} if (has('a') && (has('b') || has('d'))) fail = 1; else if (has('b') && has('d')) tests = 1;`),
    });
    for (const name of ['a', 'b', 'c', 'd']) repo.branch(name, { [name]: '1' });
    const report = await run(repo);
    claimsMatchRuns(report);
    assert.deepEqual(clashes(report), [['a', 'b'], ['a', 'd']]);
    assert.deepEqual(verdicts(report), { a: 'checked', b: 'blocked', c: 'needs-decision', d: 'blocked' });
    assert.deepEqual(report.plan.order, ['a', 'c']);
  });

  test('a weak branch is not blamed for a failure of others', async (t) => {
    // c alone runs one test. d is built on c and runs all of them again. Only a, b and d together fail.
    const someTests = "if (has('c') && !has('d')) { console.log('# tests 1'); process.exit(0); }";
    const repo = new TestRepo(t, { 'check.js': fakeCheck(`${someTests} if (has('a') && has('b') && has('d')) fail = 1;`) });
    repo.branch('a', { a: '1' });
    repo.branch('c', { c: '1' });
    repo.git('switch', '--quiet', '-c', 'd', 'c');
    repo.commit({ d: '1' });
    repo.git('switch', '--quiet', 'main');
    // The largest, so it is added when c is already in.
    repo.branch('b', { b: 'line\n'.repeat(6) });
    const report = await run(repo);
    claimsMatchRuns(report);
    assert.deepEqual(clashes(report), [['a', 'b', 'd']]);
    assert.deepEqual(report.plan.order, ['a', 'c', 'd']);
    assert.deepEqual([verdicts(report)['b'], verdicts(report)['c']], ['blocked', 'needs-decision']);
  });

  test('after an interrupted run, a branch without a combined result is not called checked', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck("if (has('b') && has('c')) fail = 1;") });
    for (const name of ['a', 'b', 'c']) repo.branch(name, { [name]: '1' });
    const stop = new AbortController();
    await assert.rejects(inspect({
      repository: repo.dir, check: 'node check.js', signal: stop.signal,
      onEvent: (event) => { if (event.type === 'run-finished' && event.label === 'a + b + c') stop.abort(); },
    }));
    const report = await inspect({ repository: repo.dir, check: 'node check.js', run: false });
    assert.equal(report.stats.checkRuns, 0);
    assert.deepEqual(report.plan.order, ['a']);
    assert.deepEqual(verdicts(report), { a: 'checked', b: 'unverified', c: 'unverified' });
    // Finishing the work settles it.
    assert.deepEqual(clashes(await run(repo)), [['b', 'c']]);
  });
});
