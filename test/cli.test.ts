import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { render } from '../src/cli/render.ts';
import type { Report } from '../src/core/index.ts';
import { CHECK, PROJECT, TestRepo } from './helpers.ts';

const MAIN = fileURLToPath(new URL('../src/cli/main.ts', import.meta.url));
const cli = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [MAIN, ...args], { cwd, encoding: 'utf8' });

test('prints clean JSON, readable text and useful exit codes', (t) => {
  const repo = new TestRepo(t, PROJECT);
  repo.branch('claude/good', { 'extra.js': 'export {};\n' });
  const good = cli(repo.dir, 'check', '--run', CHECK, '--json');
  assert.equal(good.status, 0, good.stderr);
  assert.equal((JSON.parse(good.stdout) as Report).branches[0]?.verdict, 'checked');

  repo.branch('claude/bad', { 'total.js': 'export const total = () => 0;\n' });
  const bad = cli(repo.dir, 'check', '--run', CHECK);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /CHECKED +claude\/good/);
  assert.match(bad.stdout, /BLOCKED +claude\/bad/);
  assert.match(bad.stdout, /Not checked/);
});

test('explains mistakes instead of showing a stack trace', (t) => {
  const repo = new TestRepo(t, PROJECT);
  const cases: Array<[string[], RegExp]> = [
    [['check', '--base', 'nope'], /Base branch not found: nope/],
    [['check', '--branch', 'nope'], /Branch not found: nope/],
    [['check', '--jobs', '0'], /--jobs must be/],
    [['merge'], /Unknown command/],
    [['check', '--repo', repo.parent], /Not a Git repository/],
  ];
  for (const [args, message] of cases) {
    const result = cli(repo.dir, ...args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stderr, /at .*\.ts:/);
  }
});

test('never claims that code is correct or safe, and always lists what was not checked', (t) => {
  const repo = new TestRepo(t, PROJECT);
  repo.branch('claude/good', { 'extra.js': 'export {};\n' });
  const report = JSON.parse(cli(repo.dir, 'check', '--run', CHECK, '--json').stdout) as Report;
  assert.ok(report.notChecked.length >= 3);
  const text = render(report, false);
  assert.doesNotMatch(text, /\b(correct|safe|bug-free|verified|guaranteed|proven|approved)\b/i);
  assert.match(text, /Ready for your review/);
});
