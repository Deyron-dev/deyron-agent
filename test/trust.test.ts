import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { suite, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { render } from '../src/cli/render.ts';
import { inspect, type InspectOptions, type Report } from '../src/core/index.ts';
import { countFailures } from '../src/core/runner.ts';
import { fakeCheck, TestRepo } from './helpers.ts';

// One test for every problem confirmed in docs/phase-1-roadmap.md, section 2.3 and 2.4.

const CHECK = 'node check.js';
const run = (repo: TestRepo, options: Partial<InspectOptions> = {}) => inspect({ repository: repo.dir, check: CHECK, ...options });
const branch = (report: Report, name: string) => {
  const found = report.branches.find((item) => item.name === name);
  assert.ok(found, `${name} is in the report`);
  return found;
};
const codes = (report: Report, name: string) => branch(report, name).reasons.map((reason) => reason.code);
const store = (repo: TestRepo) => readFileSync(join(repo.dir, '.git', 'deyron', 'evidence.json'), 'utf8');

suite('a branch is checked only when tests ran', { concurrency: 3 }, () => {
  test('a command without a test summary is not enough', async (t) => {
    const repo = new TestRepo(t, { 'a.txt': '1' });
    repo.branch('x', { 'b.txt': '2' });
    const report = await run(repo, { check: 'echo no tests here' });
    assert.equal(branch(report, 'x').verdict, 'unverified');
    assert.deepEqual(codes(report, 'x'), ['tests-unknown']);
    assert.match(branch(report, 'x').summary, /could not see/);
  });

  test('zero tests, or only skipped tests, are not enough', async (t) => {
    // Each branch adds its own file, so the two do not conflict with each other.
    const repo = new TestRepo(t, {
      'check.js': fakeCheck(`
        if (has('none')) { console.log('# tests 0'); process.exit(0); }
        if (has('skipped')) { console.log('# tests 3\\n# skipped 3'); process.exit(0); }`),
    });
    repo.branch('none', { none: '1' });
    repo.branch('skipped', { skipped: '2' });
    const report = await run(repo);
    for (const name of ['none', 'skipped']) {
      assert.equal(branch(report, name).verdict, 'unverified', name);
      assert.ok(codes(report, name).includes('no-tests-ran'), name);
    }
  });

  test('a command that hides failing tests behind a success code has failed', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck('') });
    repo.branch('hides', { 'check.js': "console.log('# tests 3\\n# fail 2')" });
    const report = await run(repo);
    assert.equal(branch(report, 'hides').evidence?.exitCode, 0);
    assert.equal(branch(report, 'hides').evidence?.outcome, 'failed');
    assert.equal(branch(report, 'hides').verdict, 'blocked');
    assert.match(branch(report, 'hides').summary, /2 failed tests/);
  });

  test('reads failed tests from common runners', () => {
    const cases: Array<[string, number | null]> = [
      ['# tests 3\n# pass 1\n# fail 2', 2],
      ['ℹ tests 3\nℹ fail 0', 0],
      ['Tests:       1 failed, 2 passed, 3 total', 1],
      ['      Tests  4 passed (4)', 0],
      ['=== 2 failed, 3 passed, 1 error in 0.12s ===', 3],
      ['=== 3 passed, 1 xfailed in 0.12s ===', 0],
      ['Ran 4 tests in 0.1s\n\nFAILED (failures=1, errors=2)', 3],
      ['Ran 4 tests in 0.1s\n\nOK', 0],
      ['test result: FAILED. 3 passed; 1 failed; 0 ignored', 1],
      ['  3 passing (5ms)\n  2 failing', 2],
      ['done', null],
    ];
    for (const [output, expected] of cases) assert.equal(countFailures(output), expected, output);
  });

  test('the command line does not report success without evidence', (t) => {
    const repo = new TestRepo(t, { 'a.txt': '1' });
    repo.branch('x', { 'b.txt': '2' });
    const main = fileURLToPath(new URL('../src/cli/main.ts', import.meta.url));
    const result = spawnSync(process.execPath, [main, 'check', '--run', 'echo hello'], { cwd: repo.dir, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /UNVERIFIED +x/);
  });
});

