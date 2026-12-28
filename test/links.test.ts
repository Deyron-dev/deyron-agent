import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { suite, test, type TestContext } from 'node:test';
import { evidenceKey } from '../src/core/evidence.ts';
import { inspect, type BranchReport, type InspectOptions, type Report } from '../src/core/index.ts';
import { leadsStraight } from '../src/core/links.ts';
import { chooseVariables } from '../src/core/variables.ts';
import { fakeCheck, otherNames, TestRepo, type Files } from './helpers.ts';

const run = (repo: TestRepo, options: Partial<InspectOptions> = {}): Promise<Report> =>
  inspect({ repository: repo.dir, check: 'node check.cjs', links: ['node_modules'], ...options });

const branch = (report: Report, name: string): BranchReport => {
  const found = report.branches.find((item) => item.name === name);
  assert.ok(found, `no branch ${name}`);
  return found;
};
const outcomes = (report: Report) => Object.fromEntries(report.branches.map((item) => [item.name, item.verdict]));

/** Every file, folder and link with its content and times. Links are recorded, not followed. */
function snapshot(root: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const name = `${prefix}${entry.name}`;
      if (entry.isSymbolicLink()) found[name] = `link to ${readlinkSync(path)}`;
      else if (entry.isDirectory()) {
        found[name] = `folder ${statSync(path).mtimeMs}`;
        walk(path, `${name}/`);
      } else found[name] = `${statSync(path).mtimeMs} ${readFileSync(path, 'base64')}`;
    }
  };
  walk(root, '');
  return found;
}

/** Links a folder the way package managers do: a junction on Windows, a relative link elsewhere. */
function linkFolder(repo: TestRepo, at: string, target: string): void {
  const path = join(repo.dir, at);
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path, 'junction');
}

const IGNORE: Files = { '.gitignore': 'node_modules\n.venv\n' };
const INSTALLED: Files = {
  'node_modules/dep/package.json': '{"name":"dep","version":"1.0.0"}',
  'node_modules/dep/index.js': 'module.exports = 1;\n',
  'node_modules/.package-lock.json': '{}',
};

