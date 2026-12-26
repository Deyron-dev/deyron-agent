import { join } from 'node:path';
import { isDependencyFile, rankAttention, type ChangedFile } from './attention.ts';
import { discover, openRepository, resolveBase, type Candidate } from './discover.ts';
import { describeLinks, evidenceKey, EvidenceStore, type Recipe } from './evidence.ts';
import { mapLimit } from './git.ts';
import { countTests, runCommand, tail } from './runner.ts';
import { findTampering, needsContent, type FileChange } from './tamper.ts';
import {
  REPORT_SCHEMA,
  type BranchReport,
  type Evidence,
  type Finding,
  type InspectOptions,
  type Outcome,
  type PairIssue,
  type Reason,
  type Report,
  type Verdict,
} from './types.ts';
import { Workbench } from './workbench.ts';

const GIT_JOBS = 8;
const DEFAULT_TIMEOUT_MS = 10 * 60_000;

interface Work {
  candidate: Candidate;
  /** The nearest other candidate whose commit this branch contains. */
  parent: Candidate | null;
  files: ChangedFile[];
  changedLines: number;
  findings: Finding[];
  reasons: Reason[];
  /** Commit in the scratch repository: base plus this branch. Null when they conflict. */
  merged: string | null;
  evidence: Evidence | null;
  inBase: boolean;
}

/**
 * Inspects every unmerged branch and returns a report. The repository is only read;
 * stored evidence is the one thing written, in `storeDir`.
 */
export async function inspect(options: InspectOptions): Promise<Report> {
  const started = performance.now();
  const emit = options.onEvent ?? (() => {});
  const check = options.check?.trim() || null;
  const links = [...new Set(options.links ?? [])];

  emit({ type: 'phase', phase: 'discover' });
  const repo = await openRepository(options.repository);
  const base = await resolveBase(repo, options.base);
  const candidates = await discover(repo, base, options);
  const store = await EvidenceStore.open(options.storeDir ?? join(repo.commonDir, 'deyron'));
  const bench = await Workbench.open(repo);

  try {
    const recipe: Recipe | null = check
      ? { check, setup: options.setup?.trim() || null, links, linkState: await describeLinks(repo.root, links) }
      : null;
    const checker = new Checker(bench, store, recipe, options);

    emit({ type: 'phase', phase: 'compare' });
    const parents = await findParents(bench, base.commit, candidates);
    const work = await mapLimit(candidates, GIT_JOBS, (candidate) =>
      compare(bench, base.commit, candidate, parents.get(candidate) ?? null, links),
    );
    const mergeable = work.filter((item) => item.merged && !item.inBase);
    const conflicts = await findConflicts(bench, mergeable);

    emit({ type: 'phase', phase: 'base' });
    const baseEvidence = await checker.evaluate(base.commit, base.name);
    const baseUsable = baseEvidence?.outcome === 'passed';

    emit({ type: 'phase', phase: 'branches' });
    if (baseUsable) {
      await mapLimit(mergeable, options.jobs ?? 1, async (item) => {
        item.evidence = await checker.evaluate(item.merged as string, item.candidate.name);
      });
    }
    for (const item of mergeable) judgeAlone(item, base.commit, baseEvidence, check, store);

    emit({ type: 'phase', phase: 'together' });
    const together = await combine(bench, checker, mergeable, conflicts, baseUsable);

    if (recipe && options.run !== false && baseUsable) {
      const at = new Date().toISOString();
      for (const item of mergeable) {
        if (!item.evidence) continue;
        const { name, commit } = item.candidate;
        store.noteBranch(name, { commit, base: base.commit, key: item.evidence.key, at });
      }
      await store.save();
    } else if (checker.runs > 0) {
      await store.save();
    }

    inheritDecisions(work);
    const sharedWith = countSharedFiles(work);
    const branches = work.map((item) => toBranchReport(item, sharedWith));
    const rank = new Map(together.order.map((name, index) => [name, index]));
    branches.sort(
      (a, b) => (rank.get(a.name) ?? Infinity) - (rank.get(b.name) ?? Infinity) || a.name.localeCompare(b.name),
    );

    emit({ type: 'phase', phase: 'done' });
    return {
      schema: REPORT_SCHEMA,
      generatedAt: new Date().toISOString(),
      repository: repo.root,
      base: { ...base, evidence: baseEvidence },
      check,
      branches,
      pairIssues: [...withoutInherited(conflicts, work), ...together.issues],
      plan: { order: together.order, combinedEvidence: together.evidence, summary: planSummary(together, baseEvidence, check) },
      notChecked: listNotChecked(branches, check),
      stats: {
        checkRuns: checker.runs,
        reusedResults: checker.reused,
        durationMs: Math.round(performance.now() - started),
      },
      warnings: [...checker.warnings, ...bench.warnings],
    };
  } finally {
    await bench.close();
  }
}

