import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { inspect } from '../src/core/index.ts';
import { changeInterview, loadInterviews, parseInterviews } from './feedback.ts';
import { CHECK, createSample, type SampleProject } from './sample.ts';
import { describeSample, toView, type Message, type Recording } from './view.ts';

const PAGE = join(import.meta.dirname, 'page');
const FEEDBACK = join(import.meta.dirname, '..', 'feedback', 'interviews.json');
const PORT = 4310;
const FILES: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html'],
  '/index.html': ['index.html', 'text/html'],
  '/about.html': ['about.html', 'text/html'],
  '/feedback.html': ['feedback.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/explain.js': ['explain.js', 'text/javascript'],
  '/demo.js': ['demo.js', 'text/javascript'],
  '/feedback.js': ['feedback.js', 'text/javascript'],
  '/recording.js': ['recording.js', 'text/javascript'],
};

/** Runs the real engine on the sample project and reports every step as it happens. */
export async function checkSample(project: SampleProject, send: (message: Message) => void, signal?: AbortSignal): Promise<void> {
  const started = performance.now();
  const at = () => Math.round(performance.now() - started);
  const report = await inspect({
    repository: project.dir,
    base: 'main',
    check: CHECK,
    fresh: true,
    jobs: 3,
    timeoutMs: 60_000,
    signal,
    onEvent: (event) => send({ type: 'event', at: at(), event }),
  });
  send({ type: 'report', at: at(), report: await toView(project, report) });
}

export function createDemoServer(project: SampleProject, feedbackFile = FEEDBACK): Server {
  let busy = false;

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const json = (status: number, value: unknown): void => {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      response.end(JSON.stringify(value));
    };
    // Other websites open in the same browser must not be able to use this server.
    const port = request.socket.localPort;
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    const { host, origin } = request.headers;
    if (!host || !hosts.includes(host) || (origin && !hosts.includes(origin.replace(/^http:\/\//, '')))) {
      return json(403, { error: 'Not allowed' });
    }

    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    const route = `${request.method} ${pathname}`;
    const file = request.method === 'GET' ? FILES[pathname] : undefined;
    if (file) {
      const content = await readFile(join(PAGE, file[0]));
      response.writeHead(200, { 'content-type': `${file[1]}; charset=utf-8`, 'cache-control': 'no-store' });
      response.end(content);
      return;
    }
    if (route === 'GET /api/sample') return json(200, await describeSample(project));
    if (route === 'GET /api/feedback') return json(200, await loadInterviews(feedbackFile));
    if (route === 'PUT /api/feedback') {
      const [interview] = parseInterviews([await readJson(request)]);
      return json(200, await changeInterview(feedbackFile, interview?.['id'] as string, interview ?? null));
    }
    const removed = /^DELETE \/api\/feedback\/([\w-]+)$/.exec(route)?.[1];
    if (removed) return json(200, await changeInterview(feedbackFile, removed, null));

    if (route === 'POST /api/check') {
      if (busy) return json(409, { error: 'A check is already running' });
      busy = true;
      const controller = new AbortController();
      response.on('close', () => controller.abort(new Error('The page was closed')));
      response.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
      const send = (message: Message) => response.write(`${JSON.stringify(message)}\n`);
      try {
        await checkSample(project, send, controller.signal);
      } catch (error) {
        send({ type: 'error', at: 0, message: messageOf(error) });
      } finally {
        busy = false;
        response.end();
      }
      return;
    }
    json(404, { error: 'Not found' });
  };

  return createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: messageOf(error) }));
    });
  });
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > 1_000_000) throw new Error('Too much text');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Uses the given port, or any free one when it is taken. */
export async function listen(server: Server, port: number): Promise<string> {
  const attempt = (value: number) =>
    new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(value, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
  try {
    await attempt(port);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    await attempt(0);
  }
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function openBrowser(url: string): void {
  const [command, args]: [string, string[]] =
    process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  spawn(command, args, { stdio: 'ignore', windowsHide: true }).on('error', () => {});
}

async function record(project: SampleProject): Promise<void> {
  const messages: Message[] = [];
  await checkSample(project, (message) => messages.push(message));
  const recording: Recording = { recordedAt: new Date().toISOString(), sample: await describeSample(project), messages };
  const file = join(PAGE, 'recording.js');
  await writeFile(file, `// Made by: node demo/server.ts --record\nwindow.DEYRON_RECORDING = ${JSON.stringify(recording, null, 1)};\n`);
  console.log(`Saved ${file}`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'no-open': { type: 'boolean', default: false },
      record: { type: 'boolean', default: false },
      notes: { type: 'string', default: FEEDBACK },
    },
  });
  const project = await createSample();
  if (values.record) return record(project).finally(project.remove);

  const server = createDemoServer(project, values.notes);
  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    server.closeAllConnections();
    server.close();
    await project.remove();
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) process.on(signal, () => void stop());

  const url = await listen(server, PORT);
  console.log(`
  DEYRON demo is ready.

  Show this:      ${url}
  Explanation:    ${url}/about.html
  Your notes:     ${url}/feedback.html  (keep this off a shared screen)

  Press Ctrl+C to stop.
`);
  if (!values['no-open']) openBrowser(url);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    console.error(`demo: ${messageOf(error)}`);
    process.exitCode = 1;
  }
}