suite('the original of a linked folder is never changed', { concurrency: 3 }, () => {
  test('npm ci in the setup does not empty the installed packages', async (t) => {
    const repo = new TestRepo(t, {
      ...IGNORE,
      'package.json': '{"name":"x","version":"1.0.0"}',
      'package-lock.json': '{"name":"x","version":"1.0.0","lockfileVersion":3,"requires":true,"packages":{"":{"name":"x","version":"1.0.0"}}}',
      // The setup really has to remove the package from the copy. Otherwise this test proves nothing.
      'check.cjs': fakeCheck("if (has('node_modules/dep')) fail = 1;"),
    });
    repo.write(INSTALLED);
    repo.branch('a', { 'a.txt': '1' });
    const before = snapshot(repo.dir + '/node_modules');
    const report = await run(repo, { setup: 'npm ci --offline --no-audit --no-fund' });
    assert.deepEqual(snapshot(repo.dir + '/node_modules'), before);
    assert.equal(report.base.evidence?.outcome, 'passed', report.base.evidence?.outputTail);
    assert.equal(branch(report, 'a').verdict, 'checked');
  });

  test('a check that writes, edits and deletes there changes neither the original nor the next run', async (t) => {
    const repo = new TestRepo(t, {
      ...IGNORE,
      'check.cjs': fakeCheck(`
        const dep = 'node_modules/dep/';
        if (fs.readFileSync(dep + 'index.js', 'utf8') !== 'module.exports = 1;\\n' || !has(dep + 'package.json') || has('node_modules/.cache')) fail = 1;
        fs.mkdirSync('node_modules/.cache'); fs.writeFileSync('node_modules/.cache/x', '1');
        if (has('edits.txt')) fs.writeFileSync(dep + 'index.js', 'module.exports = 2;\\n');
        if (has('deletes.txt')) fs.rmSync(dep + 'package.json');`),
    });
    repo.write(INSTALLED);
    repo.branch('a-edits', { 'edits.txt': '1' });
    repo.branch('b-deletes', { 'deletes.txt': '1' });
    repo.branch('c-plain', { 'plain.txt': '1' });
    const before = snapshot(repo.dir + '/node_modules');
    for (const jobs of [1, 3]) {
      const report = await run(repo, { jobs, fresh: true });
      assert.deepEqual(outcomes(report), { 'a-edits': 'checked', 'b-deletes': 'checked', 'c-plain': 'checked' });
      assert.deepEqual(report.warnings, []);
      assert.deepEqual(snapshot(repo.dir + '/node_modules'), before);
    }
  });

  test('cleaning up does not follow a link that a check made to the original', async (t) => {
    const repo = new TestRepo(t, { ...IGNORE });
    const target = JSON.stringify(join(repo.dir, 'node_modules'));
    repo.commit({ 'check.cjs': fakeCheck(`fs.symlinkSync(${target}, 'node_modules/back', 'junction'); fs.symlinkSync(${target}, 'back', 'junction');`) });
    repo.write(INSTALLED);
    repo.branch('a', { 'a.txt': '1' });
    const before = snapshot(repo.dir + '/node_modules');
    const report = await run(repo);
    assert.equal(branch(report, 'a').verdict, 'checked');
    assert.deepEqual(report.warnings, []);
    assert.deepEqual(snapshot(repo.dir + '/node_modules'), before);
  });

  test('replacing the linked folder with a link to the original is not reused or followed', async (t) => {
    const repo = new TestRepo(t, { ...IGNORE });
    const target = JSON.stringify(join(repo.dir, 'node_modules'));
    repo.commit({
      'check.cjs': fakeCheck(`if (fs.lstatSync('node_modules').isSymbolicLink()) fail = 1;
        fs.rmSync('node_modules', { recursive: true }); fs.symlinkSync(${target}, 'node_modules', 'junction');`),
    });
    repo.write(INSTALLED);
    repo.branch('a', { 'a.txt': '1' });
    const before = snapshot(repo.dir + '/node_modules');
    assert.equal(branch(await run(repo), 'a').verdict, 'checked');
    assert.deepEqual(snapshot(repo.dir + '/node_modules'), before);
  });

  test('replacing a folder above it with a link to the original does not move the original', async (t) => {
    const repo = new TestRepo(t, { ...IGNORE, 'packages/app/a.txt': '1' });
    const target = JSON.stringify(join(repo.dir, 'packages/app'));
    repo.commit({
      'check.cjs': fakeCheck(`fs.rmSync('packages/app', { recursive: true }); fs.symlinkSync(${target}, 'packages/app', 'junction');`),
    });
    repo.write({ 'packages/app/node_modules/dep/index.js': '1' });
    repo.branch('a', { 'a.txt': '1' });
    const before = snapshot(repo.dir + '/packages');
    assert.equal(branch(await run(repo, { links: ['packages/app/node_modules'] }), 'a').verdict, 'checked');
    assert.deepEqual(snapshot(repo.dir + '/packages'), before);
  });

  test('a link in a branch cannot lead the copy out of the scratch folder', async (t) => {
    const repo = new TestRepo(t, { ...IGNORE, 'check.cjs': fakeCheck('') });
    const outside = join(repo.parent, 'outside');
    mkdirSync(outside);
    repo.write({ 'packages/app/node_modules/dep/index.js': '1' });
    const target = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo.dir, input: outside.replaceAll('\\', '/'), encoding: 'utf8' }).trim();
    repo.git('switch', '--quiet', '-c', 'a');
    repo.git('update-index', '--add', '--cacheinfo', `120000,${target},packages`);
    repo.git('commit', '--quiet', '-m', 'Link');
    repo.git('symbolic-ref', 'HEAD', 'refs/heads/main');
    repo.git('reset', '--quiet');
    repo.git('config', 'core.symlinks', 'true');
    const report = await run(repo, { links: ['packages/app/node_modules'] });
    assert.notEqual(branch(report, 'a').verdict, 'checked');
    assert.deepEqual(readdirSync(outside), []);
    assert.equal(existsSync(join(repo.dir, 'packages/app/node_modules/dep/index.js')), true);
  });

  test('a link on the way to a folder is noticed', async (t) => {
    const repo = new TestRepo(t, { 'real/inner/a.txt': '1' });
    linkFolder(repo, 'linked', join(repo.dir, 'real'));
    assert.equal(await leadsStraight(repo.dir, 'real/inner'), true);
    assert.equal(await leadsStraight(repo.dir, '.'), true);
    assert.equal(await leadsStraight(repo.dir, 'linked/inner'), false);
    assert.equal(await leadsStraight(repo.dir, 'missing'), false);
  });

  test('a folder that is itself a link is copied, not reached through', async (t) => {
    const repo = new TestRepo(t, { ...IGNORE, 'check.cjs': fakeCheck("if (require('dep') !== 1) fail = 1; fs.writeFileSync('node_modules/dep/index.js', 'broken');") });
    const shared = join(repo.parent, 'shared');
    repo.write({ 'node_modules/dep/index.js': 'module.exports = 1;\n' }, shared);
    linkFolder(repo, 'node_modules', join(shared, 'node_modules'));
    repo.branch('a', { 'a.txt': '1' });
    const before = snapshot(shared);
    assert.equal(branch(await run(repo), 'a').verdict, 'checked');
    assert.deepEqual(snapshot(shared), before);
  });
});

