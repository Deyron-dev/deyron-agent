import { spawn } from 'node:child_process';
import type { TestCounts } from './types.ts';
import { cleanEnv, WINDOWS_FAULTS } from './git.ts';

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

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

export function tail(output: string, lines = 40): string {
  return output.replace(ANSI, '').replace(/\r\n/g, '\n').trimEnd().split('\n').slice(-lines).join('\n');
}

/** Reads test totals from common runners. Returns null rather than guessing. */
export function countTests(output: string): TestCounts | null {
  const text = output.replace(ANSI, '').replace(/\r\n/g, '\n');
  const sum = (pattern: RegExp): number | null => {
    let total: number | null = null;
    for (const match of text.matchAll(pattern)) total = (total ?? 0) + Number(match[1]);
    return total;
  };

  // node:test
  const nodeTotal = sum(/^(?:#|ℹ) tests (\d+)$/gm);
  if (nodeTotal !== null) {
    const skipped = (sum(/^(?:#|ℹ) skipped (\d+)$/gm) ?? 0) + (sum(/^(?:#|ℹ) todo (\d+)$/gm) ?? 0);
    return { executed: nodeTotal - skipped, skipped };
  }

  // Jest and Vitest
  const summaries = [...text.matchAll(/^\s*Tests:?\s+(.*(?:passed|failed|skipped|todo|pending).*)$/gm)];
  if (summaries.length) {
    const counts = { executed: 0, skipped: 0 };
    for (const [, line = ''] of summaries) {
      for (const [, amount, kind] of line.matchAll(/(\d+) (passed|failed|skipped|todo|pending)/g)) {
        counts[kind === 'passed' || kind === 'failed' ? 'executed' : 'skipped'] += Number(amount);
      }
    }
    return counts;
  }

  // pytest
  const pytest = [...text.matchAll(/^=*\s*((?:\d+ \w+(?:, )?)+) in [\d.]+s.*$/gm)];
  if (pytest.length) {
    const counts = { executed: 0, skipped: 0 };
    for (const [, line = ''] of pytest) {
      for (const [, amount, kind] of line.matchAll(/(\d+) (\w+)/g)) {
        if (kind === 'passed' || kind === 'failed') counts.executed += Number(amount);
        else if (kind === 'skipped' || kind === 'xfailed' || kind === 'deselected') counts.skipped += Number(amount);
      }
    }
    return counts;
  }
  if (/^=*\s*no tests ran in /m.test(text)) return { executed: 0, skipped: 0 };

  // unittest
  const unittest = sum(/^Ran (\d+) tests? in /gm);
  if (unittest !== null) {
    const skipped = sum(/\bskipped=(\d+)/g) ?? 0;
    return { executed: unittest - skipped, skipped };
  }

  // cargo test
  if (/^test result: /m.test(text)) {
    const passed = sum(/^test result: .*?(\d+) passed/gm) ?? 0;
    const failed = sum(/^test result: .*?(\d+) failed/gm) ?? 0;
    return { executed: passed + failed, skipped: sum(/^test result: .*?(\d+) ignored/gm) ?? 0 };
  }

  // Mocha
  const passing = sum(/^\s*(\d+) passing\b/gm);
  if (passing !== null) {
    return { executed: passing + (sum(/^\s*(\d+) failing\b/gm) ?? 0), skipped: sum(/^\s*(\d+) pending\b/gm) ?? 0 };
  }
  return null;
}

/** Failed tests according to the output. Returns null when no summary is recognised. */
export function countFailures(output: string): number | null {
  const text = output.replace(ANSI, '').replace(/\r\n/g, '\n');
  const sum = (pattern: RegExp, from = text) => [...from.matchAll(pattern)].reduce((total, match) => total + Number(match[1]), 0);
  if (/^(?:#|ℹ) tests \d+$/m.test(text)) return sum(/^(?:#|ℹ) (?:fail|cancelled) (\d+)$/gm);
  const jest = [...text.matchAll(/^\s*Tests:?\s+(.*(?:passed|failed|skipped|todo|pending).*)$/gm)];
  if (jest.length) return jest.reduce((total, match) => total + sum(/(\d+) failed/g, match[1]), 0);
  const pytest = [...text.matchAll(/^=*\s*((?:\d+ \w+(?:, )?)+) in [\d.]+s.*$/gm)];
  if (pytest.length) return pytest.reduce((total, match) => total + sum(/(\d+) (?:failed|errors?)\b/g, match[1]), 0);
  if (/^Ran \d+ tests? in /m.test(text)) {
    return [...text.matchAll(/^FAILED \((.*)\)$/gm)].reduce((total, match) => total + sum(/\b(?:failures|errors)=(\d+)/g, match[1]), 0);
  }
  if (/^test result: /m.test(text)) return sum(/^test result: .*?(\d+) failed/gm);
  if (/^\s*\d+ passing\b/m.test(text)) return sum(/^\s*(\d+) failing\b/gm);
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
  const lines = result.output.replace(ANSI, '').split(/\r?\n/).map((line) => line.trim());
  for (const [pattern, meaning] of FAULT_LINES) if (lines.some((line) => pattern.test(line))) return meaning;
  if (usesNetwork && lines.some((line) => NETWORK_LINE.test(line))) return 'The network could not be reached';
  return null;
}