type Attempt = Pick<Evidence, 'outcome' | 'exitCode' | 'durationMs' | 'tests' | 'outputTail' | 'leftProcesses'>;

/** Runs the project's check on a commit, or reuses a result for identical content. */
class Checker {
  runs = 0;
  reused = 0;
  readonly warnings: string[] = [];
  private readonly bench: Workbench;
  private readonly store: EvidenceStore;
  private readonly recipe: Recipe | null;
  private readonly options: InspectOptions;
  private readonly active = new Map<string, Promise<Evidence>>();

  constructor(bench: Workbench, store: EvidenceStore, recipe: Recipe | null, options: InspectOptions) {
    this.bench = bench;
    this.store = store;
    this.recipe = recipe;
    this.options = options;
  }

  async evaluate(commit: string, label: string): Promise<Evidence | null> {
    if (!this.recipe) return null;
    const recipe = this.recipe;
    const tree = await this.bench.treeOf(commit);
    const key = evidenceKey(tree, recipe);

    const running = this.active.get(key);
    if (running) return this.reuse(await running, label);
    const stored = this.options.fresh ? null : this.store.get(key);
    if (stored && (stored.outcome === 'passed' || stored.outcome === 'failed')) return this.reuse(stored, label);
    if (this.options.run === false) return null;

    const job = this.execute(commit, tree, key, recipe, label);
    this.active.set(key, job);
    return job;
  }

  private reuse(evidence: Evidence, label: string): Evidence {
    this.reused++;
    this.options.onEvent?.({ type: 'run-finished', label, outcome: evidence.outcome, durationMs: 0, reused: true });
    return { ...evidence, reused: true };
  }

  private async execute(commit: string, tree: string, key: string, recipe: Recipe, label: string): Promise<Evidence> {
    this.options.onEvent?.({ type: 'run-started', label });
    let result = await this.attempt(commit, recipe);
    // One repeat separates a real failure from a test that passes only sometimes.
    if (result.outcome === 'failed') {
      const second = await this.attempt(commit, recipe);
      if (second.outcome === 'passed') result = { ...second, outcome: 'unstable', outputTail: result.outputTail };
    }
    const evidence: Evidence = {
      ...result, key, tree, check: recipe.check, ranAt: new Date().toISOString(), reused: false,
    };
    if (evidence.leftProcesses) {
      this.warnings.push(`The check for ${label} ended but left something running in the background`);
    }
    this.store.put(evidence);
    const { outcome, durationMs } = evidence;
    this.options.onEvent?.({ type: 'run-finished', label, outcome, durationMs, reused: false });
    return evidence;
  }

  private async attempt(commit: string, recipe: Recipe): Promise<Attempt> {
    this.options.signal?.throwIfAborted();
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const signal = this.options.signal;
    const folder = await this.bench.checkout(commit, recipe.links);
    this.runs++;
    try {
      if (recipe.setup) {
        const setup = await runCommand(recipe.setup, { cwd: folder.path, timeoutMs, signal });
        signal?.throwIfAborted();
        if (setup.exitCode !== 0 || setup.timedOut) {
          return {
            outcome: 'setup-failed',
            exitCode: setup.exitCode,
            durationMs: setup.durationMs,
            tests: null,
            outputTail: tail(setup.output),
            leftProcesses: setup.leftProcesses,
          };
        }
      }
      const run = await runCommand(recipe.check, { cwd: folder.path, timeoutMs, signal });
      signal?.throwIfAborted();
      const outcome: Outcome = run.timedOut ? 'timed-out' : run.exitCode === 0 ? 'passed' : 'failed';
      return {
        outcome,
        exitCode: run.exitCode,
        durationMs: run.durationMs,
        tests: countTests(run.output),
        outputTail: tail(run.output),
        leftProcesses: run.leftProcesses,
      };
    } finally {
      await folder.dispose();
    }
  }
}

