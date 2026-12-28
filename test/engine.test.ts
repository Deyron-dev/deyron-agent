import assert from 'node:assert/strict';
import { suite, test } from 'node:test';
import { inspect, REPORT_SCHEMA, type InspectOptions, type Report } from '../src/core/index.ts';
import { CHECK, PROJECT, TestRepo } from './helpers.ts';

const run = (repo: TestRepo, options: Partial<InspectOptions> = {}) =>
  inspect({ repository: repo.dir, check: CHECK, ...options });
const branch = (report: Report, name: string) => {
  const found = report.branches.find((item) => item.name === name);
  assert.ok(found, `${name} is in the report`);
  return found;
};
const source = (path: string) => PROJECT[path] as string;

// Each test has its own repository, so they can run side by side.
suite('engine', { concurrency: 3 }, () => {
  test('separates branches that pass, fail and conflict with the base', async (t) => {
    const repo = new TestRepo(t, PROJECT);
    repo.branch('claude/good', { 'extra.js': 'export const extra = 1;\n' });
    repo.branch('codex/bad', { 'total.js': 'export const total = () => 0;\n' });
    repo.branch('claude/old', { 'price.js': 'export const price = (amount) => amount + amount;\n' });
    repo.commit({ 'price.js': 'export const price = (amount) => 2 * amount;\n' });

    const report = await run(repo);
    assert.equal(report.schema, REPORT_SCHEMA);
    assert.equal(branch(report, 'claude/good').verdict, 'checked');
    assert.equal(branch(report, 'claude/good').agent, 'Claude Code');
    assert.equal(branch(report, 'codex/bad').reasons[0]?.code, 'check-failed');
    assert.match(branch(report, 'codex/bad').evidence?.outputTail ?? '', /adds up/);
    assert.equal(branch(report, 'claude/old').reasons[0]?.code, 'base-conflict');
    assert.deepEqual(branch(report, 'claude/old').reasons[0]?.files, ['price.js']);
    assert.deepEqual(report.plan.order, ['claude/good']);
  });

  test('catches two branches that merge cleanly and pass alone but break together', async (t) => {
    const repo = new TestRepo(t, PROJECT);
    repo.branch('claude/rename', {
      'price.js': source('price.js').replace('price =', 'unitPrice ='),
      'total.js': source('total.js').replace('{ price }', '{ unitPrice }').replace('price(item)', 'unitPrice(item)'),
      'price.test.js': source('price.test.js').replace('{ price }', '{ unitPrice as price }'),
    });
    repo.branch('codex/invoice', {
      'invoice.js': "import { price } from './price.js';\nexport const invoice = (amount) => price(amount) + 1;\n",
      'invoice.test.js':
        "import test from 'node:test';\nimport assert from 'node:assert';\nimport { invoice } from './invoice.js';\ntest('invoice', () => assert.equal(invoice(1), 3));\n",
    });
    repo.branch('claude/notes', { 'NOTES.md': 'Hello\n' });

    const report = await run(repo);
    const issue = report.pairIssues.find((item) => item.kind === 'breaks-together');
    assert.deepEqual(issue?.branches.toSorted(), ['claude/rename', 'codex/invoice']);
    assert.equal(report.branches.filter((item) => item.verdict === 'blocked').length, 1);
    assert.ok(report.plan.order.includes('claude/notes'));
    assert.equal(report.plan.order.length, 2);
    assert.equal(report.plan.combinedEvidence?.outcome, 'passed');
  });

  test('names branches that edit the same lines', async (t) => {
    const repo = new TestRepo(t, PROJECT);
    repo.branch('a', { 'price.js': source('price.js').replace('/ 10', '/ 5') });
    repo.branch('b', { 'price.js': source('price.js').replace('/ 10', '/ 20') });
    const report = await run(repo);
    assert.deepEqual(
      report.pairIssues.map((item) => [item.kind, item.branches, item.files]),
      [['conflict', ['a', 'b'], ['price.js']]],
    );
    assert.equal(branch(report, 'a').verdict, 'checked');
    assert.equal(branch(report, 'b').verdict, 'blocked');
    assert.match(branch(report, 'a').attention[0]?.reasons[0] ?? '', /also changed by 1 other branch/);
  });

  test('asks for a decision when a passing branch removes a test', async (t) => {
    const repo = new TestRepo(t, PROJECT);
    repo.branch('claude/cheat', { 'total.test.js': null, 'total.js': 'export const total = () => 0;\n' });
    const found = branch(await run(repo), 'claude/cheat');
    assert.equal(found.evidence?.outcome, 'passed');
    assert.equal(found.verdict, 'needs-decision');
    assert.deepEqual(found.findings.map((item) => item.code), ['original-tests-fail', 'fewer-tests-ran', 'tests-removed']);
  });

  test('does not judge branches when the base fails its own check', async (t) => {
    const repo = new TestRepo(t, { ...PROJECT, 'broken.test.js': 'throw new Error("base is broken");\n' });
    repo.branch('claude/good', { 'extra.js': 'export {};\n' });
    const report = await run(repo);
    assert.equal(report.base.evidence?.outcome, 'failed');
    assert.equal(branch(report, 'claude/good').verdict, 'unverified');
    assert.equal(branch(report, 'claude/good').reasons[0]?.code, 'base-unhealthy');
  });

  test('reports a check that passes only sometimes as unstable', async (t) => {
    const repo = new TestRepo(t, { 'check.js': '' });
    const marker = JSON.stringify(`${repo.parent}/seen`);
    repo.branch('flaky', {
      'check.js': `const fs = require('fs'); if (!fs.existsSync(${marker})) { fs.writeFileSync(${marker}, ''); process.exit(1); }\n`,
    });
    const found = branch(await run(repo, { check: 'node check.js' }), 'flaky');
    assert.equal(found.evidence?.outcome, 'unstable');
    assert.equal(found.verdict, 'needs-decision');
  });

  test('stops a check that never ends', async (t) => {
    const repo = new TestRepo(t, { 'check.js': '' });
    repo.branch('stuck', { 'check.js': 'setInterval(() => {}, 1000);\n' });
    // The base must finish within this limit too, even on a busy computer.
    const found = branch(await run(repo, { check: 'node check.js', timeoutMs: 10_000 }), 'stuck');
    assert.equal(found.evidence?.outcome, 'timed-out');
    assert.equal(found.verdict, 'needs-decision');
  });

  test('without a check it looks for conflicts but claims nothing', async (t) => {
    const repo = new TestRepo(t, PROJECT);
    repo.branch('a', { 'price.js': source('price.js').replace('/ 10', '/ 5') });
    const report = await run(repo, { check: undefined });
    assert.equal(branch(report, 'a').verdict, 'unverified');
    assert.equal(report.stats.checkRuns, 0);
  });

  test('judges a stacked branch on its own changes, but keeps what it inherits', async (t) => {
    const repo = new TestRepo(t, PROJECT);
    repo.branch('claude/one', { 'total.test.js': null, 'price.js': source('price.js').replace('/ 10', '/ 5') });
    repo.git('switch', '--quiet', '-c', 'claude/a-two', 'claude/one');
    repo.commit({ 'two.js': 'export {};\n' });
    repo.git('switch', '--quiet', 'main');
    repo.branch('codex/other', { 'price.js': source('price.js').replace('/ 10', '/ 20') });

    const report = await run(repo);
    const top = branch(report, 'claude/a-two');
    assert.equal(top.stackedOn, 'claude/one');
    assert.equal(top.changedFiles, 1);
    assert.deepEqual(top.findings.filter((item) => item.code === 'tests-removed'), []);
    assert.equal(branch(report, 'claude/one').findings.some((item) => item.code === 'tests-removed'), true);
    assert.ok(top.reasons.some((item) => item.code === 'parent-needs-decision'));
    assert.notEqual(top.verdict, 'checked');
    assert.deepEqual(report.pairIssues.map((item) => item.branches), [['claude/one', 'codex/other']]);
  });
});