suite("workspace packages come from the branch, not from the user's files", { concurrency: 3 }, () => {
  const WORKSPACE: Files = {
    ...IGNORE,
    'package.json': '{"private":true,"workspaces":["packages/*"]}',
    'packages/lib/package.json': '{"name":"@shop/lib","version":"1.0.0"}',
    'packages/lib/index.js': 'module.exports = 1;\n',
    'packages/app/value.cjs': "module.exports = require('@shop/lib');\n",
    'check.cjs': fakeCheck("if (require('./packages/app/value.cjs') !== 1) fail = 1;"),
  };

  test('a branch that breaks a workspace package is not called checked', async (t) => {
    const repo = new TestRepo(t, WORKSPACE);
    linkFolder(repo, 'node_modules/@shop/lib', join(repo.dir, 'packages/lib'));
    repo.write(INSTALLED);
    repo.branch('breaks', { 'packages/lib/index.js': 'module.exports = 2;\n' });
    repo.branch('works', { 'a.txt': '1' });
    const installed = snapshot(repo.dir + '/node_modules');
    const packages = snapshot(repo.dir + '/packages');
    const report = await run(repo);
    assert.deepEqual(outcomes(report), { breaks: 'blocked', works: 'checked' });
    assert.deepEqual(snapshot(repo.dir + '/node_modules'), installed);
    assert.deepEqual(snapshot(repo.dir + '/packages'), packages);
  });

  test('unsaved changes in a workspace package do not decide the result', async (t) => {
    const repo = new TestRepo(t, WORKSPACE);
    linkFolder(repo, 'node_modules/@shop/lib', join(repo.dir, 'packages/lib'));
    repo.branch('works', { 'a.txt': '1' });
    repo.write({ 'packages/lib/index.js': 'module.exports = 99;\n' });
    assert.equal(branch(await run(repo), 'works').verdict, 'checked');
  });

  test('a linked folder inside a package works the same way', async (t) => {
    const repo = new TestRepo(t, WORKSPACE);
    linkFolder(repo, 'packages/app/node_modules/@shop/lib', join(repo.dir, 'packages/lib'));
    repo.branch('breaks', { 'packages/lib/index.js': 'module.exports = 2;\n' });
    repo.branch('works', { 'a.txt': '1' });
    const report = await run(repo, { links: ['packages/app/node_modules'] });
    assert.deepEqual(outcomes(report), { breaks: 'blocked', works: 'checked' });
  });

  test('packages that link to each other inside the folder keep working in every run', async (t) => {
    const repo = new TestRepo(t, { ...IGNORE, 'check.cjs': fakeCheck("if (require('dep') !== 'real') fail = 1;") });
    repo.write({ 'node_modules/.pnpm/dep@1/node_modules/dep/index.js': "module.exports = 'real';\n" });
    linkFolder(repo, 'node_modules/dep', join(repo.dir, 'node_modules/.pnpm/dep@1/node_modules/dep'));
    repo.branch('a', { 'a.txt': '1' });
    repo.branch('b', { 'b.txt': '1' });
    assert.deepEqual(outcomes(await run(repo)), { a: 'checked', b: 'checked' });
  });

  test('launchers that name the original folder name the copy instead', async (t) => {
    const repo = new TestRepo(t, {
      ...IGNORE,
      'check.cjs': fakeCheck("const text = fs.readFileSync('node_modules/.bin/tool.cmd', 'utf8'); if (!text.toLowerCase().includes(process.cwd().toLowerCase())) fail = 1;"),
    });
    repo.write({ 'node_modules/.bin/tool.cmd': `@SET NODE_PATH=${join(repo.dir, 'node_modules', '.pnpm', 'node_modules')}\r\n` });
    repo.branch('a', { 'a.txt': '1' });
    const report = await run(repo);
    assert.equal(branch(report, 'a').verdict, 'checked');
    assert.match(readFileSync(join(repo.dir, 'node_modules/.bin/tool.cmd'), 'utf8'), /my prøject/);
  });

  test('launchers that use another name for the original folder name the copy too', async (t) => {
    const repo = new TestRepo(t, { ...IGNORE, 'check.cjs': fakeCheck(`
      const [first, second, unix, other] = fs.readFileSync('node_modules/.bin/tool.cmd', 'utf8').split('\\n');
      const here = process.cwd(); const slashes = here.replaceAll('\\\\', '/');
      const mine = process.platform === 'win32' ? '/mnt/' + slashes[0].toLowerCase() + slashes.slice(2) : slashes;
      const wanted = ['SET A=' + here, 'run "' + here + '" ' + here, 'export B=' + mine + '/x:' + mine, 'keep'];
      [first, second, unix].forEach((line, i) => { if (line.toLowerCase() !== wanted[i].toLowerCase()) { fail++; console.log(line, '|', wanted[i]); } });
      if (!other.endsWith('neighbour')) fail++;`) });
    repo.branch('a', { 'a.txt': '1' });
    for (const [kind, name] of Object.entries(otherNames(repo))) {
      const slashes = name.replaceAll('\\', '/');
      const unix = process.platform === 'win32' ? `/mnt/${slashes.charAt(0).toLowerCase()}${slashes.slice(2)}` : slashes;
      const text = `SET A=${name}\nrun "${name}" ${name}\nexport B=${unix}/x:${unix}\n${name} neighbour`;
      repo.write({ 'node_modules/.bin/tool.cmd': text });
      const report = await run(repo);
      assert.equal(report.base.evidence?.outcome, 'passed', `${kind}: ${report.base.evidence?.outputTail}`);
      assert.equal(branch(report, 'a').verdict, 'checked', kind);
      assert.equal(readFileSync(join(repo.dir, 'node_modules/.bin/tool.cmd'), 'utf8'), text, 'the original is not changed');
    }
  });

  test('a pass stored while links still reached the original is not used', async (t) => {
    const repo = new TestRepo(t, WORKSPACE);
    linkFolder(repo, 'node_modules/@shop/lib', join(repo.dir, 'packages/lib'));
    repo.branch('breaks', { 'packages/lib/index.js': 'module.exports = 2;\n' });
    const report = await run(repo);
    const file = join(repo.dir, '.git/deyron/evidence.json');
    const store = JSON.parse(readFileSync(file, 'utf8'));
    const info = statSync(join(repo.dir, 'node_modules'));
    for (const evidence of [report.base.evidence, branch(report, 'breaks').evidence]) {
      assert.ok(evidence);
      const key = evidenceKey(evidence.tree, {
        check: 'node check.cjs', setup: null, links: ['node_modules'], variables: chooseVariables().fingerprint,
        linkState: `node_modules:${info.mtimeMs}:${info.size}`,
      });
      store.results[key] = { ...evidence, key, outcome: 'passed', exitCode: 0, failedTests: 0 };
    }
    writeFileSync(file, JSON.stringify(store));
    assert.equal(branch(await run(repo), 'breaks').verdict, 'blocked');
  });
});