/** Finds branches built on other branches, so each one is judged on its own changes. */
async function findParents(bench: Workbench, base: string, candidates: Candidate[]): Promise<Map<Candidate, Candidate>> {
  const histories = await mapLimit(candidates, GIT_JOBS, async (candidate) => ({
    candidate,
    commits: new Set((await bench.run(['rev-list', candidate.commit, `^${base}`])).split('\n').filter(Boolean)),
  }));
  const parents = new Map<Candidate, Candidate>();
  for (const { candidate, commits } of histories) {
    const nearest = histories
      .filter((other) => other.candidate !== candidate && commits.has(other.candidate.commit))
      .sort((a, b) => b.commits.size - a.commits.size)[0];
    if (nearest) parents.set(candidate, nearest.candidate);
  }
  return parents;
}

/** A branch contains everything its parent has, including anything that still needs a decision. */
function inheritDecisions(work: Work[]): void {
  const byCandidate = new Map(work.map((item) => [item.candidate, item]));
  for (const item of work) {
    for (let next = item.parent; next; next = byCandidate.get(next)?.parent ?? null) {
      const parent = byCandidate.get(next);
      if (!parent || alerts(parent) === 0) continue;
      const name = parent.candidate.name;
      item.reasons.push({ code: 'parent-needs-decision', message: `Built on ${name}, which needs a decision first`, branches: [name] });
      break;
    }
  }
}

/** Drops a conflict that a branch only has because the branch below it has the same one. */
function withoutInherited(conflicts: PairIssue[], work: Work[]): PairIssue[] {
  const parents = new Map(work.map((item) => [item.candidate.name, item.parent?.name]));
  const pairs = new Set(conflicts.flatMap(({ branches: [a, b] }) => [`${a}\n${b}`, `${b}\n${a}`]));
  return conflicts.filter(
    ({ branches: [a, b] }) => !pairs.has(`${parents.get(a as string)}\n${b}`) && !pairs.has(`${a}\n${parents.get(b as string)}`),
  );
}

async function compare(
  bench: Workbench,
  base: string,
  candidate: Candidate,
  parent: Candidate | null,
  links: string[],
): Promise<Work> {
  const item: Work = {
    candidate, parent, files: [], changedLines: 0, findings: [], reasons: [], merged: null, evidence: null, inBase: false,
  };
  const ancestor = await bench.mergeBase(base, candidate.commit);
  if (!ancestor) {
    item.reasons.push({ code: 'base-conflict', message: 'Shares no history with the base branch' });
    return item;
  }
  const from = parent?.commit ?? ancestor;
  item.files = await changedFiles(bench, from, candidate.commit);
  item.changedLines = item.files.reduce((sum, file) => sum + file.lines, 0);

  const changes = await mapLimit(item.files, GIT_JOBS, async (file): Promise<FileChange> => {
    const read = needsContent(file.path) || needsContent(file.previousPath);
    const [before, after] = read
      ? await Promise.all([bench.read(from, file.previousPath), bench.read(candidate.commit, file.path)])
      : [null, null];
    return { path: file.path, previousPath: file.previousPath, before, after };
  });
  item.findings = findTampering(changes);
  const dependencies = item.files.filter((file) => isDependencyFile(file.path)).map((file) => file.path);
  if (links.length && dependencies.length) {
    item.findings.push({
      level: 'alert',
      code: 'dependencies-changed',
      message: 'Changes dependencies, but the check used your existing installed copy',
      files: dependencies,
    });
  }

  const merge = await bench.merge(base, candidate.commit);
  if (!merge.clean) {
    item.reasons.push({
      code: 'base-conflict',
      message: `Conflicts with the base branch in ${countFiles(merge.conflictFiles.length)}`,
      files: merge.conflictFiles,
    });
    return item;
  }
  item.merged = await bench.commit(merge.tree, [base, candidate.commit]);
  if (merge.tree === (await bench.treeOf(base))) {
    item.inBase = true;
    item.reasons.push({ code: 'already-in-base', message: 'The base branch already contains these changes' });
  }
  return item;
}

