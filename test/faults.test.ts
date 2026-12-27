import assert from 'node:assert/strict';
import childProcess, { type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { inspect, type InspectOptions, type Report } from '../src/core/index.ts';
import { classifyFault } from '../src/core/runner.ts';
import { fakeCheck, TestRepo } from './helpers.ts';

// These tests replace `spawn` for the whole process, so they run one after another.

const CHECK = 'node check.js';
const run = (repo: TestRepo, options: Partial<InspectOptions> = {}) => inspect({ repository: repo.dir, check: CHECK, ...options });
const only = (report: Report) => {
  assert.equal(report.branches.length, 1);
  return report.branches[0]!;
};

/** Makes Windows "refuse" the programs that `when` picks, exactly as Node reports it. */
function refuse(t: TestContext, when: (command: string, args: string[]) => boolean): { count: () => number; stop: () => void } {
  const real = childProcess.spawn;
  let refused = 0;
  const stop = () => {
    childProcess.spawn = real;
    syncBuiltinESMExports();
  };
  childProcess.spawn = ((command: string, ...rest: unknown[]) => {
    const args = Array.isArray(rest[0]) ? (rest[0] as string[]) : [];
    if (!when(command, args)) return (real as (...all: unknown[]) => ChildProcess)(command, ...rest);
    refused++;
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: undefined, kill: () => false,
    });
    process.nextTick(() => child.emit('error', Object.assign(new Error(`spawn ${command} EPERM`), { code: 'EPERM', syscall: `spawn ${command}` })));
    return child as unknown as ChildProcess;
  }) as typeof childProcess.spawn;
  syncBuiltinESMExports();
  t.after(stop);
  return { count: () => refused, stop };
}

test('a program that is refused once is started again', async (t) => {
  const repo = new TestRepo(t, { 'check.js': fakeCheck('') });
  repo.branch('x', { x: '1' });
  let last = '';
  // Refuses the first start of every different command, for Git and for the check.
  const seen = new Set<string>();
  const faults = refuse(t, (command, args) => {
    last = JSON.stringify([command, args]);
    if (seen.has(last)) return false;
    seen.add(last);
    return true;
  });
  const report = await run(repo);
  assert.ok(faults.count() > 5);
  assert.equal(only(report).verdict, 'checked');
});

test('a check that can never start is not called a failure, and is not remembered', async (t) => {
  const repo = new TestRepo(t, { 'check.js': fakeCheck('') });
  repo.branch('x', { x: '1' });
  await run(repo, { branches: ['x'] });
  repo.git('switch', '--quiet', 'x');
  repo.commit({ x: '2' });
  repo.git('switch', '--quiet', 'main');

  const faults = refuse(t, (command) => command === CHECK);
  const refused = only(await run(repo));
  assert.equal(refused.evidence?.outcome, 'could-not-run');
  assert.equal(refused.verdict, 'unverified');
  assert.deepEqual(refused.reasons.map((reason) => reason.code), ['could-not-run']);
  assert.match(refused.evidence?.problem ?? '', /EPERM/);
  assert.ok((refused.evidence?.attempts.length ?? 0) >= 2, 'every attempt is recorded');

  faults.stop();
  assert.equal(only(await run(repo, { run: false })).evidence, null, 'nothing was saved about it');
  assert.equal(only(await run(repo)).verdict, 'checked');
});

test('when main cannot be run, no branch is judged', async (t) => {
  const repo = new TestRepo(t, { 'check.js': fakeCheck('') });
  repo.branch('x', { x: '1' });
  refuse(t, (command) => command === CHECK);
  const report = await run(repo);
  assert.equal(report.base.evidence?.outcome, 'could-not-run');
  assert.deepEqual(only(report).reasons.map((reason) => reason.code), ['could-not-run']);
  assert.match(report.plan.summary, /could not be run/);
});

