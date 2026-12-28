import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PROJECT, TestRepo } from './helpers.ts';

const ROOT = join(import.meta.dirname, '..');
const WINDOWS = process.platform === 'win32';
/** npm is a script on Windows, so it needs a shell. Every argument here is fixed or a temporary path. */
const npm = (cwd: string, ...args: string[]) => {
  const result = spawnSync('npm', args.map((arg) => (WINDOWS ? `"${arg}"` : arg)), { cwd, encoding: 'utf8', shell: WINDOWS });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};

test('installs from a clean copy, and works outside it', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'deyron-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }));
  const copy = join(dir, 'copy');
  mkdirSync(copy);
  for (const name of ['package.json', 'README.md', 'LICENSE', 'CHANGELOG.md', 'src', 'demo', 'scripts']) {
    cpSync(join(ROOT, name), join(copy, name), { recursive: true });
  }
  // Packing builds first, because the clean copy has no dist folder.
  npm(copy, 'pack', '--offline');
  const file = readdirSync(copy).find((name) => name.endsWith('.tgz')) as string;
  const prefix = join(dir, 'installed here');
  npm(dir, 'install', '--global', '--offline', '--no-audit', '--no-fund', '--prefix', prefix, join(copy, file));
  rmSync(copy, { recursive: true });

  const packages = join(prefix, WINDOWS ? 'node_modules' : 'lib/node_modules', 'deyron-agent');
  assert.deepEqual(readdirSync(packages).sort(), ['CHANGELOG.md', 'LICENSE', 'README.md', 'dist', 'package.json']);
  const command = join(prefix, WINDOWS ? 'deyron.cmd' : 'bin/deyron');
  assert.ok(existsSync(command));
  const deyron = (cwd: string, ...args: string[]) =>
    spawnSync(WINDOWS ? `"${command}"` : command, args.map((arg) => (WINDOWS ? `"${arg}"` : arg)), { cwd, encoding: 'utf8', shell: WINDOWS });

  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string };
  assert.equal(deyron(dir, '--version').stdout.trim(), version);
  assert.match(deyron(dir, '--help').stdout, /deyron demo/);

  const repo = new TestRepo(t, PROJECT);
  repo.branch('good', { 'extra.js': 'export {};\n' });
  const check = deyron(repo.dir, 'check', '--run', 'node --test');
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /^CHECKED +good/m);

  const demo = deyron(dir, 'demo');
  assert.equal(demo.status, 0, demo.stderr);
  assert.match(demo.stdout, /2 CHECKED, 1 YOUR CALL, 2 BLOCKED/);
  assert.match(demo.stdout, /^YOUR CALL +simplify-payments/m);
});
