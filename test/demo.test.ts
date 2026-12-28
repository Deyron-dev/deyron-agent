import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { type TestContext } from 'node:test';
import { createSample } from '../demo/sample.ts';
import { checkSample, createDemoServer, listen } from '../demo/server.ts';
import { describeSample, type Message, type Recording, type ReportView } from '../demo/view.ts';

const EXPECTED: Record<string, string> = {
  'free-shipping': 'checked',
  'order-receipts': 'checked',
  'prices-in-cents': 'blocked',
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
  assert.deepEqual(branches.find((branch) => branch.name === 'prices-in-cents')?.failedTogether, ['a $20 order pays for shipping']);
  assert.deepEqual(order, ['free-shipping', 'order-receipts', 'simplify-payments']);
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

interface Explained { title: string; why: string; next: string[]; checks: Array<{ state: string; label: string }> }

test('every result says why it happened and what to do next', async () => {
  await import(pathToFileURL(join(import.meta.dirname, '..', 'demo', 'page', 'explain.js')).href);
  const { explain, EXPLANATIONS, DECIDING } = (globalThis as unknown as {
    DEYRON: {
      explain(branch: ReportView['branches'][number], report: ReportView): Explained;
      EXPLANATIONS: Record<string, unknown>;
      DECIDING: Record<string, string[]>;
    };
  }).DEYRON;

  // Any code the engine can decide with needs an explanation. This one only informs.
  const types = await readFile(join(import.meta.dirname, '..', 'src', 'core', 'types.ts'), 'utf8');
  const codes = [.../ReasonCode =([^;]+);/.exec(types)![1]!.matchAll(/'([^']+)'/g)].map((match) => match[1] as string);
  const expected = codes.filter((code) => code !== 'check-config-changed').sort();
  assert.ok(expected.length > 15);
  assert.deepEqual(Object.keys(EXPLANATIONS).sort(), expected);
  assert.deepEqual(Object.values(DECIDING).flat().sort(), expected);

  const last = (await readRecording()).recording.messages.at(-1);
  assert.equal(last?.type, 'report');
  if (last?.type !== 'report') return;
  const titles = last.report.branches.map((branch) => {
    const { title, why, next, checks } = explain(branch, last.report);
    assert.ok(why.length > 40 && next.length > 0 && checks.length === 5, branch.name);
    assert.equal(checks.some((check) => check.state === 'fail'), branch.verdict === 'blocked', branch.name);
    assert.doesNotMatch([title, why, ...next].join(' '), /undefined|\bsafe\b|\bcorrect\b|guarantee/i);
    return [branch.name, title];
  });
  assert.deepEqual(Object.fromEntries(titles), {
    'free-shipping': 'Passes alone and with the others',
    'order-receipts': 'Passes alone and with the others',
    'simplify-payments': 'Passes its own tests, but not the original ones',
    'prices-in-cents': 'Breaks when merged with free-shipping',
    'coupon-codes': 'Edits the same lines as order-receipts',
  });
});

test('explanations hold up for results the sample does not show', async () => {
  const { explain } = (globalThis as unknown as { DEYRON: { explain(branch: unknown, report: unknown): Explained } }).DEYRON;
  const branch = { name: 'a', verdict: 'blocked', summary: '', reasons: [], findings: [], clashes: [], failedTogether: [], outcome: null, tests: null };
  const report = { branches: [branch], order: [], combinedTests: null, combinedOutcome: null };
  const result = (changes: object) => explain({ ...branch, ...changes }, report);

  assert.match(result({ reasons: [{ code: 'base-conflict', message: '', files: ['x.js'] }] }).why, /changed the same lines/);
  assert.match(result({ reasons: [{ code: 'base-conflict', message: '' }] }).why, /no shared history/);
  const failed = result({ outcome: 'failed', reasons: [{ code: 'check-failed', message: '' }] });
  assert.equal(failed.title, 'Its own tests fail');
  assert.equal(failed.checks[1]?.state, 'fail');
  const packages = result({
    verdict: 'needs-decision', outcome: 'passed', findings: [{ level: 'alert', code: 'dependencies-changed', message: '', files: [] }],
  });
  assert.equal(packages.checks[4]?.label, 'Changed packages');
  assert.equal(result({ verdict: 'unverified', reasons: [{ code: 'base-unhealthy', message: '' }] }).title, 'Main has to be fixed first');
  // A branch that passed alone must not claim it was tested with others when that never ran.
  const alone = explain({ ...branch, verdict: 'checked', outcome: 'passed' }, { ...report, order: ['a', 'b'] });
  assert.equal(alone.title, 'Passes its tests');
  assert.doesNotMatch(alone.why, /merged as well/);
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
  // Saves sent together can arrive in any order.
  const saved = (JSON.parse(await readFile(file, 'utf8')) as Array<{ id: string }>).sort((x, y) => x.id.localeCompare(y.id));
  assert.deepEqual(saved, [{ id: 'a', why: 'första 测试' }, { id: 'b', frequency: 'Never' }]);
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
