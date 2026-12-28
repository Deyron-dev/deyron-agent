import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { git, gitLine, gitRaw, mapLimit } from './git.ts';

export interface Repository {
  /** Main working copy, or the Git folder for a bare repository. */
  root: string;
  commonDir: string;
  bare: boolean;
  /** The main working copy and all worktrees. */
  worktrees: string[];
  /** Git can take merge rules from a commit. Older versions ignore `.gitattributes` here. */
  readsAttributes: boolean;
}

/** `git merge-tree --write-tree` is what merges without touching any file. */
const OLDEST_GIT = 2.38;

async function gitVersion(): Promise<number> {
  const answer = await gitRaw(process.cwd(), ['version']).catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'ENOENT' ? new Error('Git was not found. Install it from https://git-scm.com and try again') : error;
  });
  const [, major = '0', minor = '0'] = /(\d+)\.(\d+)/.exec(answer.stdout) ?? [];
  // Two digits, so that 2.5 is older than 2.38.
  return Number(major) + Number(minor) / 100;
}

export interface Candidate {
  name: string;
  ref: string | null;
  commit: string;
  worktree: string | null;
  uncommittedFiles: number;
  agent: string | null;
  /** False when it was read from a remote, so the user may never have looked at it. */
  local: boolean;
}

