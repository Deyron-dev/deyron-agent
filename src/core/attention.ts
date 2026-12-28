import { isCheckConfig, isTestPath } from './tamper.ts';
import type { AttentionFile } from './types.ts';

export interface ChangedFile {
  path: string;
  previousPath: string;
  status: string;
  lines: number;
}

const SENSITIVE: Array<[RegExp, string]> = [
  [/(?:^|[/_.-])(?:auth(?:n|z|enticat\w+|oriz\w+)?|login|session|password|passwd|permissions?|oauth|jwt|crypto|secrets?|acl|rbac)(?:[/_.-]|$)/i, 'access or security code'],
  [/(?:^|[/_.-])(?:payments?|billing|checkout|invoices?|stripe|refunds?|wallet)(?:[/_.-]|$)/i, 'payment code'],
  [/(?:^|\/)migrations?\/|\.sql$/i, 'database change'],
  [/(?:^|\/)(?:dockerfile[^/]*|docker-compose[^/]*|[^/]+\.tf)$/i, 'deployment setup'],
];

const DEPENDENCIES =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|uv\.lock|pipfile\.lock|requirements[^/]*\.txt|cargo\.lock|go\.sum|gemfile\.lock|composer\.lock)$/i;

export const isDependencyFile = (path: string): boolean => DEPENDENCIES.test(path);

/** The few files most worth a person's time, each with the reason. */
export function rankAttention(
  files: ChangedFile[],
  alertFiles: Set<string>,
  sharedWith: (path: string) => number,
  limit = 5,
): AttentionFile[] {
  const ranked: AttentionFile[] = [];
  for (const file of files) {
    const reasons: string[] = [];
    let score = 0;
    const add = (points: number, reason: string) => {
      score += points;
      reasons.push(reason);
    };
    if (alertFiles.has(file.path)) add(5, isTestPath(file.path) ? 'existing tests changed or removed' : 'changes how the project is tested');
    if (!isTestPath(file.path)) {
      for (const [pattern, reason] of SENSITIVE) if (pattern.test(file.path)) add(4, reason);
    }
    if (isDependencyFile(file.path)) add(2, 'dependency change');
    if (isCheckConfig(file.path) && !alertFiles.has(file.path)) add(3, 'changes how the project is tested');
    const others = sharedWith(file.path);
    if (others > 0) add(2 + Math.min(others, 3), `also changed by ${others} other branch${others === 1 ? '' : 'es'}`);
    if (file.lines >= 300 && !isDependencyFile(file.path)) add(1, `large change (${file.lines} lines)`);
    if (score > 0) ranked.push({ path: file.path, reasons, score });
  }
  return ranked.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, limit);
}
