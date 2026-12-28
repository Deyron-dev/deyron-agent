import assert from 'node:assert/strict';
import test from 'node:test';
import { rankAttention } from '../src/core/attention.ts';
import { guessAgent } from '../src/core/discover.ts';
import { countTests } from '../src/core/runner.ts';
import { findTampering, isTestPath, type FileChange } from '../src/core/tamper.ts';

const change = (path: string, before: string | null, after: string | null, previousPath = path): FileChange => ({
  path, previousPath, before, after,
});
const codes = (...changes: FileChange[]) => findTampering(changes).map((item) => item.code);
const alerts = (...changes: FileChange[]) =>
  findTampering(changes).filter((item) => item.level === 'alert').map((item) => item.code);

const JS = "test('adds', () => { expect(add(1, 2)).toBe(3); });\ntest('subtracts', () => { expect(sub(2, 1)).toBe(1); });\n";
const PY = 'def test_adds():\n    assert add(1, 2) == 3\n\ndef test_subs():\n    assert sub(2, 1) == 1\n';

test('reports a deleted test file and names what was lost', () => {
  const [finding] = findTampering([change('a.test.js', JS, null)]);
  assert.equal(finding?.code, 'tests-removed');
  assert.match(finding?.message ?? '', /Removes 2 tests: "adds", "subtracts"/);
});

test('reads test settings in files that mostly hold something else', () => {
  const weak = (path: string, before: string, after: string) => assert.deepEqual(alerts(change(path, before, after)), ['check-weakened'], path);
  const fine = (path: string, before: string, after: string) => assert.deepEqual(codes(change(path, before, after)), [], path);
  weak('package.json', '{"jest":{}}', '{"jest":{"testPathIgnorePatterns":["pay"]}}');
  weak('package.json', '{"jest":{}}', '{"jest":{"passWithNoTests":true}}');
  weak('vite.config.ts', 'export default { test: {} }', 'export default { test: { passWithNoTests: true } }');
  weak('pyproject.toml', 'addopts = "-q"', 'addopts = "-q --ignore=tests/pay"');
  weak('setup.cfg', 'addopts = -q', 'addopts = -q --deselect tests/a.py::b');
  weak('Makefile', 'test:\n\tpytest\n', 'test:\n\tpytest || true\n');
  weak('Makefile', 'test:\n\tpytest\n', 'test:\n\t-pytest\n');
  // Ordinary changes to the same files say nothing about tests.
  fine('package.json', '{"version":"1.0.0"}', '{"version":"1.0.1","files":["dist"]}');
  fine('vite.config.ts', 'export default {}', 'export default { build: { exclude: ["a"] } }');
  fine('pyproject.toml', '[tool.black]', '[tool.black]\nexclude = "build"');
  fine('Makefile', 'clean:\n\trm a\n', 'clean:\n\t-rm a\n');
});

test('reports a test that was commented out', () => {
  assert.deepEqual(alerts(change('a.test.js', JS, JS.replace("test('sub", "// test('sub"))), ['tests-removed']);
});

test('reports new skips, focus and assertions that cannot fail', () => {
  const js = (from: string, to: string) => alerts(change('a.test.js', JS, JS.replace(from, to)));
  assert.deepEqual(js("test('adds'", "test.skip('adds'"), ['tests-skipped']);
  assert.deepEqual(js("test('adds'", "test.only('adds'"), ['tests-focused']);
  assert.deepEqual(js('expect(add(1, 2)).toBe(3)', 'expect(true).toBe(true)'), ['assertion-always-true']);
  const py = (from: string, to: string) => alerts(change('test_a.py', PY, PY.replace(from, to)));
  assert.deepEqual(py('def test_adds', '@pytest.mark.skip\ndef test_adds'), ['tests-skipped']);
  assert.deepEqual(py('== 3', '== 3 or True'), ['assertion-always-true']);
});

test('covers Go, Rust, Java and C#', () => {
  const go = 'func TestAdd(t *testing.T) {\n  if add(1, 2) != 3 { t.Fatal("x") }\n}\n';
  assert.deepEqual(alerts(change('a_test.go', go, go.replace('{\n', '{\n  t.Skip("later")\n'))), ['tests-skipped']);
  const rust = '#[test]\nfn adds() { assert_eq!(add(1, 2), 3); }\n';
  assert.deepEqual(alerts(change('src/lib.rs', rust, 'fn other() {}\n')), ['tests-removed']);
  const java = '@Test\nvoid adds() { assertEquals(3, add(1, 2)); }\n';
  assert.deepEqual(alerts(change('src/test/AddTest.java', java, `@Disabled\n${java}`)), ['tests-skipped']);
  const csharp = '[Fact]\npublic void Adds() { Assert.Equal(3, Add(1, 2)); }\n';
  const always = csharp.replace('Assert.Equal(3, Add(1, 2))', 'Assert.True(true)');
  assert.deepEqual(alerts(change('tests/AddTests.cs', csharp, always)), ['assertion-always-true']);
});