export async function openRepository(path: string): Promise<Repository> {
  const version = await gitVersion();
  if (version < OLDEST_GIT) throw new Error(`Git ${OLDEST_GIT} or newer is needed, and this is ${version.toFixed(2)}`);
  if (!existsSync(resolve(path))) throw new Error(`Folder not found: ${resolve(path)}`);
  const probe = await gitRaw(resolve(path), ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (probe.code !== 0) throw new Error(`Not a Git repository: ${resolve(path)}`);
  const commonDir = resolve(probe.stdout.trim());
  const bare = (await gitLine(commonDir, ['rev-parse', '--is-bare-repository'])) === 'true';
  const trees = await listWorktrees(path);
  const main = trees[0];
  // A repository's config says it is not bare, but asking from inside .git can say otherwise.
  const root = main && !main.bare ? main.path : commonDir;
  return {
    root, commonDir, bare: main ? main.bare : bare,
    worktrees: trees.filter((tree) => !tree.bare && !tree.missing).map((tree) => tree.path),
    readsAttributes: version >= 2.41,
  };
}

export async function resolveBase(repo: Repository, requested?: string): Promise<{ name: string; commit: string }> {
  const remoteHead = await gitRaw(repo.root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  const remoteName = remoteHead.code === 0 ? remoteHead.stdout.trim() : '';
  const names = requested
    ? [requested]
    : [remoteName.replace(/^origin\//, ''), 'main', 'master', 'trunk', 'develop', remoteName].filter(Boolean);
  for (const name of names) {
    const found = await gitRaw(repo.root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`]);
    if (found.code === 0) return { name, commit: found.stdout.trim() };
  }
  throw new Error(
    requested ? `Base branch not found: ${requested}` : 'Could not find the main branch. Name it with the base option.',
  );
}

interface Worktree {
  path: string;
  head: string;
  branch: string | null;
  bare: boolean;
  missing: boolean;
}

async function listWorktrees(cwd: string): Promise<Worktree[]> {
  const text = await git(cwd, ['worktree', 'list', '--porcelain', '-z']);
  const list: Worktree[] = [];
  for (const block of text.split('\0\0')) {
    const entry: Worktree = { path: '', head: '', branch: null, bare: false, missing: false };
    for (const line of block.split('\0')) {
      const space = line.indexOf(' ');
      const key = space === -1 ? line : line.slice(0, space);
      const value = space === -1 ? '' : line.slice(space + 1);
      if (key === 'worktree') entry.path = resolve(value);
      else if (key === 'HEAD') entry.head = value;
      else if (key === 'branch') entry.branch = value;
      else if (key === 'bare') entry.bare = true;
      else if (key === 'prunable') entry.missing = true;
    }
    if (entry.path) list.push(entry);
  }
  return list;
}

const AGENT_NAMES: Array<[RegExp, string]> = [
  [/(^|\/)claude[/-]|claude\b.*@anthropic|co-authored-by:\s*claude/i, 'Claude Code'],
  [/(^|\/)codex[/-]|co-authored-by:\s*codex|codex\b.*@openai/i, 'Codex'],
  [/(^|\/)copilot[/-]|copilot-swe-agent|co-authored-by:\s*copilot/i, 'Copilot'],
  [/(^|\/)cursor[/-]|cursoragent|co-authored-by:\s*cursor/i, 'Cursor'],
  [/(^|\/)jules[/-]|google-labs-jules/i, 'Jules'],
  [/(^|\/)devin[/-]|devin-ai-integration/i, 'Devin'],
  [/co-authored-by:\s*(gemini|antigravity)/i, 'Gemini'],
  [/(^|\/)opencode[/-]|co-authored-by:\s*opencode/i, 'OpenCode'],
];

/** A guess from naming habits and commit credits. It is a label, never used for a verdict. */
export function guessAgent(branchName: string, commitText: string): string | null {
  for (const [pattern, name] of AGENT_NAMES) if (pattern.test(branchName)) return name;
  for (const [pattern, name] of AGENT_NAMES) if (pattern.test(commitText)) return name;
  return null;
}

async function countUncommitted(worktree: string): Promise<number> {
  const status = await gitRaw(worktree, ['status', '--porcelain', '-z', '--no-renames']);
  return status.code === 0 ? status.stdout.split('\0').filter(Boolean).length : 0;
}

export const countFiles = (amount: number): string => `${amount} file${amount === 1 ? '' : 's'}`;

/** Work that exists but is not in the report, so that nothing is left out silently. */
export async function findLeftOut(
  repo: Repository,
  base: { name: string; commit: string },
  candidates: Candidate[],
  refPrefixes: string[] = [],
): Promise<string[]> {
  const lines: string[] = [];
  const refs = (await git(repo.root, ['for-each-ref', `--no-merged=${base.commit}`, '--format=%(refname)%09%(objectname)%09%(symref)', 'refs/remotes/']))
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t') as [string, string, string]);
  const known = new Set(candidates.map((item) => item.commit));
  const missing: string[] = [];
  for (const [ref, commit, symref] of refs) {
    const name = ref.slice('refs/remotes/'.length);
    const local = name.slice(name.indexOf('/') + 1);
    if (symref || known.has(commit) || name === base.name || local === base.name) continue;
    if (refPrefixes.some((prefix) => ref.startsWith(prefix))) continue;
    const mine = candidates.find((item) => item.name === local);
    if (mine) {
      if ((await gitRaw(repo.root, ['merge-base', '--is-ancestor', commit, mine.commit])).code === 0) continue;
      lines.push(`${name} has commits that your ${local} does not have`);
    } else missing.push(name);
  }
  if (missing.length) {
    const more = missing.length > 5 ? ` and ${missing.length - 5} more` : '';
    lines.push(`${missing.length} branch${missing.length === 1 ? '' : 'es'} found only on a remote: ${missing.slice(0, 5).join(', ')}${more}`);
  }
  for (const tree of await listWorktrees(repo.root)) {
    if (tree.bare || tree.missing || candidates.some((item) => item.worktree === tree.path)) continue;
    const amount = await countUncommitted(tree.path);
    if (amount) lines.push(`${countFiles(amount)} not committed yet in ${tree.branch?.replace('refs/heads/', '') ?? tree.path}`);
  }
  return lines;
}

/** Where every branch and tag points, to notice changes made during a run. */
export async function readRefs(repo: Repository): Promise<Map<string, string>> {
  const text = await git(repo.root, ['for-each-ref', '--format=%(refname:short)%09%(objectname)', 'refs/heads/', 'refs/tags/']);
  return new Map(text.split('\n').filter(Boolean).map((line) => line.split('\t') as [string, string]));
}

/** Every branch or detached worktree with commits that the base does not have. */
export async function discover(
  repo: Repository,
  base: { name: string; commit: string },
  options: { branches?: string[]; refPrefixes?: string[] } = {},
): Promise<Candidate[]> {
  const prefixes = ['refs/heads/', ...(options.refPrefixes ?? [])];
  const refs = (await git(repo.root, ['for-each-ref', '--format=%(refname)%09%(objectname)%09%(symref)', ...prefixes]))
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t') as [string, string, string])
    .filter(([, , symref]) => !symref);
  const worktrees = (await listWorktrees(repo.root)).filter((tree) => !tree.bare && !tree.missing);

  const found: Array<Omit<Candidate, 'uncommittedFiles' | 'agent' | 'local'>> = refs.map(([ref, commit]) => ({
    name: ref.replace(/^refs\/(heads|remotes)\//, '').replace(/^refs\//, ''),
    ref,
    commit,
    worktree: worktrees.find((tree) => tree.branch === ref)?.path ?? null,
  }));
  // Some tools, such as the Codex app, leave their work on a detached HEAD.
  for (const tree of worktrees) {
    if (tree.branch || found.some((item) => item.commit === tree.head)) continue;
    found.push({ name: `worktree:${tree.path}`, ref: null, commit: tree.head, worktree: tree.path });
  }

  const wanted = options.branches?.length ? new Set(options.branches) : null;
  if (wanted) {
    const missing = [...wanted].filter((name) => !found.some((item) => item.name === name));
    if (missing.length) throw new Error(`Branch not found: ${missing.join(', ')}`);
  }

  const seen = new Set<string>();
  const selected = found.filter((item) => {
    if (item.name === base.name || item.commit === base.commit) return false;
    if (wanted && !wanted.has(item.name)) return false;
    // A local branch and its remote copy at the same commit are one piece of work.
    if (!wanted && seen.has(item.commit)) return false;
    seen.add(item.commit);
    return true;
  });

  const candidates = await mapLimit(selected, 8, async (item): Promise<Candidate | null> => {
    const text = await git(repo.root, [
      'log', '--max-count=50', '--format=%an <%ae>%n%B', '--end-of-options', `${base.commit}..${item.commit}`, '--',
    ]);
    if (!text.trim()) return null;
    const uncommittedFiles = item.worktree ? await countUncommitted(item.worktree) : 0;
    const local = item.ref === null || item.ref.startsWith('refs/heads/');
    return { ...item, uncommittedFiles, agent: guessAgent(item.name, text), local };
  });
  return candidates.filter((item) => item !== null);
}
