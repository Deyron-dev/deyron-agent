import assert from 'node:assert/strict';
import test from 'node:test';
import { countFailures, countingTip, countTests, failedNames } from '../src/core/runner.ts';

/**
 * Name, output, tests that ran, skipped, failed. The output of node:test and unittest was seen on a real
 * run. The others are written from each tool's documentation and source, not captured from it.
 */
const SUMMARIES: Array<[string, string, number, number, number]> = [
  ['node:test', '# tests 5\n# suites 0\n# pass 3\n# fail 1\n# cancelled 0\n# skipped 1\n# todo 0', 4, 1, 1],
  ['Jest', 'Test Suites: 1 failed, 1 passed, 2 total\nTests:       1 failed, 2 skipped, 7 passed, 10 total', 8, 2, 1],
  ['Vitest', ' Test Files  2 passed (2)\n      Tests  7 passed | 1 skipped (8)', 7, 1, 0],
  ['pytest', '===== 1 failed, 3 passed, 2 skipped in 0.12s =====', 4, 2, 1],
  ['pytest without tests', '===== no tests ran in 0.01s =====', 0, 0, 0],
  ['Bun', ' 4 pass\n 1 fail\n 9 expect() calls\nRan 5 tests across 2 files. [12.00ms]', 5, 0, 1],
  ['unittest', 'Ran 6 tests in 0.001s\n\nFAILED (failures=1, errors=1, skipped=2)', 4, 2, 2],
  ['cargo', 'test result: ok. 3 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.00s\ntest result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured', 5, 1, 1],
  ['Mocha', '  5 passing (12ms)\n  1 pending\n  2 failing', 7, 1, 2],
  ['go test -v', '=== RUN   TestA\n--- PASS: TestA (0.00s)\n--- FAIL: TestB (0.00s)\n--- SKIP: TestC (0.00s)\nFAIL', 2, 1, 1],
  ['dotnet test', 'Failed!  - Failed:     1, Passed:     4, Skipped:     1, Total:     6, Duration: 5 ms - a.dll (net9.0)', 5, 1, 1],
  ['dotnet test, new summary', 'Test summary: total: 6, failed: 1, succeeded: 4, skipped: 1, duration: 1.2s', 5, 1, 1],
  ['Maven', '[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.1 s\n[INFO] Tests run: 5, Failures: 1, Errors: 0, Skipped: 1', 4, 1, 1],
  ['Playwright', 'Running 4 tests using 2 workers\n  1 failed\n  1 skipped\n  2 passed (3.1s)', 3, 1, 1],
  ['Deno', 'ok | 4 passed | 0 failed | 1 ignored (12ms)', 4, 1, 0],
  ['RSpec', '7 examples, 1 failure, 2 pending', 5, 2, 1],
  ['PHPUnit', 'OK (5 tests, 9 assertions)', 5, 0, 0],
  ['PHPUnit with problems', 'Tests: 5, Assertions: 8, Failures: 1, Skipped: 1.', 4, 1, 1],
];

test('reads the summary of every supported test runner', () => {
  for (const [name, output, executed, skipped, failed] of SUMMARIES) {
    assert.deepEqual(countTests(output), { executed, skipped }, name);
    assert.equal(countFailures(output), failed, name);
    const colored = output.split('\n').map((line) => `\u001b[32m${line}\u001b[39m`).join('\r\n');
    assert.deepEqual(countTests(colored), { executed, skipped }, `${name} in color`);
  }
});

test('adds up the packages of a monorepo', () => {
  assert.deepEqual(countTests('web:test: Tests:       3 passed, 3 total\napi:test: Tests:       2 passed, 2 total'), { executed: 5, skipped: 0 });
  assert.deepEqual(countTests('packages/a test: Tests:       3 passed, 3 total'), { executed: 3, skipped: 0 });
});

test('does not guess when there is no summary', () => {
  for (const output of ['', 'All good', '5 passed the review', 'BUILD SUCCESSFUL in 3s', 'ok  \texample.com/a\t0.004s', 'Compiled 12 files']) {
    assert.equal(countTests(output), null, output);
  }
  assert.match(countingTip('ok  \texample.com/a\t0.004s') ?? '', /go test -v/);
  assert.match(countingTip('BUILD SUCCESSFUL in 3s') ?? '', /Gradle/);
  assert.equal(countingTip('All good'), null);
});

test('names failed tests once', () => {
  assert.deepEqual(failedNames('✖ adds up (1.2ms)\nℹ fail 1\n✖ failing tests:\n✖ adds up (1.2ms)'), ['adds up']);
  assert.deepEqual(failedNames('--- FAIL: TestB (0.00s)'), ['TestB']);
  assert.deepEqual(failedNames('FAILED tests/test_a.py::test_b - assert 1 == 2'), ['tests/test_a.py::test_b']);
  assert.deepEqual(failedNames('FAILED (failures=1)'), []);
});