suite('branches together', { concurrency: 3 }, () => {
  const both = (body: string) => `if (has('a') && has('b')) { ${body} }`;

  test('a flaky combined run does not blame a branch', async (t) => {
    const repo = new TestRepo(t, {});
    const flag = JSON.stringify(join(repo.parent, 'flag'));
    repo.commit({ 'check.js': fakeCheck(both(`if (!has(${flag})) { fs.writeFileSync(${flag}, ''); fail = 1; }`)) });
    repo.branch('a', { a: '1' });
    repo.branch('b', { b: '1' });
    const report = await run(repo);
    assert.equal(report.plan.combinedEvidence?.outcome, 'unstable');
    for (const name of ['a', 'b']) {
      assert.equal(branch(report, name).verdict, 'needs-decision');
      assert.deepEqual(codes(report, name), ['together-uncertain']);
    }
    assert.deepEqual(report.pairIssues, []);
    assert.doesNotMatch(report.plan.summary, /passes/);
  });

  test('a combined run that is too slow does not blame a branch', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck(both('while (true);')) });
    repo.branch('a', { a: '1' });
    repo.branch('b', { b: '1' });
    const report = await run(repo, { timeoutMs: 8000 });
    assert.equal(report.plan.combinedEvidence?.outcome, 'timed-out');
    assert.deepEqual(report.branches.map((item) => item.verdict), ['needs-decision', 'needs-decision']);
    assert.deepEqual(report.pairIssues, []);
  });

  test('keeps the larger working set and presents a clash as a choice', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck("if (has('a') && (has('b') || has('c'))) fail = 1;") });
    for (const name of ['a', 'b', 'c']) repo.branch(name, { [name]: '1' });
    const report = await run(repo);
    assert.deepEqual(report.plan.order, ['b', 'c']);
    assert.equal(report.plan.combinedEvidence?.outcome, 'passed');
    assert.equal(branch(report, 'a').verdict, 'blocked');
    assert.deepEqual(branch(report, 'a').reasons[0]?.branches, ['b', 'c']);
    const clashes = report.pairIssues.filter((issue) => issue.kind === 'breaks-together');
    assert.deepEqual(clashes.map((issue) => issue.branches.toSorted()), [['a', 'b'], ['a', 'c']]);
    for (const clash of clashes) assert.match(clash.message, /Merge one of them/);
  });

  test('says when the suggested order was tested only as a whole, and can test each step', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck("if (has('a') && has('b') && !has('c')) fail = 1;") });
    for (const name of ['a', 'b', 'c']) repo.branch(name, { [name]: '1' });
    const whole = await run(repo);
    assert.equal(whole.plan.steps, 'whole-group-only');
    assert.match(whole.plan.caution ?? '', /only as a whole/);
    assert.match(render(whole, false), /only as a whole/);

    const steps = await run(repo, { eachStep: true });
    assert.equal(steps.plan.steps, 'breaks-on-the-way');
    assert.match(steps.plan.caution ?? '', /after merging a, b/i);
  });

  test('a working order is confirmed step by step', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck('') });
    for (const name of ['a', 'b', 'c']) repo.branch(name, { [name]: '1' });
    const report = await run(repo, { eachStep: true });
    assert.equal(report.plan.steps, 'each-step-passed');
    assert.equal(report.plan.caution, null);
  });

  test('a crash that hides tests only when merged together is noticed', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck(both('tests = 1;')) });
    repo.branch('a', { a: '1' });
    repo.branch('b', { b: '1' });
    const report = await run(repo);
    assert.deepEqual(codes(report, 'a'), ['together-uncertain']);
    assert.match(branch(report, 'a').summary, /1 test ran/);
  });
});

