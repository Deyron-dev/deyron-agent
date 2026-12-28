import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export class GitError extends Error {
  readonly args: string[];
  readonly code: number;
  constructor(args: string[], result: GitResult) {
    super(`git ${args.join(' ')} failed (${result.code}): ${result.stderr.trim() || result.stdout.trim()}`);
    this.name = 'GitError';
    this.args = args;
    this.code = result.code;
  }
}

/** The computer refused to start a program. This says nothing about the code being checked. */
export class StartError extends Error {
  constructor(program: string, cause: string) {
    super(`The computer refused to start ${program} (${cause})`);
    this.name = 'StartError';
  }
}

/** Reasons Windows and other systems give when a program cannot start right now. */
const REFUSALS = new Set(['EPERM', 'EACCES', 'EAGAIN', 'EBUSY', 'EMFILE', 'ENFILE', 'ENOMEM', 'UNKNOWN']);
/** Exit codes Windows uses when a program ends before it could begin. */
export const WINDOWS_FAULTS = new Map([
  [0xc0000142, 'Windows could not start a program (0xC0000142)'],
  [0xc0000017, 'Windows ran out of memory (0xC0000017)'],
  [0xc000012d, 'Windows ran out of memory (0xC000012D)'],
]);
export const START_DELAYS_MS = [150, 600];

/** Environment for child processes, without variables that would redirect Git or the test runner. */
export function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^GIT_/i.test(key) || key === 'NODE_TEST_CONTEXT') continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}

/**
 * Runs Git without a shell. Never throws on a non-zero exit; use `git` for that.
 * Throws a StartError when Git cannot be started, also after trying again.
 */
export async function gitRaw(cwd: string, args: string[], input?: string, options: GitOptions = {}): Promise<GitResult> {
  for (let attempt = 0; ; attempt++) {
    let cause: string;
    try {
      const result = await start(cwd, args, input, options);
      const fault = WINDOWS_FAULTS.get(result.code);
      if (!fault) return result;
      cause = fault;
    } catch (error) {
      cause = (error as NodeJS.ErrnoException).code ?? '';
      if (!REFUSALS.has(cause)) throw error;
    }
    const delay = START_DELAYS_MS[attempt];
    if (delay === undefined) throw new StartError('Git', cause);
    await wait(delay);
  }
}

interface GitOptions {
  timeoutMs?: number;
  env?: Record<string, string>;
}

function start(cwd: string, args: string[], input: string | undefined, options: GitOptions): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'git',
      ['-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', '-c', 'core.longpaths=true', ...args],
      {
        cwd,
        windowsHide: true,
        // GIT_OPTIONAL_LOCKS stops `git status` from rewriting the user's index.
        // GIT_NO_LAZY_FETCH stops a partial clone from downloading files when something asks for them.
        env: cleanEnv({ GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C', ...options.env }),
        timeout: options.timeoutMs,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', (code) =>
      resolve({
        code: code ?? -1,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      }),
    );
    child.stdin.end(input ?? '');
  });
}

export async function git(cwd: string, args: string[], input?: string): Promise<string> {
  const result = await gitRaw(cwd, args, input);
  if (result.code !== 0) throw new GitError(args, result);
  return result.stdout;
}

export async function gitLine(cwd: string, args: string[]): Promise<string> {
  return (await git(cwd, args)).trim();
}

/**
 * Like Promise.all over a list, with at most `limit` tasks at a time. Keeps input order.
 * After an error no new task starts, and the running ones end before the error is passed on.
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (next < items.length && !failed) {
      const index = next++;
      try {
        results[index] = await task(items[index] as T);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  });
  for (const worker of await Promise.allSettled(workers)) if (worker.status === 'rejected') throw worker.reason;
  return results;
}
