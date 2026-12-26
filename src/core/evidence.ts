import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Evidence } from './types.ts';

const STORE_VERSION = 1;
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
}

export function evidenceKey(tree: string, recipe: Recipe): string {
  const parts = [tree, recipe.check, recipe.setup, recipe.links, recipe.linkState, process.platform, process.arch, process.version];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** Changes when an install modifies a linked folder. */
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
  return states.join('|');
}

export class EvidenceStore {
  private readonly file: string;
  private data: StoreFile;

  private constructor(file: string, data: StoreFile) {
    this.file = file;
    this.data = data;
  }

  static async open(dir: string): Promise<EvidenceStore> {
    const file = join(dir, 'evidence.json');
    const empty: StoreFile = { version: STORE_VERSION, results: {}, branches: {} };
    try {
      const data = JSON.parse(await readFile(file, 'utf8')) as StoreFile;
      return new EvidenceStore(file, data.version === STORE_VERSION && data.results && data.branches ? data : empty);
    } catch {
      // Missing or damaged evidence means "not checked", which is the safe reading.
      return new EvidenceStore(file, empty);
    }
  }

  get(key: string): Evidence | null {
    return this.data.results[key] ?? null;
  }

  lastChecked(branch: string): LastChecked | null {
    return this.data.branches[branch] ?? null;
  }

  put(evidence: Evidence): void {
    this.data.results[evidence.key] = evidence;
  }

  noteBranch(branch: string, entry: LastChecked): void {
    this.data.branches[branch] = entry;
  }

  async save(): Promise<void> {
    const newest = Object.entries(this.data.results)
      .sort(([, a], [, b]) => b.ranAt.localeCompare(a.ranAt))
      .slice(0, KEEP_RESULTS);
    this.data.results = Object.fromEntries(newest);
    await mkdir(join(this.file, '..'), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(this.data, null, 1));
      await rename(temporary, this.file);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