suite('the base branch', { concurrency: 3 }, () => {
  const behind = (t: import('node:test').TestContext) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck(''), 'a.txt': '1' });
    const old = repo.git('rev-parse', 'main').trim();
    repo.branch('x', { 'b.txt': '2' });
    repo.commit({ 'a.txt': '3' });
    repo.git('update-ref', 'refs/remotes/origin/main', 'main');
    repo.git('reset', '--quiet', '--hard', old);
    return repo;
  };

  test('an outdated main is reported, and nothing counts as checked against it', async (t) => {
    const repo = behind(t);
    const report = await run(repo);
    assert.equal(report.base.freshness.status, 'outdated');
    assert.equal(report.base.freshness.behind, 1);
    assert.equal(report.base.freshness.comparedWith, 'origin/main');
    assert.equal(branch(report, 'x').verdict, 'needs-decision');
    assert.deepEqual(codes(report, 'x'), ['base-outdated']);
    assert.ok(report.warnings.some((line) => /main is 1 commit behind origin\/main/.test(line)));
    // Checking against the newer commit settles it.
    assert.equal(branch(await run(repo, { base: 'origin/main' }), 'x').verdict, 'checked');
  });

  test('a repository without a remote is unknown, not outdated', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck('') });
    repo.branch('x', { 'b.txt': '2' });
    const report = await run(repo);
    assert.equal(report.base.freshness.status, 'no-remote');
    assert.equal(branch(report, 'x').verdict, 'checked');
  });

  test('says that the last fetch may be old, and can ask the server', async (t) => {
    const server = new TestRepo(t, { 'check.js': fakeCheck('') });
    const repo = new TestRepo(t, {});
    repo.git('remote', 'add', 'origin', server.dir);
    repo.git('fetch', '--quiet', 'origin');
    repo.git('reset', '--quiet', '--hard', 'origin/main');
    repo.branch('x', { 'b.txt': '2' });
    const local = await run(repo);
    assert.equal(local.base.freshness.status, 'up-to-date');
    assert.equal(local.base.freshness.askedServer, false);
    assert.ok(local.notChecked.some((line) => /newer than your last fetch/.test(line)));

    server.commit({ 'new.txt': '1' });
    const refs = repo.git('for-each-ref');
    const asked = await run(repo, { askServer: true });
    assert.equal(asked.base.freshness.status, 'outdated');
    assert.equal(asked.base.freshness.askedServer, true);
    assert.equal(branch(asked, 'x').verdict, 'needs-decision');
    assert.equal(repo.git('for-each-ref'), refs, 'asking changes nothing locally');

    repo.git('remote', 'set-url', 'origin', join(repo.parent, 'gone'));
    const failed = await run(repo, { askServer: true });
    assert.equal(failed.base.freshness.askedServer, false);
    assert.ok(failed.warnings.some((line) => /Could not ask origin/.test(line)));
  });
});

suite('nothing is left out silently', { concurrency: 3 }, () => {
  test('names remote-only branches and work that is not committed', async (t) => {
    const repo = new TestRepo(t, { 'a.txt': '1' });
    repo.branch('x', { 'b.txt': '2' });
    repo.git('update-ref', 'refs/remotes/origin/x', 'x');
    repo.git('branch', '--quiet', '-D', 'x');
    const tree = join(repo.parent, 'tree');
    repo.git('worktree', 'add', '--quiet', '-b', 'agent-one', tree);
    repo.write({ 'new.txt': 'work' }, tree);
    const report = await run(repo, { check: undefined });
    assert.equal(report.branches.length, 0);
    assert.ok(report.notChecked.some((line) => /origin\/x/.test(line)), report.notChecked.join('\n'));
    assert.ok(report.notChecked.some((line) => /1 file not committed yet in agent-one/.test(line)));
  });

  test("one branch's setup problem does not stop the others", async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck(''), '.gitignore': '' });
    repo.branch('good', { 'b.txt': '2' });
    repo.branch('vendored', { 'deps/x.js': '1' });
    repo.write({ 'deps/y.js': '' });
    const report = await run(repo, { links: ['deps'] });
    assert.equal(branch(report, 'good').verdict, 'checked');
    assert.equal(branch(report, 'vendored').verdict, 'needs-decision');
    assert.deepEqual(codes(report, 'vendored'), ['setup-failed']);
    assert.match(branch(report, 'vendored').evidence?.outputTail ?? '', /already contains it/);
    assert.ok(existsSync(join(repo.dir, 'deps', 'y.js')));
  });

  test('empty submodules are explained instead of blamed on the code', async (t) => {
    const library = new TestRepo(t, { 'lib.txt': '1' });
    const repo = new TestRepo(t, {});
    repo.git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', library.dir, 'vendor');
    repo.commit({ 'check.js': fakeCheck("if (!has('vendor/lib.txt')) fail = 1;") });
    repo.branch('x', { 'b.txt': '2' });
    const report = await run(repo);
    assert.equal(report.base.evidence?.outcome, 'could-not-run');
    assert.match(report.base.evidence?.problem ?? '', /submodule.*vendor/);
    assert.equal(branch(report, 'x').verdict, 'unverified');
    assert.deepEqual(codes(report, 'x'), ['could-not-run']);
  });
});

