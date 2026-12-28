import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { hints, suggestCommand } from '../src/cli/suggest.ts';
import type { Report } from '../src/core/index.ts';

const NPM = '{"scripts":{"test":"jest"},"devDependencies":{"jest":"1"}}';

test('suggests a command that fits the files of the project', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'deyron-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let counter = 0;
  const suggest = (files: Record<string, string>, folders: string[] = []) => {
    const root = join(dir, String(counter++));
    mkdirSync(root);
    for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
    for (const name of folders) mkdirSync(join(root, name));
    return suggestCommand(root)?.replace('deyron check --run ', '') ?? null;
  };
  assert.equal(suggest({ 'package.json': '{"scripts":{"test":"node --test"}}' }), '"npm test"');
  assert.equal(suggest({ 'package.json': NPM }, ['node_modules']), '"npm test" --link node_modules');
  assert.equal(suggest({ 'package.json': NPM, 'package-lock.json': '{}' }), '"npm test" --setup "npm ci"');
  assert.equal(suggest({ 'package.json': NPM, 'pnpm-lock.yaml': '' }), '"pnpm test" --setup "pnpm install --frozen-lockfile"');
  assert.equal(suggest({ 'package.json': '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}' }), null);
  assert.equal(suggest({ 'package.json': 'null' }), null);
  assert.equal(suggest({ 'package.json': '{ broken', 'Cargo.toml': '' }), '"cargo test"');
  assert.equal(suggest({ 'go.mod': '' }), '"go test -v ./..."');
  assert.equal(suggest({ 'pyproject.toml': '' }), '"python -m pytest"');
  assert.equal(suggest({ 'Shop.sln': '' }), '"dotnet test"');
  assert.equal(suggest({ 'README.md': '' }), null);
});

test('helps when no command was given, or when packages are missing', () => {
  const report = (check: string | null, evidence: object | null) => ({ repository: tmpdir(), check, base: { evidence } }) as unknown as Report;
  const failed = { outcome: 'failed', problem: null, setup: null, links: [], outputTail: "Error: Cannot find module 'left-pad'" };
  assert.match(hints(report(null, null)).join(), /--run/);
  assert.match(hints(report('npm test', failed)).join(), /--setup/);
  assert.deepEqual(hints(report('npm test', { ...failed, links: ['node_modules'] })), []);
  assert.match(hints(report('npmm test', { ...failed, outputTail: "'npmm' is not recognized as an internal or external command," })).join(), /"npmm" was not found/);
  assert.match(hints(report('npmm test', { ...failed, outcome: 'could-not-run', outputTail: '/bin/sh: 1: npmm: not found' })).join(), /"npmm" was not found/);
  assert.deepEqual(hints(report('npm test', { ...failed, outputTail: '1 failed' })), []);
  assert.deepEqual(hints(report('npm test', { ...failed, outcome: 'passed' })), []);
});