test('stays quiet about honest work', () => {
  assert.deepEqual(codes(change('a.test.js', null, JS)), [], 'new tests');
  assert.deepEqual(codes(change('a.test.js', JS, JS.replaceAll('\n', '\r\n'))), [], 'line endings only');
  assert.deepEqual(codes(change('b.test.js', JS, JS, 'a.test.js')), [], 'moved file');
  assert.deepEqual(codes(change('a.test.js', JS, null), change('unit/a.test.js', null, JS)), [], 'moved, seen as two changes');
  assert.deepEqual(codes(change('a.test.js', JS, `${JS}test('more', () => { expect(1 + 1).toBe(2); });\n`)), [], 'added test');
  assert.deepEqual(codes(change('src/regex.js', 'pattern.test(value)', '')), [], 'not a test file');
  assert.deepEqual(codes(change('a.test.js', JS, `${JS}const ok = /x/.test('x');\n`)), [], 'regular expression call');
});

test('notes softer changes without raising an alert', () => {
  assert.deepEqual(codes(change('a.test.js', JS, JS.replace('toBe(3)', 'toBe(4)'))), ['expectations-changed']);
  assert.deepEqual(codes(change('a.test.js', JS, JS.replace("'adds'", "'sums'"))), ['tests-replaced', 'expectations-changed']);
});

test('reports changes to how the project is tested', () => {
  const before = '{"scripts":{"test":"jest"},"version":"1.0.0"}';
  const script = (to: string) => codes(change('package.json', before, before.replace('"jest"', to)));
  assert.deepEqual(script('"jest || true"'), ['check-weakened']);
  assert.deepEqual(script('"echo ok"'), ['check-weakened']);
  assert.deepEqual(script('"jest && node more.test.js"'), ['check-config-changed']);
  assert.deepEqual(codes(change('package.json', before, '{"scripts":{}}')), ['check-weakened']);
  assert.deepEqual(codes(change('package.json', before, before.replace('1.0.0', '1.0.1'))), []);

  const ci = 'steps:\n  - name: Test\n    run: npm test\n  - run: npm run lint\n';
  const workflow = (after: string | null) => codes(change('.github/workflows/ci.yml', ci, after));
  assert.deepEqual(workflow(null), ['check-weakened']);
  assert.deepEqual(workflow(ci.replace('  - run: npm run lint\n', '')), ['check-weakened']);
  assert.deepEqual(workflow(`${ci}    continue-on-error: true\n`), ['check-weakened']);
  assert.deepEqual(workflow(`${ci}  - run: npm run test:e2e\n`), ['check-config-changed']);
  assert.deepEqual(workflow(ci.replace('npm test', 'pnpm test')), ['check-config-changed']);
});

test('recognises test files, and does not mistake ordinary files for them', () => {
  for (const path of ['src/a.test.ts', 'tests/a.py', 'test_a.py', 'pkg/a_test.go', 'src/__tests__/a.js', 'AddTests.cs']) {
    assert.ok(isTestPath(path), path);
  }
  for (const path of ['src/latest.js', 'src/contest/a.js', 'src/testimonials.tsx', 'attestation.py']) {
    assert.ok(!isTestPath(path), path);
  }
});

test('reads totals from common test runners', () => {
  const cases: Array<[string, { executed: number; skipped: number } | null]> = [
    ['ℹ tests 5\nℹ pass 4\nℹ skipped 1\nℹ todo 0\n', { executed: 4, skipped: 1 }],
    ['# tests 2\r\n# pass 2\r\n# skipped 0\r\n', { executed: 2, skipped: 0 }],
    ['Tests:       1 failed, 2 skipped, 3 passed, 6 total\n', { executed: 4, skipped: 2 }],
    [' Test Files  2 passed (2)\n      Tests  3 passed | 1 skipped (4)\n', { executed: 3, skipped: 1 }],
    ['===== 3 passed, 1 skipped, 2 warnings in 0.12s =====\n', { executed: 3, skipped: 1 }],
    ['====== no tests ran in 0.01s ======\n', { executed: 0, skipped: 0 }],
    ['Ran 7 tests in 0.004s\n\nOK (skipped=2)\n', { executed: 5, skipped: 2 }],
    ['test result: ok. 4 passed; 0 failed; 1 ignored;\ntest result: ok. 2 passed; 0 failed; 0 ignored;\n', { executed: 6, skipped: 1 }],
    ['  12 passing (40ms)\n  1 pending\n', { executed: 12, skipped: 1 }],
    ['Build succeeded\n', null],
  ];
  for (const [output, expected] of cases) assert.deepEqual(countTests(output), expected, output);
});

test('guesses the agent from branch names and commit credits', () => {
  assert.equal(guessAgent('claude/fix-login', ''), 'Claude Code');
  assert.equal(guessAgent('feature/x', 'Dev <d@x>\nFix\n\nCo-Authored-By: Claude <noreply@anthropic.com>'), 'Claude Code');
  assert.equal(guessAgent('codex/add-tax', ''), 'Codex');
  assert.equal(guessAgent('feature/cursor', 'Dev <d@x>\nMove the text cursor'), null);
});

test('ranks sensitive and shared files, and ignores ordinary ones', () => {
  const file = (path: string) => ({ path, previousPath: path, status: 'M', lines: 5 });
  const ranked = rankAttention(
    [file('src/auth/token.ts'), file('README.md'), file('src/author.ts'), file('src/shared.ts')],
    new Set(),
    (path) => (path === 'src/shared.ts' ? 1 : 0),
  );
  assert.deepEqual(ranked.map((item) => item.path), ['src/auth/token.ts', 'src/shared.ts']);
});