test('a scratch copy that cannot be made is a computer problem for that run only', async (t) => {
  const repo = new TestRepo(t, { 'check.js': fakeCheck('') });
  const commit = repo.branch('a', { a: '1' });
  repo.branch('b', { b: '1' });
  void commit;
  let checkouts = 0;
  // main is first, then branch a: refuse every attempt of the second folder.
  refuse(t, (command, args) => {
    if (command !== 'git' || !args.includes('checkout')) return false;
    checkouts++;
    return checkouts > 1 && checkouts <= 10;
  });
  const report = await run(repo);
  const verdicts = Object.fromEntries(report.branches.map((item) => [item.name, item.verdict]));
  assert.equal(verdicts['a'], 'unverified');
  assert.notEqual(verdicts['b'], 'blocked');
  assert.equal(report.branches.some((item) => item.verdict === 'blocked'), false);
});

test('a refusal inside the test run is recognised, retried and forgotten', async (t) => {
  const repo = new TestRepo(t, {});
  const flag = join(repo.parent, 'refusing');
  repo.commit({ 'check.js': fakeCheck(`if (has('x') && has(${JSON.stringify(flag)})) { console.log('Access is denied.'); process.exit(1); }`) });
  repo.branch('x', { x: '1' });
  writeFileSync(flag, '');
  const during = only(await run(repo));
  assert.equal(during.verdict, 'unverified');
  assert.equal(during.evidence?.outcome, 'could-not-run');
  rmSync(flag);
  const after = only(await run(repo));
  assert.equal(after.verdict, 'checked');
  assert.equal(after.evidence?.reused, false);
  assert.equal(existsSync(flag), false);
});

test('a computer problem followed by a real failure is still a failure', async (t) => {
  const repo = new TestRepo(t, {});
  const flag = JSON.stringify(join(repo.parent, 'once'));
  repo.commit({
    'check.js': fakeCheck(`if (has('x')) { if (!has(${flag})) { fs.writeFileSync(${flag}, ''); console.log('Error: spawn EPERM'); process.exit(1); } fail = 1; }`),
  });
  repo.branch('x', { x: '1' });
  const found = only(await run(repo));
  assert.equal(found.verdict, 'blocked');
  assert.deepEqual(found.evidence?.attempts.map((attempt) => attempt.outcome), ['could-not-run', 'failed', 'failed']);
});

test('recognises computer problems, and leaves ordinary failures alone', () => {
  const faults = [
    { exitCode: 1, output: 'Access is denied.\r\n' },
    { exitCode: 1, output: 'Error: spawn EPERM\n    at ChildProcess.spawn' },
    { exitCode: 1, output: "Error: ENOSPC: no space left on device, write" },
    { exitCode: 1, output: 'fork: Resource temporarily unavailable' },
    { exitCode: 3221225794, output: '' },
    { exitCode: null, output: '' },
    { exitCode: 9009, output: "'nope' is not recognized as an internal or external command," },
  ];
  for (const fault of faults) assert.ok(classifyFault(fault), JSON.stringify(fault));
  const ordinary = [
    { exitCode: 1, output: 'AssertionError: 1 !== 2' },
    { exitCode: 1, output: "expected 'Access is denied. Log in first' to equal 'ok'" },
    { exitCode: 1, output: "EACCES: permission denied, open 'x'" },
    { exitCode: 3221225477, output: 'Segmentation fault' },
    { exitCode: 0, output: 'Access is denied.' },
  ];
  for (const failure of ordinary) assert.equal(classifyFault(failure), null, JSON.stringify(failure));
});

test('random refusals never block a good branch', async (t) => {
  const repo = new TestRepo(t, { 'check.js': fakeCheck('') });
  for (const name of ['a', 'b']) repo.branch(name, { [name]: '1' });
  // A fixed sequence, so a failure can be repeated.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const faults = refuse(t, () => random() < 0.3);
  let finished = 0;
  for (let round = 0; round < 20; round++) {
    let report: Report;
    try {
      report = await run(repo, { fresh: true });
    } catch (error) {
      // Giving up with a clear message is allowed. A wrong answer is not.
      assert.match(String(error), /refused to start|EPERM/);
      continue;
    }
    finished++;
    for (const item of report.branches) assert.ok(['checked', 'unverified'].includes(item.verdict), `round ${round}: ${item.name} ${item.verdict}`);
  }
  assert.ok(faults.count() > 100);
  assert.ok(finished > 0);
});
