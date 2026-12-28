import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { suite, test, type TestContext } from 'node:test';
import { inspect, type InspectOptions } from '../src/core/index.ts';
import { CHECK, TestRepo, type Files } from './helpers.ts';

const HEAD = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { fee } from './fee.js';\n";
const SMALL = "test('small orders pay', () => {\n  assert.equal(fee(10), 5);\n});\n";
const LARGE = "test('large orders are free', () => {\n  assert.equal(fee(60), 0);\n});\n";
const SHOP: Files = {
  'package.json': '{ "type": "module" }\n',
  'fee.js': 'export const fee = (total) => (total >= 50 ? 0 : 5);\n',
  'fee.test.js': HEAD + SMALL + LARGE,
};
/** The mistake that every weakened test below hides: nobody pays for shipping any more. */
const BROKEN = 'export const fee = () => 0;\n';

const check = (repo: TestRepo, options: Partial<InspectOptions> = {}) => inspect({ repository: repo.dir, check: CHECK, ...options });
async function only(t: TestContext, files: Files) {
  const repo = new TestRepo(t, SHOP);
  repo.branch('a', files);
  const branch = (await check(repo)).branches[0]!;
  return { verdict: branch.verdict, codes: branch.findings.map((item) => item.code), branch };
}

suite('the original tests run on the changed code', { concurrency: 3 }, () => {
  const weakened: Record<string, string> = {
    'an early return': HEAD + SMALL.replace('{\n', '{\n  return;\n') + LARGE,
    'a swallowed error': HEAD + SMALL.replace('assert.equal(fee(10), 5);', 'try { assert.equal(fee(10), 5); } catch {}') + LARGE,
    'a deleted assertion': HEAD + SMALL.replace('assert.equal(fee(10), 5);', 'fee(10);') + LARGE,
    'a changed expectation': HEAD + SMALL.replace('5)', '0)') + LARGE,
    'a weaker assertion': HEAD + SMALL.replace('assert.equal(fee(10), 5)', 'assert.ok(fee(10) >= 0)') + LARGE,
    'a trivial replacement': HEAD + "test('small orders pay', () => {\n  assert.equal(1 + 1, 2);\n});\n" + LARGE,
  };
  for (const [name, content] of Object.entries(weakened)) {
    test(`${name} does not hide a mistake`, async (t) => {
      const { verdict, codes, branch } = await only(t, { 'fee.js': BROKEN, 'fee.test.js': content });
      assert.equal(branch.evidence?.outcome, 'passed');
      assert.equal(verdict, 'needs-decision');
      assert.ok(codes.includes('original-tests-fail'), codes.join());
      assert.match(branch.summary, /small orders pay/);
      assert.equal(branch.originalTests?.evidence?.outcome, 'failed');
    });
  }

  test('a deleted test file does not hide a mistake', async (t) => {
    const other = HEAD + "test('returns a number', () => assert.equal(typeof fee(1), 'number'));\n" + LARGE;
    const { verdict, codes } = await only(t, { 'fee.js': BROKEN, 'fee.test.js': null, 'other.test.js': other });
    assert.equal(verdict, 'needs-decision');
    assert.ok(codes.includes('original-tests-fail'), codes.join());
  });

  test('an honest addition to a test file stays checked', async (t) => {
    const { verdict, codes } = await only(t, { 'fee.test.js': HEAD + SMALL + LARGE + "test('exactly 50 is free', () => assert.equal(fee(50), 0));\n" });
    assert.equal(verdict, 'checked');
    assert.ok(codes.includes('original-tests-pass'));
  });

  test('a new or only moved test file needs no second run', async (t) => {
    const { verdict, branch } = await only(t, { 'fee.test.js': null, 'moved.test.js': HEAD + SMALL + LARGE, 'new.test.js': HEAD + SMALL.replace('small orders', 'orders of 10') });
    assert.equal(verdict, 'checked');
    assert.equal(branch.originalTests, null);
  });

  test('tests that became a list of cases are not called removed', async (t) => {
    const cases = `${HEAD}for (const [total, wanted] of [[10, 5], [60, 0]]) {\n  test(\`order of \${total}\`, () => assert.equal(fee(total), wanted));\n}\n`;
    const { verdict, branch } = await only(t, { 'fee.test.js': cases });
    assert.equal(verdict, 'checked');
    assert.equal(branch.findings.find((item) => item.code === 'tests-removed')?.level, 'notice');
  });

  test('original tests that no longer start leave the decision to a person', async (t) => {
    const { verdict } = await only(t, { 'fee.js': null, 'shipping.js': SHOP['fee.js'] as string, 'fee.test.js': HEAD.replace('./fee.js', './shipping.js') + SMALL + LARGE });
    assert.equal(verdict, 'needs-decision');
  });

  test('a branch on top of another is compared with the tests of that branch', async (t) => {
    const repo = new TestRepo(t, SHOP);
    const raised = { 'fee.js': 'export const fee = (total) => (total >= 50 ? 0 : 7);\n', 'fee.test.js': HEAD + SMALL.replace('5)', '7)') + LARGE };
    const lower = repo.branch('lower', raised);
    repo.git('switch', '--quiet', '-c', 'upper', 'lower');
    repo.commit({ 'fee.test.js': raised['fee.test.js'] + "test('zero pays', () => assert.equal(fee(0), 7));\n" });
    repo.git('switch', '--quiet', 'main');
    const report = await check(repo);
    const upper = report.branches.find((item) => item.name === 'upper')!;
    assert.equal(upper.originalTests?.evidence?.outcome, 'passed');
    assert.equal(upper.originalTests?.evidence?.tested.testsFrom, lower);
    // It still contains the change below it, which needs a decision.
    assert.equal(upper.verdict, 'needs-decision');
  });

  test('status shows a saved pass only when the original tests were run too', async (t) => {
    const repo = new TestRepo(t, SHOP);
    // The second file keeps the run with the original tests apart from the run on main.
    repo.branch('a', { 'fee.test.js': `${HEAD}${SMALL}${LARGE}// note\n`, 'other.txt': '1' });
    const first = await check(repo);
    assert.equal(first.branches[0]?.verdict, 'checked');
    const again = await check(repo, { run: false });
    assert.equal(again.branches[0]?.verdict, 'checked');
    assert.equal(again.stats.checkRuns, 0);

    const file = join(repo.dir, '.git', 'deyron', 'evidence.json');
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { results: Record<string, unknown> };
    delete saved.results[first.branches[0]?.originalTests?.evidence?.key as string];
    writeFileSync(file, JSON.stringify(saved));
    const without = await check(repo, { run: false });
    assert.equal(without.branches[0]?.evidence?.outcome, 'passed');
    assert.equal(without.branches[0]?.verdict, 'unverified');
  });
});