suite('what cannot be copied faithfully is refused before anything runs', { concurrency: 3 }, () => {
  const refused = async (t: TestContext, prepare: (repo: TestRepo) => void, message: RegExp, links = ['node_modules']) => {
    const repo = new TestRepo(t, { ...IGNORE, 'check.cjs': fakeCheck('') });
    repo.branch('a', { 'a.txt': '1' });
    prepare(repo);
    let runs = 0;
    await assert.rejects(run(repo, { links, onEvent: (event) => void (event.type === 'run-started' && runs++) }), message);
    assert.equal(runs, 0);
    assert.equal(existsSync(join(repo.dir, '.git/deyron/evidence.json')), false);
  };

  test('a package that lives outside the repository', (t) =>
    refused(t, (repo) => {
      repo.write({ 'other/index.js': '1' }, repo.parent);
      linkFolder(repo, 'node_modules/other', join(repo.parent, 'other'));
    }, /Cannot use --link "node_modules".*other.*outside/s));

  test('a package that lives in another worktree of the same repository', (t) =>
    refused(t, (repo) => {
      execFileSync('git', ['worktree', 'add', '--quiet', join(repo.parent, 'wt'), 'a'], { cwd: repo.dir });
      linkFolder(repo, 'node_modules/lib', join(repo.parent, 'wt'));
    }, /Cannot use --link "node_modules".*lib.*outside/s));

  test('a Python environment, which names its own location', (t) =>
    refused(t, (repo) => repo.write({ '.venv/pyvenv.cfg': 'home = C:\\Python\n' }), /Python environment.*--setup/s, ['.venv']));

  test('a file instead of a folder', (t) =>
    refused(t, (repo) => repo.write({ 'node_modules': 'x' }), /not a folder/));
});

test('the copy is a real folder inside the scratch copy', async (t) => {
  const repo = new TestRepo(t, {
    ...IGNORE,
    'check.cjs': fakeCheck("if (fs.lstatSync('node_modules').isSymbolicLink() || !fs.realpathSync('node_modules/dep').startsWith(fs.realpathSync('.'))) fail = 1;"),
  });
  repo.write(INSTALLED);
  repo.branch('a', { 'a.txt': '1' });
  assert.equal(branch(await run(repo), 'a').verdict, 'checked');
  assert.equal(lstatSync(join(repo.dir, 'node_modules')).isDirectory(), true);
});
