import { realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative } from 'node:path';

/** `path` seen from `folder`, or null when it is not inside. Compares names only. */
export function within(folder: string, path: string): string | null {
  const inside = relative(folder, path);
  return inside === '..' || /^\.\.[\\/]/.test(inside) || isAbsolute(inside) ? null : inside;
}

/**
 * Recognises folders by what they are, not by how they are written. One folder can have several names:
 * through a link (`/tmp` on macOS), a short name (`RUNNER~1` on Windows), or other upper and lower case.
 * Missing such a name would let a check use the user's own files instead of those of the branch.
 */
export class Places {
  readonly roots: string[];
  private readonly wanted = new Set<string>();
  private readonly known = new Map<string, Promise<string | null>>();

  private constructor(roots: string[]) {
    this.roots = roots;
  }

  static async of(roots: string[]): Promise<Places> {
    const places = new Places([...new Set(roots)]);
    for (const root of places.roots) {
      const identity = await places.identify(root);
      if (identity) places.wanted.add(identity);
    }
    return places;
  }

  private identify(path: string): Promise<string | null> {
    let found = this.known.get(path);
    if (!found) {
      found = identityOf(path);
      this.known.set(path, found);
    }
    return found;
  }

  async isRoot(path: string): Promise<boolean> {
    const identity = await this.identify(path);
    return identity !== null && this.wanted.has(identity);
  }

  /** The innermost folder on the way to `path` that is one of the roots, as `path` writes it. The end of `path` need not exist. */
  async rootOf(path: string): Promise<string | null> {
    if (!isAbsolute(path)) return null;
    for (let folder = path; ; folder = dirname(folder)) {
      if (await this.isRoot(folder)) return folder;
      if (dirname(folder) === folder) return null;
    }
  }

  /** `path` seen from the root that contains it, or null. */
  async locate(path: string): Promise<string | null> {
    const root = await this.rootOf(path);
    if (root !== null) return relative(root, path);
    // A link from elsewhere can lead to somewhere inside a root.
    const real = await realpath(path).catch(() => null);
    const other = real && (await this.rootOf(real));
    return other ? relative(other, real) : null;
  }
}

async function identityOf(path: string): Promise<string | null> {
  try {
    const { dev, ino } = await stat(path, { bigint: true });
    // Some network drives do not number their files.
    return ino ? `${dev}:${ino}` : `path ${await realpath(path)}`;
  } catch {
    return null;
  }
}

/** The one name of a folder that programs running in it will see. */
export const realName = (path: string): Promise<string> => realpath(path).catch(() => path);
