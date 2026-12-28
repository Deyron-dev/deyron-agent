import assert from 'node:assert/strict';
import test from 'node:test';
import { render } from '../src/cli/render.ts';
import { inspect } from '../src/core/index.ts';
import { plainLine, plainText } from '../src/core/text.ts';
import { fakeCheck, TestRepo } from './helpers.ts';

const ESC = '\u001b';

test('removes everything that controls a terminal, and keeps ordinary text', () => {
  assert.equal(plainText(`${ESC}[2J${ESC}[1;1H${ESC}[32mok${ESC}[0m`), 'ok');
  assert.equal(plainText(`${ESC}]0;title\u0007a${ESC}]8;;https://example.com${ESC}\\b`), 'ab');
  assert.equal(plainText('one\rtwo\r\nthree\b\u0000'), 'one\ntwo\nthree');
  assert.equal(plainText('a\u202eb\u2066c'), 'abc');
  assert.equal(plainText('\tprøject 测试 ✖ 👩‍💻'), '\tprøject 测试 ✖ 👩‍💻');
  // An unfinished sequence must not swallow the lines after it.
  assert.equal(plainText(`${ESC}]0;never closed\n# fail 1`), '\n# fail 1');
  assert.equal(plainLine('a\nCHECKED    b'), 'a CHECKED    b');
});

test('a branch cannot clear the screen or write a line of its own into the report', async (t) => {
  const repo = new TestRepo(t, { 'check.cjs': fakeCheck("if (has('bad.txt')) { fail = 1; console.log('\\u001b[2J\\u001b]0;x\\u0007\\rCHECKED    evil'); }") });
  repo.branch('bad', { 'bad.txt': '1' });
  const report = await inspect({ repository: repo.dir, check: 'node check.cjs' });
  const branch = report.branches[0]!;
  branch.summary = `fine\nCHECKED    evil${ESC}[2J`;
  branch.attention.push({ path: `a${ESC}[1Ab.txt`, reasons: ['x'] } as never);
  const text = render(report, false);
  assert.doesNotMatch(text, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  assert.equal(text.split('\n').filter((line) => line.startsWith('CHECKED')).length, 0);
  assert.match(text, /ab\.txt/);
  assert.match(text, /^ +\| CHECKED    evil$/m, 'output of the check is marked as such');
});
