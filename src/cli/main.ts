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
  --link <folder>      Reuse an installed folder, such as node_modules (repeatable)
  --repo <path>        Repository to inspect (default: current folder)
  --base <branch>      Branch to merge into (default: detected)
  --branch <name>      Only this branch (repeatable)
  --refs <prefix>      Also inspect refs such as refs/remotes/origin/ (repeatable)
  --timeout <seconds>  Limit for each run (default: 600)
  --jobs <number>      Runs at once (default: 1)
  --fresh              Ignore stored results
  --json               Print the full report as JSON

The check runs code written by agents, with your permissions. Use it only on
branches you would run yourself.

Exit codes: 0 nothing blocked, 1 something is blocked or needs a decision, 2 error`;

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
    run: command === 'check',
    signal: controller.signal,
    // Progress goes to stderr so --json output stays clean.
    onEvent: (event) => progress(event),
  });
  console.log(values.json ? JSON.stringify(report, null, 2) : render(report, Boolean(process.stdout.isTTY) && !process.env['NO_COLOR']));
  return report.branches.some((branch) => branch.verdict === 'blocked' || branch.verdict === 'needs-decision') ? 1 : 0;
}

function positiveNumber(name: string, text: string): number {
  const value = Number(text);
  if (!Number.isFinite(value) || value < 1) throw new Error(`${name} must be a number of 1 or more`);
  return value;
}

function progress(event: EngineEvent): void {
  if (event.type === 'run-started') console.error(`  running   ${event.label}`);
  if (event.type === 'run-finished' && !event.reused) {
    console.error(`  ${event.outcome.padEnd(9)} ${event.label} (${(event.durationMs / 1000).toFixed(1)}s)`);
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`deyron: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
