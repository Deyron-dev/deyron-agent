#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { inspect, type EngineEvent } from '../core/index.ts';
import { render } from './render.ts';

const HELP = `DEYRON: see what is checked, broken and waiting for you across agent branches.

Usage
  deyron check --run "npm test" [options]   Run your check on every unmerged branch
  deyron status --run "npm test" [options]  Show stored results without running anything
  deyron check                              Look for conflicts and weakened tests only

Options
  --run <command>      Command that decides pass or fail
  --setup <command>    Runs first in every scratch folder, such as "npm ci"
  --link <folder>      Copy an installed folder, such as node_modules, into every
                       scratch folder (repeatable). Not for build output
  --repo <path>        Repository to inspect (default: current folder)
  --base <branch>      Branch to merge into (default: detected)
  --branch <name>      Only this branch (repeatable)
  --refs <prefix>      Also inspect refs such as refs/remotes/origin/ (repeatable)
  --timeout <seconds>  Limit for each run (default: 600)
  --jobs <number>      Runs at once (default: 1)
  --fresh              Ignore stored results
  --each-step          Also check after every merge in the suggested order (more runs)
  --check-remote       Ask the server whether the base is up to date (uses the network)
  --env <name>         Let the check see this environment variable (repeatable)
  --trust-remote       Also run code from --refs that you have not checked out yourself
  --json               Print the full report as JSON

There is no sandbox. The check runs code written by agents, with your permissions:
it can read your files and use the network. Use it only on branches you would run
yourself. Most environment variables are withheld, which lowers one risk only.

Exit codes: 0 every branch has a passing result, or no --run was given and nothing
is blocked; 1 something is blocked, needs a decision or has no result; 2 error`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      run: { type: 'string' },
      setup: { type: 'string' },
      link: { type: 'string', multiple: true },
      repo: { type: 'string', default: process.cwd() },
      base: { type: 'string' },
      branch: { type: 'string', multiple: true },
      refs: { type: 'string', multiple: true },
      timeout: { type: 'string', default: '600' },
      jobs: { type: 'string', default: '1' },
      fresh: { type: 'boolean', default: false },
      'each-step': { type: 'boolean', default: false },
      'check-remote': { type: 'boolean', default: false },
      'trust-remote': { type: 'boolean', default: false },
      env: { type: 'string', multiple: true },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [command, ...extra] = positionals;
  if (values.help || !command) {
    console.log(HELP);
    return values.help ? 0 : 2;
  }
  if ((command !== 'check' && command !== 'status') || extra.length) throw new Error(`Unknown command: ${positionals.join(' ')}`);
  const timeout = positiveNumber('--timeout', values.timeout);
  const jobs = Math.floor(positiveNumber('--jobs', values.jobs));

  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort(new Error('Stopped. Scratch files were removed')));

  const report = await inspect({
    repository: values.repo,
    base: values.base,
    check: values.run,
    setup: values.setup,
    links: values.link,
    branches: values.branch,
    refPrefixes: values.refs,
    timeoutMs: timeout * 1000,
    jobs,
    fresh: values.fresh,
    eachStep: values['each-step'],
    askServer: values['check-remote'],
    trustRemote: values['trust-remote'],
    env: values.env,
    run: command === 'check',
    signal: controller.signal,
    // Progress goes to stderr so --json output stays clean.
    onEvent: (event) => progress(event),
  });
  console.log(values.json ? JSON.stringify(report, null, 2) : render(report, Boolean(process.stdout.isTTY) && !process.env['NO_COLOR']));
  // A script must not read "no result" as success.
  const settled = report.branches.every((branch) =>
    branch.verdict === 'checked' ||
    (branch.verdict === 'unverified' && (!values.run || branch.reasons.every((reason) => reason.code === 'already-in-base'))));
  return settled ? 0 : 1;
}

function positiveNumber(name: string, text: string): number {
  const value = Number(text);
  if (!Number.isFinite(value) || value < 1) throw new Error(`${name} must be a number of 1 or more`);
  return value;
}

function progress(event: EngineEvent): void {
  if (event.type === 'run-started') console.error(`  ${'running'.padEnd(13)} ${event.label}`);
  if (event.type === 'run-finished' && !event.reused) {
    console.error(`  ${event.outcome.padEnd(13)} ${event.label} (${(event.durationMs / 1000).toFixed(1)}s)`);
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`deyron: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
