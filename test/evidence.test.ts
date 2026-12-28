import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { suite, test } from 'node:test';
import { inspect, type InspectOptions } from '../src/core/index.ts';
import { CHECK, PROJECT, TestRepo } from './helpers.ts';

const run = (repo: TestRepo, options: Partial<InspectOptions> = {}) =>
  inspect({ repository: repo.dir, check: CHECK, ...options });

// Each test has its own repository, so they can run side by side.
suite('evidence', { concurrency: 3 }, () => {
  test('reuses results for identical content and marks them stale after a change', async (t) => {
    const repo = new TestRepo(t, PROJECT);
    const status = async (options: Partial<InspectOptions> = {}) => (await run(repo, { run: false, ...options })).branches[0];
    repo.branch('claude/a', { 'a.js': 'export {};\n' });
    assert.equal((await status())?.reasons[0]?.code, 'not-run');

    const first = await run(repo);
    assert.equal(first.branches[0]?.verdict, 'checked');
    assert.equal(first.stats.checkRuns, 2);
    const again = await run(repo);
    assert.equal(again.stats.checkRuns, 0);
    assert.equal(again.branches[0]?.evidence?.reused, true);
    assert.equal((await status())?.verdict, 'checked');
    assert.equal((await status({ check: `${CHECK} .` }))?.verdict, 'unverified', 'a different check is different evidence');

    repo.git('switch', '--quiet', 'claude/a');
    repo.commit({ 'a.js': 'export const a = 1;\n' });
    repo.git('switch', '--quiet', 'main');
    const changed = await status();
    assert.equal(changed?.verdict, 'unverified');
    assert.match(changed?.summary ?? '', /the branch has changed/);

    await run(repo);
    assert.equal((await status())?.verdict, 'checked');
    repo.commit({ 'README.md': 'New\n' });
    const moved = await status();
    assert.equal(moved?.verdict, 'unverified');
    assert.match(moved?.summary ?? '', /the base branch has changed/);
  });

  test('treats a damaged evidence file as no evidence', async (t) => {
    const repo = new TestRepo(t, PROJECT);
    repo.branch('claude/a', { 'a.js': 'export {};\n' });
    await run(repo);
    writeFileSync(join(repo.dir, '.git', 'deyron', 'evidence.json'), '{ broken');
    assert.equal((await run(repo, { run: false })).branches[0]?.verdict, 'unverified');
  });

  test('finds work left on a detached worktree', async (t) => {
    const repo = new TestRepo(t, PROJECT);
    const commit = repo.branch('temporary', { 'a.js': 'export {};\n' });
    repo.git('worktree', 'add', '--quiet', '--detach', join(repo.parent, 'codex tree'), commit);
    repo.git('branch', '-D', 'temporary');
    const report = await run(repo);
    assert.equal(report.branches.length, 1);
    assert.match(report.branches[0]?.name ?? '', /^worktree:.*codex tree$/);
    assert.equal(report.branches[0]?.verdict, 'checked');
  });

  test('links installed folders without ever deleting the originals', async (t) => {
    const repo = new TestRepo(t, {
      '.gitignore': 'node_modules\n',
      'check.js': "import 'helper';\n",
      'package.json': '{"type":"module"}',
    });
    repo.write({
      'node_modules/helper/package.json': '{"main":"index.js"}',
      'node_modules/helper/index.js': 'module.exports = 1;',
    });
    repo.branch('claude/a', { 'a.js': 'export {};\n', 'package-lock.json': '{}' });
    const report = await run(repo, { check: 'node check.js', links: ['node_modules'] });
    assert.equal(report.branches[0]?.evidence?.outcome, 'passed');
    assert.deepEqual(report.branches[0]?.findings.map((item) => item.code), ['dependencies-changed']);
    assert.ok(existsSync(join(repo.dir, 'node_modules', 'helper', 'index.js')));
    await assert.rejects(run(repo, { links: ['../outside'], fresh: true }), /must be inside the repository/);
  });

  test('handles paths longer than the old Windows limit, and keeps line endings', async (t) => {
    const deep = `${'a-long-folder-name/'.repeat(14)}file.txt`;
    const repo = new TestRepo(t, { 'check.js': '' });
    repo.git('config', 'core.longpaths', 'true');
    repo.git('config', 'core.autocrlf', 'false');
    repo.branch('deep', {
      [deep]: 'one\r\ntwo\n',
      'check.js': `require('node:test')('keeps the file', () => require('node:assert').equal(require('fs').readFileSync(${JSON.stringify(deep)}, 'utf8'), 'one\\r\\ntwo\\n'));\n`,
    });
    const report = await run(repo, { check: 'node check.js' });
    assert.equal(report.branches[0]?.verdict, 'checked');
  });

  test('stops promptly when cancelled', async (t) => {
    const repo = new TestRepo(t, { 'check.js': '' });
    repo.branch('slow', { 'check.js': 'setInterval(() => {}, 1000);\n' });
    const controller = new AbortController();
    const work = run(repo, {
      check: 'node check.js',
      signal: controller.signal,
      onEvent: (event) => {
        if (event.type === 'run-started' && event.label === 'slow') {
          setTimeout(() => controller.abort(new Error('cancelled')), 700);
        }
      },
    });
    await assert.rejects(work, /cancelled/);
  });
});
