import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { suite, test } from 'node:test';
import { cleanEnv } from '../src/core/git.ts';
import { inspect, type InspectOptions } from '../src/core/index.ts';
import { fakeCheck, TestRepo } from './helpers.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
const run = (repository: string, options: Partial<InspectOptions> = {}) => inspect({ repository, check: 'node check.cjs', ...options });
/** Files of a commit that this copy of the repository does not have, asked without DEYRON and without fetching them. */
const missing = (cwd: string, commit: string) =>
  git(cwd, 'ls-tree', '-r', commit).trim().split('\n').map((line) => line.split(/\s+/)).filter(([, , blob]) =>
    spawnSync('git', ['cat-file', '-e', blob as string], { cwd, env: { ...cleanEnv(), GIT_NO_LAZY_FETCH: '1' } }).status !== 0).map(([, , , path]) => path);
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
    repo.branch('a', { 'a.txt': 'only in this branch' });
    const dir = join(repo.parent, 'partial');
    // The side that serves the clone has to allow the filter. On macOS the setting in its repository was not
    // followed, so it is given to that command itself.
    const clone = spawnSync('git', ['clone', '--filter=blob:none', '--upload-pack', 'git -c uploadpack.allowFilter=true upload-pack',
      pathToFileURL(repo.dir).href, dir], { encoding: 'utf8', env: cleanEnv({ GIT_TRACE_PACKET: '1' }) });
    git(dir, 'branch', '--quiet', 'a', 'origin/a');
    // Git keeps every file when it ignores the filter. Then there is nothing to report, and this would test nothing.
    assert.deepEqual(missing(dir, 'a'), ['a.txt'], `not a partial clone. ${clone.stderr}\n${git(dir, 'config', '--list', '--local')}\n${git(dir, 'count-objects', '-v')}`);
    const before = git(dir, 'count-objects', '-v');
    const branch = (await run(dir)).branches[0];
    assert.equal(branch?.verdict, 'unverified');
    assert.match(branch?.summary ?? '', /not on this computer/);
    assert.equal(git(dir, 'count-objects', '-v'), before);
    git(dir, 'switch', '--quiet', 'a');
    git(dir, 'switch', '--quiet', 'main');
    assert.equal((await run(dir)).branches[0]?.verdict, 'checked');
  });

  test('a file that is not on this computer is noticed whatever the settings say, and is not fetched', async (t) => {
    const repo = new TestRepo(t, PASSES);
    repo.branch('a', { 'a.txt': 'only in this branch' });
    const dir = join(repo.parent, 'copy');
    git(repo.parent, 'clone', '--quiet', '--no-local', pathToFileURL(repo.dir).href, dir);
    git(dir, 'branch', '--quiet', 'a', 'origin/a');
    assert.equal((await run(dir)).branches[0]?.verdict, 'checked');
    // Takes the file away by hand, so that this does not depend on how Git makes a partial clone.
    const packs = join(dir, '.git', 'objects', 'pack');
    for (const name of readdirSync(packs).filter((item) => item.endsWith('.pack'))) {
      const pack = readFileSync(join(packs, name));
      rmSync(packs, { recursive: true, force: true });
      mkdirSync(packs);
      execFileSync('git', ['unpack-objects', '-q'], { cwd: dir, input: pack, env: cleanEnv() });
    }
    const blob = git(dir, 'rev-parse', 'a:a.txt').trim();
    rmSync(join(dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
    for (const partial of [false, true]) {
      if (partial) {
        git(dir, 'config', 'remote.origin.promisor', 'true');
        git(dir, 'config', 'remote.origin.partialclonefilter', 'blob:none');
      }
      assert.deepEqual(missing(dir, 'a'), ['a.txt']);
      const branch = (await run(dir, { fresh: true })).branches[0];
      assert.equal(branch?.verdict, 'unverified');
      assert.match(branch?.summary ?? '', /not on this computer/);
      assert.deepEqual(missing(dir, 'a'), ['a.txt']);
    }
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
