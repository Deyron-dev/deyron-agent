import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { runCommand } from '../src/core/runner.ts';

function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'deyron run '));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }));
  return dir;
}

test('returns the exit code and output', async (t) => {
  const command = 'node -e "console.log(41 + 1); process.exit(3)"';
  const result = await runCommand(command, { cwd: folder(t), timeoutMs: 20_000 });
  assert.equal(result.exitCode, 3);
  assert.match(result.output, /42/);
});

test('stops the whole process tree on timeout', async (t) => {
  const cwd = folder(t);
  writeFileSync(join(cwd, 'child.js'), "const fs = require('fs'); setInterval(() => fs.appendFileSync('beat.txt', '.'), 50);");
  writeFileSync(
    join(cwd, 'parent.js'),
    "require('child_process').spawn(process.execPath, ['child.js'], { stdio: 'inherit' }); setInterval(() => {}, 1000);",
  );
  const result = await runCommand('node parent.js', { cwd, timeoutMs: 2000 });
  assert.equal(result.timedOut, true);
  await wait(300);
  const beats = readFileSync(join(cwd, 'beat.txt'), 'utf8').length;
  assert.ok(beats > 0, 'the grandchild ran');
  await wait(400);
  assert.equal(readFileSync(join(cwd, 'beat.txt'), 'utf8').length, beats, 'the grandchild was stopped');
});

test('does not hang when a command leaves something running', async (t) => {
  const cwd = folder(t);
  writeFileSync(
    join(cwd, 'leave.js'),
    "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 6000)'], { stdio: 'inherit', detached: true }).unref();",
  );
  const result = await runCommand('node leave.js', { cwd, timeoutMs: 20_000 });
  assert.equal(result.exitCode, 0);
  assert.equal(result.leftProcesses, true);
  await wait(3500);
});
