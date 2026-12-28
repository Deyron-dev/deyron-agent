import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { suite, test } from 'node:test';
import { cleanEnv } from '../src/core/git.ts';
import { inspect, type InspectOptions } from '../src/core/index.ts';
import { fakeCheck, TestRepo } from './helpers.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
const run = (repository: string, options: Partial<InspectOptions> = {}) => inspect({ repository, check: 'node check.cjs', ...options });
const PASSES = { 'check.cjs': fakeCheck("if (has('bad.txt')) fail = 1;") };

suite('unusual clones and merge rules', { concurrency: 3 }, () => {
  test('a shallow clone with the shared history works, and one without it is not judged', async (t) => {
    const repo = new TestRepo(t, PASSES);
    repo.branch('good', { 'a.txt': '1' });
    repo.branch('bad', { 'bad.txt': '1' });
    repo.commit({ 'main.txt': '1' });
    const clone = (depth: number) => {
      const dir = join(repo.parent, `depth-${depth}`);
      git(repo.parent, 'clone', '--quiet', '--no-single-branch', `--depth=${depth}`, pathToFileURL(repo.dir).href, dir);
      for (const name of ['good', 'bad']) git(dir, 'branch', '--quiet', name, `origin/${name}`);
      return dir;
    };
    const verdicts = async (dir: string) => Object.fromEntries((await run(dir)).branches.map((branch) => [branch.name, branch.verdict]));
    assert.deepEqual(await verdicts(clone(2)), { good: 'checked', bad: 'blocked' });
    const short = clone(1);
    assert.deepEqual(await verdicts(short), { good: 'unverified', bad: 'unverified' });
    assert.match((await run(short)).branches[0]?.summary ?? '', /fetch --unshallow/);
  });

  test('a partial clone says what is missing, and fetches nothing', async (t) => {
    const repo = new TestRepo(t, PASSES);
    repo.git('config', 'uploadpack.allowFilter', 'true');
    repo.branch('a', { 'a.txt': 'only in this branch' });
    const dir = join(repo.parent, 'partial');
    git(repo.parent, 'clone', '--quiet', '--filter=blob:none', pathToFileURL(repo.dir).href, dir);
    git(dir, 'branch', '--quiet', 'a', 'origin/a');
    const before = git(dir, 'count-objects', '-v');
    const branch = (await run(dir)).branches[0];
    assert.equal(branch?.verdict, 'unverified');
    assert.match(branch?.summary ?? '', /partial clone/);
    assert.equal(git(dir, 'count-objects', '-v'), before);
    git(dir, 'switch', '--quiet', 'a');
    git(dir, 'switch', '--quiet', 'main');
    assert.equal((await run(dir)).branches[0]?.verdict, 'checked');
  });

  test('merge rules are followed, from the project and from this copy of it', async (t) => {
    for (const place of ['.gitattributes', '.git/info/attributes']) {
      const repo = new TestRepo(t, { ...PASSES, 'CHANGES.md': '# Changes\n', ...(place === '.gitattributes' && { [place]: 'CHANGES.md merge=union\n' }) });
      if (place !== '.gitattributes') {
        mkdirSync(join(repo.dir, '.git', 'info'), { recursive: true });
        appendFileSync(join(repo.dir, place), 'CHANGES.md merge=union\n');
      }
      repo.branch('a', { 'CHANGES.md': '# Changes\n- a\n' });
      repo.branch('b', { 'CHANGES.md': '# Changes\n- b\n' });
      const report = await run(repo.dir);
      assert.deepEqual(report.pairIssues, [], place);
      assert.deepEqual(report.branches.map((branch) => branch.verdict), ['checked', 'checked'], place);
    }
  });

  test('one branch that cannot be read does not stop the others', async (t) => {
    const repo = new TestRepo(t, PASSES);
    repo.branch('good', { 'a.txt': '1' });
    const broken = repo.branch('broken', { 'b.txt': 'lost' });
    const blob = repo.git('rev-parse', `${broken}^{tree}`).trim();
    rmSync(join(repo.dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
    const report = await run(repo.dir);
    assert.deepEqual(Object.fromEntries(report.branches.map((branch) => [branch.name, branch.verdict])), { good: 'checked', broken: 'unverified' });
  });
});