async function changedFiles(bench: Workbench, from: string, to: string): Promise<ChangedFile[]> {
  const diff = (format: string) => bench.run(['diff', '--no-ext-diff', '--no-textconv', '-M', format, '-z', from, to, '--']);
  const [names, numbers] = await Promise.all([diff('--name-status'), diff('--numstat')]);

  const lines = new Map<string, number>();
  const numberParts = numbers.split('\0');
  for (let index = 0; index < numberParts.length; index++) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(numberParts[index] ?? '');
    if (!match) continue;
    let path = match[3] as string;
    // A rename has an empty path here, then the old and new paths.
    if (!path) {
      path = numberParts[index + 2] ?? '';
      index += 2;
    }
    lines.set(path, (Number(match[1]) || 0) + (Number(match[2]) || 0));
  }

  const files: ChangedFile[] = [];
  const nameParts = names.split('\0').filter(Boolean);
  for (let index = 0; index < nameParts.length; ) {
    const status = nameParts[index++] as string;
    const previousPath = nameParts[index++] as string;
    const path = /^[RC]/.test(status) ? (nameParts[index++] as string) : previousPath;
    files.push({ path, previousPath, status: status.charAt(0), lines: lines.get(path) ?? 0 });
  }
  return files;
}

async function findConflicts(bench: Workbench, items: Work[]): Promise<PairIssue[]> {
  const pairs = items.flatMap((a, index) => items.slice(index + 1).map((b) => [a, b] as const));
  const issues = await mapLimit(pairs, GIT_JOBS, async ([a, b]): Promise<PairIssue | null> => {
    const merge = await bench.merge(a.merged as string, b.merged as string);
    if (merge.clean) return null;
    const branches = [a.candidate.name, b.candidate.name];
    return {
      kind: 'conflict',
      branches,
      files: merge.conflictFiles,
      message: `${branches.join(' and ')} change the same lines in ${countFiles(merge.conflictFiles.length)}`,
    };
  });
  return issues.filter((issue) => issue !== null);
}

function judgeAlone(item: Work, base: string, baseEvidence: Evidence | null, check: string | null, store: EvidenceStore): void {
  const add = (code: Reason['code'], message: string): void => {
    item.reasons.push({ code, message });
  };
  if (!check) return add('no-check', 'No check command was given, so nothing was run');
  if (baseEvidence && baseEvidence.outcome !== 'passed') {
    return add('base-unhealthy', 'The base branch does not pass its own check, so this branch cannot be judged');
  }
  const evidence = item.evidence;
  if (!evidence) {
    const last = store.lastChecked(item.candidate.name);
    if (!last) return add('not-run', 'Not checked yet');
    const cause =
      last.commit !== item.candidate.commit
        ? 'the branch has changed since then'
        : last.base !== base
          ? 'the base branch has changed since then'
          : 'the check or its environment has changed since then';
    return add('stale-evidence', `Last checked at commit ${last.commit.slice(0, 8)}, but ${cause}`);
  }
  if (evidence.outcome === 'failed') add('check-failed', `The check fails once merged (exit code ${evidence.exitCode})`);
  else if (evidence.outcome === 'timed-out') add('check-timed-out', 'The check did not finish in time');
  else if (evidence.outcome === 'setup-failed') add('setup-failed', 'The setup command failed');
  else if (evidence.outcome === 'unstable') add('unstable', 'The check failed, then passed on an identical second run');

  const before = baseEvidence?.tests?.executed;
  const now = evidence.tests?.executed;
  if (evidence.outcome === 'passed' && before !== undefined && now !== undefined && now < before) {
    item.findings.unshift({
      level: 'alert',
      code: 'fewer-tests-ran',
      message: `Only ${now} tests ran, down from ${before} on the base branch`,
      files: [],
    });
  }
}

