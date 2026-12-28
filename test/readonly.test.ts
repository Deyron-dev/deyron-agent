import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { inspect, type InspectOptions } from '../src/core/index.ts';
import { CHECK, PROJECT, TestRepo } from './helpers.ts';

const run = (repo: TestRepo, options: Partial<InspectOptions> = {}) =>
  inspect({ repository: repo.dir, check: CHECK, ...options });

function snapshot(root: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (prefix === '.git/' && entry.name === 'deyron') continue;
      if (entry.isDirectory()) walk(path, `${prefix}${entry.name}/`);
      else {
        // Git refreshes the timestamp of an existing object when it needs the same one again,
        // even through a borrowed folder. Object contents are compared, their times are not.
        const time = prefix.startsWith('.git/objects/') ? '' : statSync(path).mtimeMs;
        files.set(prefix + entry.name, `${time}:${readFileSync(path, 'base64')}`);
      }
    }
  };
  walk(root, '');
  return files;
}

test('leaves the inspected repository exactly as it was', async (t) => {
  const repo = new TestRepo(t, PROJECT);
  repo.branch('claude/a', { 'a.js': 'export {};\n' });
  repo.branch('codex/b', { 'price.js': (PROJECT['price.js'] as string).replace('/ 10', '/ 5') });
  repo.git('worktree', 'add', '--quiet', join(repo.parent, 'wt'), 'claude/a');
  repo.write({ 'price.js': 'unsaved work\n', 'untracked.txt': 'keep me\n' });
  repo.write({ 'draft.txt': 'wip\n' }, join(repo.parent, 'wt'));
  const before = snapshot(repo.dir);

  // The check itself tries to change Git state, as a careless script might.
  const report = await run(repo, { check: `${CHECK} && git tag made-by-check && git checkout -q -b from-check` });
  assert.deepEqual(report.branches.map((item) => item.verdict), ['checked', 'checked']);
  assert.equal(report.branches.find((item) => item.name === 'claude/a')?.uncommittedFiles, 1);
  assert.ok(report.notChecked.some((line) => /1 file not committed yet in claude\/a/.test(line)));
  assert.deepEqual(report.warnings, [], 'scratch folders were removed');
  assert.deepEqual(snapshot(repo.dir), before);
});
