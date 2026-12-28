import { spawn } from 'node:child_process';
import type { TestCounts } from './types.ts';
import { cleanEnv, WINDOWS_FAULTS } from './git.ts';
import { plainText } from './text.ts';

export interface RunResult {
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
  output: string;
  /** The command ended but something it started kept its output open. */
  leftProcesses: boolean;
}

const KEEP = 200_000;
const EXIT_GRACE_MS = 3_000;
const STOP_GRACE_MS = 10_000;

/** Runs a shell command. On timeout or abort the whole process tree is stopped. */
export function runCommand(
  command: string,
  options: { cwd: string; timeoutMs: number; signal?: AbortSignal; env?: NodeJS.ProcessEnv },
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const windows = process.platform === 'win32';
    const child = spawn(command, {
      cwd: options.cwd,
      shell: true,
      windowsHide: true,
      detached: !windows,
      env: options.env ?? cleanEnv({ DEYRON: '1' }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let timedOut = false;
    let aborted = false;
    let exitCode: number | null = null;
    let settled = false;
    let grace: NodeJS.Timeout | undefined;

    const append = (chunk: string) => {
      output += chunk;
      if (output.length > KEEP * 2) output = output.slice(-KEEP);
    };
    child.stdout.setEncoding('utf8').on('data', append);
    child.stderr.setEncoding('utf8').on('data', append);

    const stopTree = () => {
      if (child.pid === undefined) return;
      if (windows) {
        const force = () => child.kill('SIGKILL');
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
          .on('error', force)
          .on('exit', (code) => code !== 0 && force());
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
      // Never wait for ever for something that refuses to stop.
      grace ??= setTimeout(() => finish(true), STOP_GRACE_MS);
    };
    const onAbort = () => {
      aborted = true;
      stopTree();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stopTree();
    }, options.timeoutMs);

    const finish = (leftProcesses: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      options.signal?.removeEventListener('abort', onAbort);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({
        exitCode,
        timedOut,
        aborted,
        durationMs: Math.round(performance.now() - started),
        output: output.slice(-KEEP),
        leftProcesses,
      });
    };

    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      exitCode = code;
      clearTimeout(grace);
      grace = setTimeout(() => finish(true), EXIT_GRACE_MS);
    });
    child.on('close', () => finish(false));
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function tail(output: string, lines = 40): string {
  return plainText(output).trimEnd().split('\n').slice(-lines).join('\n');
}

interface Totals extends TestCounts {
  failed: number;
}

type Reader = (text: string) => Totals | null;

function sum(text: string, pattern: RegExp): number {
  let total = 0;
  for (const match of text.matchAll(pattern)) total += Number(match[1]);
  return total;
}

/** Adds up "3 passed, 1 failed" on every matching line. The three patterns name the words that count. */
function fromWords(lines: RegExp, ran: RegExp, skipped: RegExp, failed: RegExp): Reader {
  return (text) => {
    const found = [...text.matchAll(lines)];
    if (!found.length) return null;
    const totals = { executed: 0, skipped: 0, failed: 0 };
    for (const [, line = ''] of found) {
      for (const [, amount, word = ''] of line.matchAll(/(\d+) ([a-z]+)/g)) {
        if (ran.test(word)) totals.executed += Number(amount);
        if (skipped.test(word)) totals.skipped += Number(amount);
        if (failed.test(word)) totals.failed += Number(amount);
      }
    }
    return totals;
  };
}

/** For summaries that name each number, such as "Tests run: 5, Failures: 1". */
function fromTotals(lines: RegExp, total: RegExp, skipped: RegExp, failed: RegExp): Reader {
  return (text) => {
    const found = [...text.matchAll(lines)].map((match) => match[0]).join('\n');
    if (!count(found, total)) return null;
    const left = sum(found, skipped);
    return { executed: sum(found, total) - left, skipped: left, failed: sum(found, failed) };
  };
}

/** One reader for each test runner. The first that recognises its summary decides. */
const READERS: Reader[] = [
  // node:test
  fromTotals(/^(?:#|ℹ) (?:tests|skipped|todo|fail|cancelled) \d+$/gm, /tests (\d+)/g, /(?:skipped|todo) (\d+)/g, /(?:fail|cancelled) (\d+)/g),
  // Jest and Vitest
  fromWords(/^\s*Tests:?\s+(.*(?:passed|failed|skipped|todo|pending).*)$/gm, /^(?:passed|failed)$/, /^(?:skipped|todo|pending)$/, /^failed$/),
  // pytest
  fromWords(/^=*\s*((?:\d+ \w+(?:, )?)+) in [\d.]+s.*$/gm, /^(?:passed|failed)$/, /^(?:skipped|xfailed|deselected)$/, /^(?:failed|errors?)$/),
  (text) => (/^=*\s*no tests ran in /m.test(text) ? { executed: 0, skipped: 0, failed: 0 } : null),
  // Bun
  (text) => (/^\s*Ran \d+ tests? across \d+ files?/m.test(text) ? {
    executed: sum(text, /^\s*(\d+) (?:pass|fail)$/gm), skipped: sum(text, /^\s*(\d+) (?:skip|todo)$/gm), failed: sum(text, /^\s*(\d+) (?:fail|errors?)$/gm),
  } : null),
  // unittest
  (text) => {
    if (!/^Ran \d+ tests? in /m.test(text)) return null;
    const results = [...text.matchAll(/^(?:OK|FAILED) \((.*)\)$/gm)].map((match) => match[1]).join('\n');
    const skipped = sum(results, /\bskipped=(\d+)/g);
    return { executed: sum(text, /^Ran (\d+) tests? in /gm) - skipped, skipped, failed: sum(results, /\b(?:failures|errors)=(\d+)/g) };
  },
  // cargo test
  fromWords(/^test result: (.*)$/gm, /^(?:passed|failed)$/, /^ignored$/, /^failed$/),
  // Mocha
  (text) => (/^\s*\d+ passing\b/m.test(text) ? {
    executed: sum(text, /^\s*(\d+) (?:passing|failing)\b/gm), skipped: sum(text, /^\s*(\d+) pending\b/gm), failed: sum(text, /^\s*(\d+) failing\b/gm),
  } : null),
  // go test -v. Without -v, Go does not say how many tests ran.
  (text) => (/^\s*--- (?:PASS|FAIL|SKIP): /m.test(text) ? {
    executed: count(text, /^\s*--- (?:PASS|FAIL): /gm), skipped: count(text, /^\s*--- SKIP: /gm), failed: count(text, /^\s*--- FAIL: |^FAIL\t.*\[(?:build|setup) failed\]$/gm),
  } : null),
  // dotnet test, per project and as the newer single summary
  fromTotals(/^\s*(?:Passed|Failed|Skipped)!\s+- Failed:.*$/gm, /Total:\s+(\d+)/g, /Skipped:\s+(\d+)/g, /Failed:\s+(\d+)/g),
  fromTotals(/^\s*Test summary: total: \d+, failed: .*$/gm, /total: (\d+)/g, /skipped: (\d+)/g, /failed: (\d+)/g),
  // Maven. Lines with a time are for one class, and are counted again in the total.
  fromTotals(/^(?:\[\w+\]\s*)?Tests run: \d+, Failures: \d+, Errors: \d+, Skipped: \d+\s*$/gm, /run: (\d+)/g, /Skipped: (\d+)/g, /(?:Failures|Errors): (\d+)/g),
  // Playwright
  (text) => (/^\s*Running \d+ tests? using \d+ workers?/m.test(text) ? {
    executed: sum(text, /^\s*(\d+) (?:passed|failed|flaky)\b/gm), skipped: sum(text, /^\s*(\d+) (?:skipped|did not run)\b/gm), failed: sum(text, /^\s*(\d+) failed\b/gm),
  } : null),
  // Deno
  fromWords(/^(?:ok|FAILED) \| (.*\d+ failed.*)$/gm, /^(?:passed|failed)$/, /^ignored$/, /^failed$/),
  // RSpec
  (text) => (/^\d+ examples?, \d+ failures?/m.test(text) ? {
    executed: sum(text, /^(\d+) examples?, /gm) - sum(text, /^\d+ examples?, .*?(\d+) pending/gm), skipped: sum(text, /^\d+ examples?, .*?(\d+) pending/gm),
    failed: sum(text, /^\d+ examples?, (\d+) failures?/gm) + sum(text, /^\d+ examples?, .*?(\d+) errors? occurred/gm),
  } : null),
  // PHPUnit
  (text) => (/^OK \(\d+ tests?, /m.test(text) ? { executed: sum(text, /^OK \((\d+) tests?, /gm), skipped: 0, failed: 0 } : null),
  fromTotals(/^Tests: \d+, Assertions: \d+.*$/gm, /Tests: (\d+)/g, /(?:Skipped|Incomplete): (\d+)/g, /(?:Failures|Errors): (\d+)/g),
  (text) => (/^No tests executed!$/m.test(text) ? { executed: 0, skipped: 0, failed: 0 } : null),
];

const count = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].length;

/** Tools that run several packages put the package's name before every line. */
const PREFIX = /^(?:@?[\w./-]+:[\w:.-]*test[\w:.-]*: |@?[\w./-]+ [\w:.-]*test[\w:.-]*: |\[(?:\d+|[\w@/.-]*test[\w@/:.-]*)\] )/gm;

function readTotals(output: string): Totals | null {
  const text = plainText(output).replace(PREFIX, '');
  for (const read of READERS) {
    const totals = read(text);
    if (totals) return totals;
  }
  return null;
}

/** Reads test totals from common runners. Returns null rather than guessing. */
export function countTests(output: string): TestCounts | null {
  const totals = readTotals(output);
  return totals && { executed: totals.executed, skipped: totals.skipped };
}

/** Failed tests according to the output. Returns null when no summary is recognised. */
export function countFailures(output: string): number | null {
  return readTotals(output)?.failed ?? null;
}

/** Names of failed tests, for the runners that print them in a way that is easy to recognise. */
export function failedNames(output: string): string[] {
  const text = plainText(output).replace(PREFIX, '');
  const names = [...text.matchAll(/^\s*(?:✖|not ok \d+ -|●|--- FAIL:|FAILED) (.+?)(?: \([\d.]+m?s\)| - .*)?$/gm)].map((match) => (match[1] as string).trim());
  return [...new Set(names)].filter((name) => name !== 'failing tests:' && !/^\(/.test(name));
}

/** What to change when a runner that DEYRON knows does not say how many tests ran. */
export function countingTip(output: string): string | null {
  const text = plainText(output).replace(PREFIX, '');
  if (/^ok\s+\S+\s+(?:[\d.]+s|\(cached\))/m.test(text)) return 'Go names its tests only with -v: use go test -v ./...';
  if (/^BUILD SUCCESSFUL in /m.test(text)) return 'Gradle does not print a test count by default. Set testLogging in the build, or add a task that prints one';
  return null;
}

/** Lines that programs print when the computer, not the code, stopped them. */
const FAULT_LINES: Array<[RegExp, string]> = [
  [/^Access is denied\.$/, 'Windows refused to start a program ("Access is denied.")'],
  [/(?:^|[\s'"])spawn(?:Sync)? .*?\b(?:EPERM|EACCES|EAGAIN|ENOMEM|EMFILE|UNKNOWN)\b/, 'The computer refused to start a program'],
  [/\bfork: (?:Resource temporarily unavailable|Permission denied|Cannot allocate memory)/, 'The computer refused to start a program'],
  [/\bCreateProcess\w* failed\b/, 'Windows refused to start a program'],
  [/\bENOSPC: no space left on device/, 'The disk is full'],
  [/^There is not enough space on the disk\.?$/, 'The disk is full'],
  [/\bEMFILE: too many open files/, 'The computer has too many files open'],
  [/^The paging file is too small for this operation/, 'Windows ran out of memory'],
];
const NETWORK_LINE = /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN)\b/;

/**
 * Says what went wrong when a command failed because of the computer. Returns null for an
 * ordinary failure. It relies on known messages, so an unknown computer problem still looks
 * like a failure. It can never turn a failure into a pass.
 */
export function classifyFault(result: { exitCode: number | null; output: string }, usesNetwork = false): string | null {
  const { exitCode } = result;
  if (exitCode === 0) return null;
  if (exitCode === null) return 'The command was stopped from outside';
  const known = WINDOWS_FAULTS.get(exitCode);
  if (known) return known;
  // Some runners use the number of failed tests as their exit code.
  if ([9009, 127, 126].includes(exitCode) && countFailures(result.output) === null) return 'The command, or a program it needs, was not found';
  const lines = plainText(result.output).split('\n').map((line) => line.trim());
  for (const [pattern, meaning] of FAULT_LINES) if (lines.some((line) => pattern.test(line))) return meaning;
  if (usesNetwork && lines.some((line) => NETWORK_LINE.test(line))) return 'The network could not be reached';
  return null;
}