suite('results are kept and can be traced', { concurrency: 3 }, () => {
  test('stopping keeps the runs that finished', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck('') });
    for (const name of ['a', 'b', 'c']) repo.branch(name, { [name]: '1' });
    const stop = new AbortController();
    let finished = 0;
    await assert.rejects(run(repo, {
      signal: stop.signal,
      onEvent: (event) => { if (event.type === 'run-finished' && ++finished === 3) stop.abort(new Error('stop')); },
    }), /stop/);
    assert.equal(Object.keys((JSON.parse(store(repo)) as { results: object }).results).length, 3);
    const status = await run(repo, { run: false });
    assert.equal(branch(status, 'a').evidence?.outcome, 'passed');
  });

  test('two runs at the same time keep both sets of results', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck('') });
    repo.branch('a', { a: '1' });
    repo.branch('b', { b: '1' });
    await Promise.all([run(repo, { branches: ['a'] }), run(repo, { branches: ['b'] })]);
    const saved = JSON.parse(store(repo)) as { results: object; branches: object };
    assert.equal(Object.keys(saved.results).length, 3);
    assert.deepEqual(Object.keys(saved.branches).sort(), ['a', 'b']);
  });

  test('every result names the exact commits, command and attempts', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck("if (has('bad') || (has('a') && has('b'))) { console.log('it broke'); fail = 1; }") });
    const main = repo.git('rev-parse', 'main').trim();
    const a = repo.branch('a', { a: '1' });
    const b = repo.branch('b', { b: '1' });
    const bad = repo.branch('bad', { bad: '1' });
    const report = await run(repo);

    const evidence = branch(report, 'bad').evidence;
    assert.deepEqual(evidence?.tested, { base: main, branches: [{ name: 'bad', commit: bad }] });
    assert.equal(evidence?.check, CHECK);
    assert.equal(evidence?.attempts.length, 2);
    assert.ok(evidence?.attempts.every((attempt) => attempt.outcome === 'failed' && attempt.exitCode === 1 && attempt.startedAt));
    assert.equal(evidence?.environment.node, process.version);

    // A failed combination can be inspected too.
    const together = report.combinations.find((item) => item.outcome === 'failed');
    assert.deepEqual(together?.tested, { base: main, branches: [{ name: 'a', commit: a }, { name: 'b', commit: b }] });
    assert.match(together?.outputTail ?? '', /it broke/);

    const text = render(report, false);
    assert.match(text, new RegExp(`${main.slice(0, 8)}.*${bad.slice(0, 8)}`));
    assert.match(text, /node check\.js/);
  });

  test('a reused result says so and names the commits it covers now', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck('') });
    repo.branch('one', { a: '1' });
    await run(repo);
    // The same content under another name and commit.
    repo.git('branch', '-m', 'one', 'two');
    repo.git('switch', '--quiet', 'two');
    repo.git('commit', '--quiet', '--amend', '-m', 'Other message');
    const commit = repo.git('rev-parse', 'HEAD').trim();
    repo.git('switch', '--quiet', 'main');
    const evidence = branch(await run(repo), 'two').evidence;
    assert.equal(evidence?.reused, true);
    assert.deepEqual(evidence?.tested.branches, [{ name: 'two', commit }]);
    assert.equal(evidence?.firstTested?.branches[0]?.name, 'one');
  });

  test('a stored failure is run again, and an earlier failure is mentioned', async (t) => {
    const repo = new TestRepo(t, {});
    const flag = join(repo.parent, 'database-is-up');
    repo.commit({ 'check.js': fakeCheck(`if (has('x') && !has(${JSON.stringify(flag)})) fail = 1;`) });
    repo.branch('x', { x: '1' });
    assert.equal(branch(await run(repo), 'x').verdict, 'blocked');
    repo.write({ 'database-is-up': '' }, repo.parent);
    const after = branch(await run(repo), 'x');
    assert.equal(after.verdict, 'checked');
    assert.ok(after.findings.some((finding) => finding.level === 'notice' && finding.code === 'failed-before'));
  });

  test('results from an older version are kept aside, not trusted', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck('') });
    repo.branch('a', { a: '1' });
    const old = '{"version":1,"results":{},"branches":{}}';
    repo.write({ '.git/deyron/evidence.json': old });
    await run(repo);
    assert.equal(readFileSync(join(repo.dir, '.git', 'deyron', 'evidence-v1.json'), 'utf8'), old);
  });

  test('says when branches changed while the check was running', async (t) => {
    const repo = new TestRepo(t, { 'check.js': fakeCheck('') });
    repo.branch('a', { a: '1' });
    // As in the audit: code under test plants a branch in the original repository.
    const report = await run(repo, { check: `node check.js && git --git-dir="${join(repo.dir, '.git')}" branch planted main` });
    assert.ok(report.warnings.some((line) => /changed while DEYRON was running.*planted/.test(line)), report.warnings.join('\n'));
  });
});

