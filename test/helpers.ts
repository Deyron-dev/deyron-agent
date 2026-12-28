import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { cleanEnv } from '../src/core/git.ts';

export type Files = Record<string, string | null>;

/** A throwaway Git repository whose path has spaces and non-English letters. */
export class TestRepo {
  readonly dir: string;
  readonly parent: string;

  constructor(t: TestContext, files: Files, name = 'my prøject 测试') {
    this.parent = mkdtempSync(join(tmpdir(), 'deyron-test-'));
    this.dir = join(this.parent, name);
    mkdirSync(this.dir);
    t.after(() => rmSync(this.parent, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }));
    this.git('init', '--quiet', '--initial-branch=main');
    this.git('config', 'user.name', 'Test');
    this.git('config', 'user.email', 'test@localhost');
    this.git('config', 'commit.gpgsign', 'false');
    this.commit(files, 'Start');
  }

  git(...args: string[]): string {
    return execFileSync('git', args, { cwd: this.dir, encoding: 'utf8', env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  }

  write(files: Files, root = this.dir): void {
    for (const [path, content] of Object.entries(files)) {
      const target = join(root, path);
      if (content === null) rmSync(target);
      else {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, content);
      }
    }
  }

  commit(files: Files, message = 'Change'): string {
    this.write(files);
    this.git('add', '--all');
    this.git('commit', '--quiet', '--allow-empty', '-m', message);
    return this.git('rev-parse', 'HEAD').trim();
  }

  /** Creates a branch from main with one commit, then returns to main. */
  branch(name: string, files: Files, message?: string): string {
    this.git('switch', '--quiet', '-c', name, 'main');
    const commit = this.commit(files, message);
    this.git('switch', '--quiet', 'main');
    return commit;
  }
}

/**
 * Other names for the same folder: a link, as macOS has for its temporary folder, and on Windows the
 * short name, as GitHub has for its user folder. A disk can be set to have no short names.
 */
export function otherNames(repo: TestRepo): Record<string, string> {
  const link = join(repo.parent, 'other name');
  symlinkSync(repo.dir, link, 'junction');
  const names: Record<string, string> = { link };
  if (process.platform === 'win32') {
    const script = join(repo.parent, 'short.cmd');
    writeFileSync(script, '@chcp 65001 >nul\r\n@for %%I in ("%REPO%") do @echo %%~sI\r\n');
    const short = execFileSync('cmd', ['/d', '/c', script], { encoding: 'utf8', env: { ...process.env, REPO: repo.dir } }).trim();
    if (short.includes('~') && existsSync(short)) names['short name'] = short;
  }
  return names;
}

/** A tiny project whose check needs nothing installed. */
export const PROJECT: Files = {
  'package.json': '{ "type": "module", "scripts": { "test": "node --test" } }\n',
  'price.js': 'export const price = (amount) => amount * 2;\n\n\n\nexport const tax = (amount) => amount / 10;\n',
  'total.js': "import { price } from './price.js';\nexport const total = (list) => list.reduce((sum, item) => sum + price(item), 0);\n",
  'price.test.js':
    "import test from 'node:test';\nimport assert from 'node:assert';\nimport { price } from './price.js';\ntest('doubles', () => assert.equal(price(2), 4));\ntest('zero', () => assert.equal(price(0), 0));\n",
  'total.test.js':
    "import test from 'node:test';\nimport assert from 'node:assert';\nimport { total } from './total.js';\ntest('adds up', () => assert.equal(total([1, 2]), 6));\n",
};

export const CHECK = 'node --test';

/**
 * A check that prints a test summary without starting a test runner, so many cases stay quick.
 * `body` may set `tests` and `fail`, and use `has(path)`.
 */
export const fakeCheck = (body: string): string =>
  `const fs = require('fs'); const has = (path) => fs.existsSync(path); let tests = 3, fail = 0;\n${body}\nconsole.log('# tests ' + tests + '\\n# fail ' + fail); process.exit(fail ? 1 : 0);\n`;