const alerts = (item: Work) => item.findings.filter((finding) => finding.level === 'alert').length;

interface Together {
  order: string[];
  issues: PairIssue[];
  evidence: Evidence | null;
}

/** Builds the largest set of branches that work together, and names the ones that do not. */
async function combine(
  bench: Workbench,
  checker: Checker,
  items: Work[],
  conflicts: PairIssue[],
  baseUsable: boolean,
): Promise<Together> {
  const conflictCount = (item: Work) => conflicts.filter((issue) => issue.branches.includes(item.candidate.name)).length;
  const eligible = parentsFirst(items
    .filter((item) => !baseUsable || !item.evidence || item.evidence.outcome === 'passed')
    .sort(
      (a, b) =>
        alerts(a) - alerts(b) ||
        conflictCount(a) - conflictCount(b) ||
        a.changedLines - b.changedLines ||
        a.candidate.name.localeCompare(b.candidate.name),
    ));

  let tip: string | null = null;
  const landing: Work[] = [];
  for (const item of eligible) {
    const own = item.merged as string;
    if (!tip) {
      tip = own;
      landing.push(item);
      continue;
    }
    const merge = await bench.merge(tip, own);
    if (merge.clean) {
      tip = await bench.commit(merge.tree, [tip, own]);
      landing.push(item);
      continue;
    }
    const partners = landing
      .map((other) => other.candidate.name)
      .filter((name) => conflicts.some((issue) => issue.branches.includes(name) && issue.branches.includes(item.candidate.name)));
    const names = partners.length ? partners : landing.map((other) => other.candidate.name);
    // In a stack, naming the lowest conflicting branch is enough.
    const roots = names.filter((name) => {
      const parent = landing.find((other) => other.candidate.name === name)?.parent;
      return !parent || !names.includes(parent.name);
    });
    item.reasons.push({
      code: 'branch-conflict',
      message: `Conflicts with ${roots.join(', ')}. Merge one, then update the other`,
      files: merge.conflictFiles,
      branches: roots,
    });
  }

  const names = (list: Work[]) => list.map((item) => item.candidate.name);
  if (!tip || !baseUsable) return { order: names(landing), issues: [], evidence: null };

  const label = (list: Work[]) => names(list).join(' + ');
  const all = await checker.evaluate(tip, label(landing));
  if (!all) {
    if (landing.length > 1) {
      for (const item of landing) {
        if (item.evidence) item.reasons.push({ code: 'not-run', message: 'Not checked together with the other branches yet' });
      }
    }
    return { order: names(landing), issues: [], evidence: null };
  }
  if (all.outcome === 'passed') return { order: names(landing), issues: [], evidence: all };

  // Something breaks in combination. Add one branch at a time to find where.
  const issues: PairIssue[] = [];
  const kept: Work[] = [];
  let evidence: Evidence | null = null;
  tip = null;
  for (const item of landing) {
    const own = item.merged as string;
    if (!tip) {
      tip = own;
      kept.push(item);
      evidence = item.evidence;
      continue;
    }
    // Removing a branch cannot add a text conflict in practice, but never assume it.
    const merge = await bench.merge(tip, own);
    const next: string | null = merge.clean ? await bench.commit(merge.tree, [tip, own]) : null;
    const result = next ? await checker.evaluate(next, label([...kept, item])) : null;
    if (next && result?.outcome === 'passed') {
      tip = next;
      kept.push(item);
      evidence = result;
      continue;
    }
    const partner = await findPartner(bench, checker, item, kept);
    const branches = partner ? [partner.candidate.name] : names(kept);
    const message = partner
      ? `Passes alone, but fails when merged with ${branches[0]}`
      : `Passes alone, but fails when merged with this group: ${branches.join(', ')}`;
    item.reasons.push({ code: 'breaks-together', message, branches });
    issues.push({ kind: 'breaks-together', branches: [...branches, item.candidate.name], files: [], message: `${item.candidate.name}: ${message}` });
  }
  return { order: names(kept), issues, evidence };
}