suite('basic protection', { concurrency: 3 }, () => {
  test('secrets in the environment do not reach the check or the stored results', async (t) => {
    process.env['PROBE_API_TOKEN'] = 'fake-value-123';
    process.env['PROBE_PLAIN'] = 'plain-value';
    t.after(() => { delete process.env['PROBE_API_TOKEN']; delete process.env['PROBE_PLAIN']; });
    const repo = new TestRepo(t, {
      'check.js': fakeCheck("console.log('saw', process.env.PROBE_API_TOKEN, process.env.PROBE_PLAIN, 'ghp_' + 'a'.repeat(36));"),
    });
    repo.branch('x', { 'b.txt': '2' });
    const report = await run(repo);
    const tail = branch(report, 'x').evidence?.outputTail ?? '';
    assert.match(tail, /saw undefined undefined \[hidden\]/);
    assert.ok(report.environment.withheld.includes('PROBE_API_TOKEN'));

    // Named variables are passed on, but a secret value is still hidden in what is saved.
    const allowed = await run(repo, { env: ['PROBE_API_TOKEN', 'PROBE_PLAIN'] });
    assert.equal(branch(allowed, 'x').evidence?.reused, false, 'different variables are different evidence');
    assert.match(branch(allowed, 'x').evidence?.outputTail ?? '', /saw \[hidden\] plain-value/);
    assert.doesNotMatch(store(repo) + JSON.stringify(allowed), /fake-value-123|ghp_a/);
  });

  test("code from a remote is not run unless that is asked for", async (t) => {
    const repo = new TestRepo(t, {});
    const ran = join(repo.parent, 'ran');
    repo.commit({ 'check.js': fakeCheck(`if (has('stranger')) fs.writeFileSync(${JSON.stringify(ran)}, '');`) });
    repo.branch('x', { stranger: '1' });
    repo.git('update-ref', 'refs/remotes/origin/x', 'x');
    repo.git('branch', '--quiet', '-D', 'x');
    repo.branch('mine', { mine: '1' });
    const refPrefixes = ['refs/remotes/origin/'];
    const report = await run(repo, { refPrefixes });
    assert.equal(existsSync(ran), false, 'its code never ran, alone or together');
    assert.deepEqual(codes(report, 'origin/x'), ['not-trusted']);
    assert.equal(branch(report, 'origin/x').verdict, 'unverified');
    assert.equal(branch(report, 'mine').verdict, 'checked');
    assert.equal(report.isolation.level, 'none');

    assert.equal(branch(await run(repo, { refPrefixes, trustRemote: true }), 'origin/x').verdict, 'checked');
    assert.equal(existsSync(ran), true);
  });
});
