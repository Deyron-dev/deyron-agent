import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { Evidence } from './types.ts';

const STORE_VERSION = 2;
const KEEP_RESULTS = 500;

interface LastChecked {
  commit: string;
  base: string;
  key: string;
  at: string;
}

interface StoreFile {
  version: number;
  results: Record<string, Evidence>;
  /** Last check per branch, used only to explain why evidence went stale. */
  branches: Record<string, LastChecked>;
}

/** What a result depends on. If any part changes, the old result no longer applies. */
export interface Recipe {
  check: string;
  setup: string | null;
  links: string[];
  linkState: string;
  /** Changes when a variable that the user passes on gets another value. */
  variables: string;
}

export function evidenceKey(tree: string, recipe: Recipe): string {
  const parts = [tree, recipe.check, recipe.setup, recipe.links, recipe.linkState, recipe.variables, process.platform, process.arch, process.version];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** Changes when an install modifies a linked folder. Results from before folders were copied may be wrong, so they never match. */
export async function describeLinks(root: string, links: string[]): Promise<string> {
  const states = await Promise.all(
    links.map(async (link) => {
      for (const path of [join(root, link, '.package-lock.json'), join(root, link)]) {
        try {
          const info = await stat(path);
          return `${link}:${info.mtimeMs}:${info.size}`;
        } catch {
          // Try the next path.
        }
      }
      return `${link}:missing`;
    }),
  );
  return links.length ? `copied|${states.join('|')}` : '';
}

const LOCK_WAIT_MS = 10_000;
const LOCK_STALE_MS = 30_000;

export class EvidenceStore {
  private readonly file: string;
  private data: StoreFile;
  /** What this run adds. Saving puts it on top of what other runs saved meanwhile. */
  private readonly added: StoreFile = { version: STORE_VERSION, results: {}, branches: {} };
  private readonly forgottenLinks = new Set<string>();
  private unsaved = false;
  private queue: Promise<void> = Promise.resolve();

  private constructor(file: string, data: StoreFile) {
    this.file = file;
    this.data = data;
  }

  static async open(dir: string): Promise<EvidenceStore> {
    const file = join(dir, 'evidence.json');
    return new EvidenceStore(file, await read(file));
  }

  get(key: string): Evidence | null {
    return this.data.results[key] ?? null;
  }

  lastChecked(branch: string): LastChecked | null {
    return this.data.branches[branch] ?? null;
  }

  put(evidence: Evidence): void {
    this.data.results[evidence.key] = this.added.results[evidence.key] = evidence;
    this.unsaved = true;
  }

  /** Removes every result that used this linked folder, also the ones that are already saved. */
  forgetLink(name: string): void {
    this.forgottenLinks.add(name);
    for (const { results } of [this.data, this.added]) {
      for (const [key, evidence] of Object.entries(results)) if (this.isForgotten(evidence)) delete results[key];
    }
    this.unsaved = true;
  }

  private isForgotten(evidence: Evidence): boolean {
    return evidence.links.some((link) => this.forgottenLinks.has(link));
  }

  noteBranch(branch: string, entry: LastChecked): void {
    this.data.branches[branch] = this.added.branches[branch] = entry;
    this.unsaved = true;
  }

  /** Saves what is new. Several saves at once, also from other programs, keep all results. */
  save(): Promise<void> {
    const next = this.queue.then(async () => {
      if (!this.unsaved) return;
      this.unsaved = false;
      try {
        await mkdir(dirname(this.file), { recursive: true });
        await withLock(`${this.file}.lock`, () => this.write());
      } catch (error) {
        this.unsaved = true;
        throw error;
      }
    });
    this.queue = next.catch(() => {});
    return next;
  }

  private async write(): Promise<void> {
    await keepOlderVersion(this.file);
    const disk = await read(this.file);
    const results = Object.entries({ ...disk.results, ...this.added.results })
      .filter(([, evidence]) => !this.isForgotten(evidence))
      .sort(([, a], [, b]) => b.ranAt.localeCompare(a.ranAt))
      .slice(0, KEEP_RESULTS);
    const data: StoreFile = {
      version: STORE_VERSION, results: Object.fromEntries(results), branches: { ...disk.branches, ...this.added.branches },
    };
    const temporary = `${this.file}.${process.pid}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(data, null, 1));
      await replaceFile(temporary, this.file);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}

async function read(file: string): Promise<StoreFile> {
  try {
    const data = JSON.parse(await readFile(file, 'utf8')) as StoreFile;
    if (data.version === STORE_VERSION && data.results && data.branches) return data;
  } catch {
    // Missing or damaged evidence means "not checked", which is the safe reading.
  }
  return { version: STORE_VERSION, results: {}, branches: {} };
}

/** Older results may contain the mistakes this version fixes. They are set aside, not deleted. */
async function keepOlderVersion(file: string): Promise<void> {
  let version: unknown;
  try {
    version = (JSON.parse(await readFile(file, 'utf8')) as StoreFile).version;
  } catch {
    return;
  }
  if (typeof version === 'number' && version !== STORE_VERSION) await replaceFile(file, file.replace(/\.json$/, `-v${version}.json`));
}

/** Antivirus and other programs on Windows can hold a file for a moment. */
async function replaceFile(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await wait(50);
    }
  }
}

async function withLock(lock: string, task: () => Promise<void>): Promise<void> {
  const started = Date.now();
  for (;;) {
    try {
      await (await open(lock, 'wx')).close();
      break;
    } catch (error) {
      // Windows reports EPERM while another program is just removing the lock.
      if (!['EEXIST', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      const age = await stat(lock).then((info) => Date.now() - info.mtimeMs, () => 0);
      if (age > LOCK_STALE_MS) await rm(lock, { force: true });
      else if (Date.now() - started > LOCK_WAIT_MS) throw new Error('another DEYRON run is using the results file');
      else await wait(40);
    }
  }
  try {
    await task();
  } finally {
    await rm(lock, { force: true, maxRetries: 8, retryDelay: 50 });
  }
}