/** Keeps the order, but moves a branch before anything built on it. */
function parentsFirst(items: Work[]): Work[] {
  const ordered = new Set<Work>();
  const add = (item: Work): void => {
    const parent = items.find((other) => other.candidate === item.parent);
    if (parent && !ordered.has(parent)) add(parent);
    ordered.add(item);
  };
  items.forEach(add);
  return [...ordered];
}

async function findPartner(bench: Workbench, checker: Checker, item: Work, kept: Work[]): Promise<Work | null> {
  for (const other of kept.toReversed()) {
    const merge = await bench.merge(other.merged as string, item.merged as string);
    if (!merge.clean) continue;
    const pair = await bench.commit(merge.tree, [other.merged as string, item.merged as string]);
    const result = await checker.evaluate(pair, `${other.candidate.name} + ${item.candidate.name}`);
    if (result && result.outcome !== 'passed') return other;
  }
  return null;
}

const BLOCKING = new Set<Reason['code']>(['base-conflict', 'branch-conflict', 'breaks-together', 'check-failed']);
const DECISION = new Set<Reason['code']>(['unstable', 'check-timed-out', 'setup-failed', 'parent-needs-decision']);

function decide(item: Work): Verdict {
  if (item.reasons.some((reason) => BLOCKING.has(reason.code))) return 'blocked';
  if (item.reasons.some((reason) => DECISION.has(reason.code)) || alerts(item) > 0) return 'needs-decision';
  return item.evidence?.outcome === 'passed' && item.reasons.length === 0 ? 'checked' : 'unverified';
}

function toBranchReport(item: Work, sharedWith: (path: string) => number): BranchReport {
  const verdict = decide(item);
  const firstAlert = item.findings.find((finding) => finding.level === 'alert')?.message;
  const summary =
    verdict === 'checked'
      ? 'Your check passes with this branch merged. Ready for your review'
      : verdict === 'needs-decision'
        ? (item.reasons.find((reason) => DECISION.has(reason.code))?.message ?? firstAlert ?? '')
        : (item.reasons.find((reason) => BLOCKING.has(reason.code)) ?? item.reasons[0])?.message ?? '';
  const alertFiles = new Set(item.findings.filter((finding) => finding.level === 'alert').flatMap((finding) => finding.files));
  const { candidate } = item;
  return {
    name: candidate.name,
    ref: candidate.ref,
    commit: candidate.commit,
    agent: candidate.agent,
    stackedOn: item.parent?.name ?? null,
    worktree: candidate.worktree,
    uncommittedFiles: candidate.uncommittedFiles,
    changedFiles: item.files.length,
    changedLines: item.changedLines,
    verdict,
    summary,
    reasons: item.reasons,
    findings: item.findings,
    attention: rankAttention(item.files, alertFiles, sharedWith),
    evidence: item.evidence,
  };
}

function countSharedFiles(work: Work[]): (path: string) => number {
  const counts = new Map<string, number>();
  for (const item of work) for (const file of item.files) counts.set(file.path, (counts.get(file.path) ?? 0) + 1);
  return (path) => (counts.get(path) ?? 1) - 1;
}

function planSummary(together: Together, baseEvidence: Evidence | null, check: string | null): string {
  if (!check) return 'Order is based on conflicts and size only. Nothing was run';
  if (baseEvidence && baseEvidence.outcome !== 'passed') return 'Fix the base branch first: it does not pass its own check';
  if (!together.evidence) return 'These branches have not been checked together yet';
  return together.order.length > 1
    ? `Your check passes with these ${together.order.length} branches merged together`
    : 'Your check passes with this branch merged';
}

function listNotChecked(branches: BranchReport[], check: string | null): string[] {
  const list = check
    ? [
        "Anything your project's own check does not cover",
        'Whether each change does what you asked for',
        'Security and performance, unless your check covers them',
      ]
    : ['Whether any branch works: no check command was given'];
  for (const branch of branches) {
    if (branch.uncommittedFiles) {
      list.push(`${countFiles(branch.uncommittedFiles)} not committed yet in ${branch.name}`);
    }
  }
  return list;
}

function countFiles(amount: number): string {
  return `${amount} file${amount === 1 ? '' : 's'}`;
}
