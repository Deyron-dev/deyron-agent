import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createSample } from '../demo/sample.ts';
import { checkSample, createDemoServer, listen } from '../demo/server.ts';
import { describeSample, type Message, type Recording } from '../demo/view.ts';

const EXPECTED: Record<string, string> = {
  'prices-in-cents': 'checked',
  'order-receipts': 'checked',
  'free-shipping': 'blocked',
  'coupon-codes': 'blocked',
  'simplify-payments': 'needs-decision',
};

function assertStory(messages: Message[]): void {
  const last = messages.at(-1);
  assert.equal(last?.type, 'report');
  if (last?.type !== 'report') return;
  const { branches, order } = last.report;
  assert.deepEqual(Object.fromEntries(branches.map((branch) => [branch.name, branch.verdict])), EXPECTED);
  assert.ok(branches.every((branch) => branch.outcome === 'passed'), 'every branch passes its own tests');
  assert.deepEqual(branches.find((branch) => branch.name === 'free-shipping')?.failedTogether, ['a $20 order pays for shipping']);
  assert.deepEqual(order, ['prices-in-cents', 'order-receipts', 'simplify-payments']);
}

async function readRecording(): Promise<{ text: string; recording: Recording }> {
  const text = await readFile(join(import.meta.dirname, '..', 'demo', 'page', 'recording.js'), 'utf8');
  return { text, recording: JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Recording };
}

test('the demo tells its story with real results, then cleans up', async (t) => {
  const project = await createSample();
  t.after(project.remove);
  const messages: Message[] = [];
  await checkSample(project, (message) => messages.push(message));
  assertStory(messages);
  assert.deepEqual((await readRecording()).recording.sample, await describeSample(project), 'recording is out of date: run node demo/server.ts --record');
  assert.equal((await project.git('status', '--porcelain')).trim(), '');
  await project.remove();
  assert.equal(existsSync(dirname(project.dir)), false);
});

test('the saved recording tells the same story and holds no local paths', async () => {
  const { text, recording } = await readRecording();
  assertStory(recording.messages);
  assert.doesNotMatch(text, /[A-Za-z]:\\\\|\/Users\/|\/home\/|\/tmp\//);
});

async function startServer(t: TestContext): Promise<{ url: string; file: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'deyron-test-'));
  const file = join(dir, 'notes', 'interviews.json');
  const server = createDemoServer({ dir, git: async () => '', remove: async () => {} }, file);
  const url = await listen(server, 0);
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { url, file };
}

const put = (url: string, body: unknown) => fetch(`${url}/api/feedback`, { method: 'PUT', body: JSON.stringify(body) });

test('interviews are saved, changed and deleted', async (t) => {
  const { url, file } = await startServer(t);
  assert.deepEqual(await (await fetch(`${url}/api/feedback`)).json(), []);
  // At the same time, because a save must never overwrite another one.
  await Promise.all([put(url, { id: 'a', why: 'första 测试' }), put(url, { id: 'b' }), put(url, { id: 'c' })]);
  await put(url, { id: 'b', frequency: 'Never' });
  await fetch(`${url}/api/feedback/c`, { method: 'DELETE' });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), [{ id: 'a', why: 'första 测试' }, { id: 'b', frequency: 'Never' }]);
  assert.equal((await put(url, { id: 'd', why: 5 })).status, 500);
  assert.equal((await put(url, { why: 'no id' })).status, 500);
});

test('damaged notes are reported and never overwritten', async (t) => {
  const { url, file } = await startServer(t);
  await put(url, { id: 'a' });
  await writeFile(file, '[{"id": "a"');
  assert.equal((await fetch(`${url}/api/feedback`)).status, 500);
  assert.equal((await put(url, { id: 'b' })).status, 500);
  assert.equal(await readFile(file, 'utf8'), '[{"id": "a"');
});

test('other websites and unknown files are refused', async (t) => {
  const { url } = await startServer(t);
  assert.equal((await fetch(`${url}/api/feedback`, { headers: { origin: 'https://example.com' } })).status, 403);
  assert.equal((await fetch(`${url}/server.ts`)).status, 404);
  const status = await new Promise((resolve, reject) => {
    request(`${url}/api/feedback`, { headers: { host: 'example.com' } }, (response) => resolve(response.resume().statusCode)).on('error', reject).end();
  });
  assert.equal(status, 403);
});
