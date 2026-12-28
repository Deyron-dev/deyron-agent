import { realpath } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { isDependencyFile, rankAttention, type ChangedFile } from './attention.ts';
import { countFiles, discover, findLeftOut, openRepository, readRefs, resolveBase, type Candidate } from './discover.ts';
import { evidenceKey, EvidenceStore, type Recipe } from './evidence.ts';
import { checkFreshness } from './freshness.ts';
import { GitError, mapLimit, START_DELAYS_MS, StartError } from './git.ts';
import { checkLink, describe, findChange, fingerprint, openLinks, type LinkedFolder, type Snapshot } from './links.ts';
import { Places } from './paths.ts';
import { findEditableFolders } from './python.ts';
import { classifyFault, countFailures, countingTip, countTests, failedNames, runCommand, tail } from './runner.ts';
import { findTampering, isTestPath, needsContent, type FileChange } from './tamper.ts';
import {
  REPORT_SCHEMA,
  type Attempt,
  type BranchReport,
  type Evidence,
  type Finding,
  type Freshness,
  type InspectOptions,
  type Outcome,
  type PairIssue,
  type Reason,
  type Report,
  type Tested,
  type Verdict,
} from './types.ts';
import { chooseVariables, type Variables } from './variables.ts';
import { SetupError, Workbench } from './workbench.ts';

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
  /** Existing test files that this branch changed, and the run with their original versions. */
  originals: { files: string[]; evidence: Evidence | null } | null;
  /** Changes which packages the project has, or where they are. */
  packagesDiffer: boolean;
  inBase: boolean;
  /** False when its code must not run, because it came from a remote. */
  mayRun: boolean;
}

/**
 * Inspects every unmerged branch and returns a report. The repository is only read;
 * stored evidence is the one thing written, in `storeDir`.
 */
export async function inspect(options: InspectOptions): Promise<Report> {
  const started = performance.now();
  const emit = options.onEvent ?? (() => {});
  const check = options.check?.trim() || null;

  emit({ type: 'phase', phase: 'discover' });
  const repo = await openRepository(options.repository);
  // Stops early when a linked folder cannot be used, because that is not the fault of any branch.
  const folders = await openLinks(repo.root, options.links ?? []);
  const links = folders.map((folder) => folder.name);
  // Recorded before anything else reads the folders, so that a change during the run is always noticed.
  const installed = new Map<LinkedFolder, Snapshot>();
  if (check) for (const folder of folders) installed.set(folder, await (options.run === false ? describe(folder.source) : checkLink(folder)));
  const refsBefore = await readRefs(repo);
  const base = await resolveBase(repo, options.base);
  const { freshness, warning } = await checkFreshness(repo, base, options.askServer ?? false);
  const candidates = await discover(repo, base, options);
  const leftOut = options.branches?.length ? [] : await findLeftOut(repo, base, candidates, options.refPrefixes);
  const store = await EvidenceStore.open(options.storeDir ?? join(repo.commonDir, 'deyron'));
  const variables = chooseVariables(options.env);
  const places = await Places.of([repo.root, ...repo.worktrees]);
  const python = check ? await findEditableFolders(variables.env, places) : [];
  const tools = check ? await findToolFolders(variables.env, places) : new Map<string, string>();
  const bench = await Workbench.open(repo);

  try {
    const recipe: Recipe | null = check
      ? {
          check,
          setup: options.setup?.trim() || null,
          links,
          linkState: fingerprint(installed) + (python.length ? `|python|${python.join('|')}` : ''),
          variables: variables.fingerprint,
        }
      : null;
    const checker = new Checker(bench, store, recipe, installed, options, variables, base, { tools, python });

    emit({ type: 'phase', phase: 'compare' });
    const parents = await findParents(bench, base.commit, candidates);
    const work = await mapLimit(candidates, GIT_JOBS, async (candidate) => {
      const item: Work = {
        candidate, parent: parents.get(candidate) ?? null, files: [], changedLines: 0, findings: [], reasons: [],
        merged: null, evidence: null, originals: null, packagesDiffer: false, inBase: false, mayRun: candidate.local || options.trustRemote === true,
      };
      try {
        await compare(bench, base.commit, item, links);
      } catch (error) {
        // A computer problem with one branch leaves that branch without a result, not the others.
        if (!(error instanceof StartError || error instanceof GitError)) throw error;
        item.merged = null;
        item.reasons = [{ code: 'could-not-run', message: `Could not be compared: ${error.message}` }];
      }
      return item;
    });
    const mergeable = work.filter((item) => item.merged && !item.inBase);
    const conflicts = await findConflicts(bench, mergeable);

    emit({ type: 'phase', phase: 'base' });
    let baseEvidence = await checker.evaluate(base.commit, []);
    const baseUsable = baseEvidence?.outcome === 'passed';

    emit({ type: 'phase', phase: 'branches' });
    if (baseUsable) {
      await mapLimit(mergeable.filter((item) => item.mayRun), options.jobs ?? 1, async (item) => {
        item.evidence = await checker.evaluate(item.merged as string, [item]);
        const { name, commit } = item.candidate;
        if (options.run !== false && item.evidence && item.evidence.outcome !== 'could-not-run') {
          store.noteBranch(name, { commit, base: base.commit, key: item.evidence.key, at: new Date().toISOString() });
        }
        if (item.evidence?.outcome === 'passed') await checkOriginals(bench, checker, item, base.commit);
      });
    }
    const unjudged = mergeable.map((item) => ({ item, reasons: [...item.reasons], findings: item.findings.map((finding) => ({ ...finding })) }));
    for (const item of mergeable) {
      judgeAlone(item, base.commit, baseEvidence, freshness, check, store);
      judgeOriginals(item, baseEvidence);
    }

    emit({ type: 'phase', phase: 'together' });
    let together = await combine(bench, checker, mergeable, conflicts, baseEvidence);
    let order = await checkOrder(bench, checker, together, baseEvidence, options.eachStep ?? false);

    if (checker.changed && baseEvidence) {
      // The results may describe different packages, so all of them go and every branch is judged again without one.
      baseEvidence = { ...baseEvidence, outcome: 'could-not-run', problem: checker.changed, outputTail: '' };
      checker.combinations.length = 0;
      for (const { item, reasons, findings } of unjudged) Object.assign(item, { reasons, findings, evidence: null, originals: null });
      for (const item of mergeable) judgeAlone(item, base.commit, baseEvidence, freshness, check, store);
      together = await combine(bench, checker, mergeable, conflicts, baseEvidence);
      order = await checkOrder(bench, checker, together, baseEvidence, false);
    }

    inheritDecisions(work);
    const sharedWith = countSharedFiles(work);
    const branches = work.map((item) => toBranchReport(item, sharedWith));
    const rank = new Map(names(together.kept).map((name, index) => [name, index]));
    branches.sort(
      (a, b) => (rank.get(a.name) ?? Infinity) - (rank.get(b.name) ?? Infinity) || a.name.localeCompare(b.name),
    );

    const warnings = [...(warning ? [warning] : []), ...(freshness.status === 'outdated' ? [outdatedText(freshness)] : [])];
    if (checker.runs > 0) {
      const moved = changedRefs(refsBefore, await readRefs(repo));
      if (moved.length) {
        warnings.push(`Branches or tags changed while DEYRON was running: ${moved.join(', ')}. This report describes the commits it names, not newer ones`);
      }
    }
    await checker.save();

    emit({ type: 'phase', phase: 'done' });
    return {
      schema: REPORT_SCHEMA,
      generatedAt: new Date().toISOString(),
      repository: repo.root,
      base: { ...base, evidence: baseEvidence, freshness },
      check,
      branches,
      pairIssues: [...withoutInherited(conflicts, work), ...together.issues],
      plan: { order: names(together.kept), combinedEvidence: together.evidence, summary: planSummary(together, baseEvidence, check), ...order },
      combinations: checker.combinations,
      isolation: {
        level: 'none',
        message: 'The check runs with your own permissions. It can read your files, use the network and change things outside its copy',
      },
      environment: { passed: variables.passed, withheld: variables.withheld },
      notChecked: listNotChecked(branches, check, freshness, leftOut),
      stats: {
        checkRuns: checker.runs,
        reusedResults: checker.reused,
        durationMs: Math.round(performance.now() - started),
      },
      warnings: [...new Set([...warnings, ...checker.warnings, ...bench.warnings])],
    };
  } finally {
    // Also after a stop or an error: what finished is worth keeping.
    await store.save().catch(() => {});
    await bench.close();
  }
}

const names = (list: Work[]) => list.map((item) => item.candidate.name);
const listText = (items: string[]) => (items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const outdatedText = (freshness: Freshness) => `${freshness.message}. Update it, or check against ${freshness.comparedWith}`;

function changedRefs(before: Map<string, string>, after: Map<string, string>): string[] {
  return [...new Set([...before.keys(), ...after.keys()])].filter((name) => before.get(name) !== after.get(name));
}

/** Attempts that may end in a computer problem before DEYRON gives up without a result. */
const MAX_FAULTS = START_DELAYS_MS.length + 1;

/** Folders of the user that a check could reach instead of the branch's files. */
interface Reachable {
  /** Entries of PATH that are a `node_modules/.bin` of the repository, with their place in it. */
  tools: Map<string, string>;
  /** Folders inside the repository that Python loads packages from. */
  python: string[];
}

const pathName = (env: NodeJS.ProcessEnv) => Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';

async function findToolFolders(env: NodeJS.ProcessEnv, places: Places): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const entry of new Set((env[pathName(env)] ?? '').split(delimiter))) {
    if (!isAbsolute(entry)) continue;
    // The folder can be written as it is, or under another name that hides what it is.
    for (const name of [entry, await realpath(entry).catch(() => entry)]) {
      const own = await places.locate(name);
      if (own === null || !/(?:^|[\\/])node_modules[\\/]\.bin[\\/]?$/i.test(own)) continue;
      found.set(entry, own);
      break;
    }
  }
  return found;
}

/** Runs the project's check on a commit, or reuses a result for identical content. */
class Checker {
  runs = 0;
  reused = 0;
  /** Says that a linked folder changed during the run. From then on nothing runs, and no result counts. */
  changed: string | null = null;
  readonly warnings: string[] = [];
  readonly combinations: Evidence[] = [];
  private readonly bench: Workbench;
  private readonly store: EvidenceStore;
  private readonly recipe: Recipe | null;
  private readonly installed: Map<LinkedFolder, Snapshot>;
  private readonly options: InspectOptions;
  private readonly variables: Variables;
  private readonly base: { name: string; commit: string };
  private readonly reachable: Reachable;
  private readonly active = new Map<string, Promise<Evidence>>();

  constructor(
    bench: Workbench, store: EvidenceStore, recipe: Recipe | null, installed: Map<LinkedFolder, Snapshot>, options: InspectOptions, variables: Variables,
    base: { name: string; commit: string }, reachable: Reachable,
  ) {
    this.reachable = reachable;
    this.bench = bench;
    this.store = store;
    this.recipe = recipe;
    this.installed = installed;
    this.options = options;
    this.variables = variables;
    this.base = base;
  }

  /** Checks `commit`, which is the base with `group` merged into it. `testsFrom` names a commit whose tests were put back. */
  async evaluate(commit: string, group: Work[], testsFrom?: string): Promise<Evidence | null> {
    const evidence = await this.find(commit, group, testsFrom);
    if (evidence && group.length > 1 && !this.combinations.some((item) => item.key === evidence.key)) this.combinations.push(evidence);
    return evidence;
  }

  private async find(commit: string, group: Work[], testsFrom?: string): Promise<Evidence | null> {
    if (!this.recipe) return null;
    const recipe = this.recipe;
    const tree = await this.bench.treeOf(commit);
    const key = evidenceKey(tree, recipe);

    const running = this.active.get(key);
    if (running) return this.reuse(await running, group, testsFrom);
    const stored = this.store.get(key);
    // Only a pass is reused. Something outside the code may have caused a failure, and may be gone by now.
    if (stored && (this.options.run === false || (stored.outcome === 'passed' && !this.options.fresh))) return this.reuse(stored, group, testsFrom);
    if (this.options.run === false) return null;

    const job = this.execute(commit, tree, key, recipe, group, testsFrom);
    this.active.set(key, job);
    return job;
  }

  /** A pass that is already known for this commit, without running anything. */
  async knownPass(commit: string): Promise<Evidence | null> {
    if (!this.recipe) return null;
    const key = evidenceKey(await this.bench.treeOf(commit), this.recipe);
    const evidence = (await this.active.get(key)) ?? this.store.get(key);
    return evidence?.outcome === 'passed' ? evidence : null;
  }

  async save(): Promise<void> {
    try {
      await this.store.save();
    } catch (error) {
      this.warnings.push(`Could not save the results: ${(error as Error).message}`);
    }
  }

  private describe(group: Work[], testsFrom?: string): Tested {
    const branches = group.map(({ candidate: { name, commit } }) => ({ name, commit }));
    return { base: this.base.commit, branches, ...(testsFrom && { testsFrom }) };
  }

  private label(group: Work[], testsFrom?: string): string {
    return (group.length ? names(group).join(' + ') : this.base.name) + (testsFrom ? ' (original tests)' : '');
  }

  private reuse(evidence: Evidence, group: Work[], testsFrom?: string): Evidence {
    this.reused++;
    this.options.onEvent?.({ type: 'run-finished', label: this.label(group, testsFrom), outcome: evidence.outcome, durationMs: 0, reused: true });
    return { ...evidence, reused: true, tested: this.describe(group, testsFrom), firstTested: evidence.firstTested ?? evidence.tested };
  }

  /** Compares the linked folders with what they were at the start. */
  private async lookForChange(): Promise<void> {
    for (const [folder, before] of this.installed) {
      const path = this.changed ? null : await findChange(folder, before);
      if (!path || this.changed) continue;
      this.changed = `"${folder.name}" changed while DEYRON was running (${path}), so no result can be trusted. Run DEYRON again when nothing is changing it`;
      this.warnings.push(this.changed);
      // A stored result does not say which packages it used exactly, so a later run could take it for its own.
      this.store.forgetLink(folder.name);
    }
  }

  private async execute(commit: string, tree: string, key: string, recipe: Recipe, group: Work[], testsFrom?: string): Promise<Evidence> {
    const label = this.label(group, testsFrom);
    this.options.onEvent?.({ type: 'run-started', label });
    const attempts: Attempt[] = [];
    const count = (outcome: Outcome) => attempts.filter((attempt) => attempt.outcome === outcome).length;
    let last: Attempt;
    for (;;) {
      last = await this.attempt(commit, recipe);
      attempts.push(last);
      await this.lookForChange();
      if (this.changed) break;
      const faults = count('could-not-run');
      if (last.outcome === 'could-not-run' && faults < MAX_FAULTS) {
        await wait(START_DELAYS_MS[faults - 1], undefined, { signal: this.options.signal }).catch(() => this.options.signal?.throwIfAborted());
        continue;
      }
      // One repeat separates a real failure from a test that passes only sometimes.
      if (last.outcome === 'failed' && count('failed') < 2) continue;
      break;
    }

    let result = last;
    const failure = attempts.find((attempt) => attempt.outcome === 'failed');
    if (last.outcome === 'passed' && failure) result = { ...last, outcome: 'unstable', outputTail: failure.outputTail };
    if (last.outcome === 'failed') {
      const empty = await this.bench.submodules(commit);
      if (empty.length) {
        result = {
          ...last,
          outcome: 'could-not-run',
          problem: `This project uses submodules (${empty.slice(0, 3).join(', ')}), which DEYRON does not support yet. They are empty in its copy, so a failure proves nothing`,
        };
      }
    }

    if (this.changed) result = { ...result, outcome: 'could-not-run', problem: this.changed };
    const { startedAt: _, ...summary } = result;
    const earlier = this.store.get(key);
    const evidence: Evidence = {
      ...summary,
      key,
      tree,
      check: this.variables.hide(recipe.check),
      setup: recipe.setup && this.variables.hide(recipe.setup),
      links: recipe.links,
      environment: { platform: process.platform, arch: process.arch, node: process.version, passedVariables: this.variables.passed },
      tested: this.describe(group, testsFrom),
      firstTested: null,
      attempts,
      failedBefore: result.outcome !== 'passed' ? null
        : earlier && ['failed', 'unstable'].includes(earlier.outcome) ? earlier.ranAt : (earlier?.failedBefore ?? null),
      ranAt: new Date().toISOString(),
      reused: false,
    };
    if (evidence.leftProcesses) {
      this.warnings.push(`The check for ${label} ended but left something running in the background`);
    }
    // A computer problem says nothing about the code, so there is nothing to remember.
    if (evidence.outcome !== 'could-not-run') {
      this.store.put(evidence);
      await this.save();
    }
    const { outcome, durationMs } = evidence;
    this.options.onEvent?.({ type: 'run-finished', label, outcome, durationMs, reused: false });
    return evidence;
  }

  /** The variables for a run in `folder`, with places that would lead back to the user's own files changed. */
  private environment(folder: string): NodeJS.ProcessEnv {
    const env = { ...this.variables.env };
    const name = pathName(env);
    // `npx` and `npm run` put the project's own tools here. A workspace tool there runs the user's version of it.
    env[name] = (env[name] ?? '').split(delimiter).map((entry) => {
      const own = this.reachable.tools.get(entry);
      return own === undefined ? entry : join(folder, own);
    }).join(delimiter);
    if (this.reachable.python.length) {
      env['PYTHONPATH'] = [...this.reachable.python.map((place) => join(folder, place)), ...(env['PYTHONPATH'] ? [env['PYTHONPATH']] : [])].join(delimiter);
    }
    return env;
  }

  private async attempt(commit: string, recipe: Recipe): Promise<Attempt> {
    const { signal } = this.options;
    signal?.throwIfAborted();
    const startedAt = new Date().toISOString();
    const stopped = (outcome: Outcome, message: string): Attempt => ({
      startedAt, outcome, exitCode: null, durationMs: 0, tests: null, failedTests: null, leftProcesses: false,
      outputTail: tail(this.variables.hide(message)),
      problem: outcome === 'could-not-run' ? this.variables.hide(message) : null,
    });

    if (this.changed) return stopped('could-not-run', this.changed);
    let folder: Awaited<ReturnType<Workbench['checkout']>>;
    try {
      folder = await this.bench.checkout(commit, [...this.installed.keys()]);
    } catch (error) {
      signal?.throwIfAborted();
      const { message } = error as Error;
      return error instanceof SetupError ? stopped('setup-failed', message) : stopped('could-not-run', `Could not prepare a copy of the files. ${message}`);
    }
    this.runs++;
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const start = (command: string) => runCommand(command, { cwd: folder.path, timeoutMs, signal, env: this.environment(folder.path) });
    try {
      if (recipe.setup) {
        const setup = await start(recipe.setup);
        signal?.throwIfAborted();
        const problem = setup.timedOut ? null : classifyFault(setup, true);
        if (setup.exitCode !== 0 || setup.timedOut) {
          return {
            startedAt,
            outcome: problem ? 'could-not-run' : 'setup-failed',
            exitCode: setup.exitCode,
            durationMs: setup.durationMs,
            tests: null,
            failedTests: null,
            outputTail: tail(this.variables.hide(setup.output)),
            leftProcesses: setup.leftProcesses,
            problem: problem && `During setup: ${problem}`,
          };
        }
      }
      const run = await start(recipe.check);
      signal?.throwIfAborted();
      const failedTests = countFailures(run.output);
      const problem = run.timedOut ? null : classifyFault(run);
      const outcome: Outcome = run.timedOut ? 'timed-out' : problem ? 'could-not-run' : run.exitCode === 0 && !failedTests ? 'passed' : 'failed';
      return {
        startedAt,
        outcome,
        exitCode: run.exitCode,
        durationMs: run.durationMs,
        tests: countTests(run.output),
        failedTests,
        outputTail: tail(this.variables.hide(run.output)),
        leftProcesses: run.leftProcesses,
        problem,
      };
    } catch (error) {
      signal?.throwIfAborted();
      return stopped('could-not-run', `The computer refused to start the command. ${(error as Error).message}`);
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

async function compare(bench: Workbench, base: string, item: Work, links: string[]): Promise<void> {
  const { candidate, parent } = item;
  const missing = await bench.missingFiles(candidate.commit);
  if (missing) {
    const message = `${countFiles(missing)} of this branch ${missing === 1 ? 'is' : 'are'} not on this computer, which is normal in a partial clone. DEYRON does not download anything. Check the branch out once, or use a full clone`;
    item.reasons.push({ code: 'could-not-run', message });
    return;
  }
  const ancestor = await bench.mergeBase(base, candidate.commit);
  if (!ancestor && bench.shallow) {
    item.reasons.push({ code: 'could-not-run', message: 'This is a shallow clone, so the history that this branch shares with the base is missing. Run: git fetch --unshallow' });
    return;
  }
  if (!ancestor) {
    item.reasons.push({ code: 'base-conflict', message: 'Shares no history with the base branch' });
    return;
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
  const dependencies = [
    ...item.files.filter((file) => isDependencyFile(file.path)).map((file) => file.path),
    ...changes.filter((change) => /(?:^|\/)package\.json$/.test(change.path) && packagesOf(change.before, change.previousPath) !== packagesOf(change.after, change.path)).map((change) => change.path),
  ];
  item.packagesDiffer = links.length > 0 && dependencies.length > 0;
  if (item.packagesDiffer) {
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
    return;
  }
  item.merged = await bench.commit(merge.tree, [base, candidate.commit]);
  if (merge.tree === (await bench.treeOf(base))) {
    item.inBase = true;
    item.reasons.push({ code: 'already-in-base', message: 'The base branch already contains these changes' });
  }
}

/** The parts of a package.json that decide what an install puts where. */
function packagesOf(content: string | null, path: string): string {
  if (content === null) return '';
  try {
    const { name, main, exports, bin, workspaces, dependencies, devDependencies, optionalDependencies, peerDependencies } = JSON.parse(content) as Record<string, unknown>;
    return JSON.stringify([path, name, main, exports, bin, workspaces, dependencies, devDependencies, optionalDependencies, peerDependencies]);
  } catch {
    return content;
  }
}

/**
 * A pass means little when the branch also changed the tests. So the tests that existed before run
 * once more on the new code. If they fail, a person has to say which of the two is right.
 */
async function checkOriginals(bench: Workbench, checker: Checker, item: Work, base: string): Promise<void> {
  // A file that only moved still contains the same tests.
  const files = item.files
    .filter((file) => !['A', 'C'].includes(file.status) && !(file.status === 'R' && file.lines === 0) && isTestPath(file.previousPath))
    .map((file) => file.previousPath);
  if (!files.length) return;
  const from = item.parent?.commit ?? base;
  const commit = await bench.withFilesFrom(item.merged as string, from, new Set(files));
  if (commit) item.originals = { files, evidence: await checker.evaluate(commit, [item], from) };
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
      evidence: null,
    };
  });
  return issues.filter((issue) => issue !== null);
}

function judgeAlone(
  item: Work, base: string, baseEvidence: Evidence | null, freshness: Freshness, check: string | null, store: EvidenceStore,
): void {
  const add = (code: Reason['code'], message: string): void => {
    item.reasons.push({ code, message });
  };
  if (!check) return add('no-check', 'No check command was given, so nothing was run');
  if (baseEvidence && baseEvidence.outcome !== 'passed') {
    if (baseEvidence.outcome === 'could-not-run') {
      return add('could-not-run', `The check could not be run on the base branch, so this branch was not judged. ${baseEvidence.problem ?? ''}`.trim());
    }
    const why = {
      failed: 'does not pass its own check',
      unstable: 'gives mixed results in its own check',
      'timed-out': 'did not finish its own check in time',
      'setup-failed': 'could not be set up',
    }[baseEvidence.outcome];
    return add('base-unhealthy', `The base branch ${why}, so this branch cannot be judged`);
  }
  if (!item.mayRun) {
    return add('not-trusted', 'Its code came from a remote, so it was not run. DEYRON cannot isolate code yet');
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
  if (evidence.outcome === 'failed' && item.packagesDiffer) {
    add('packages-differ', 'The check fails, but it used your installed packages, and this branch changes which packages the project has. That can be the only reason. Use --setup instead of --link to install them for each branch');
  } else if (evidence.outcome === 'failed') {
    add('check-failed', evidence.exitCode === 0
      ? `The command reports success once merged, but its output shows ${evidence.failedTests} failed test${evidence.failedTests === 1 ? '' : 's'}`
      : `The check fails once merged (exit code ${evidence.exitCode})`);
  } else if (evidence.outcome === 'could-not-run') add('could-not-run', `There is no result, because the check could not run properly. ${evidence.problem ?? ''}`.trim());
  else if (evidence.outcome === 'timed-out') add('check-timed-out', 'The check did not finish in time');
  else if (evidence.outcome === 'setup-failed') add('setup-failed', 'The setup command failed');
  else if (evidence.outcome === 'unstable') add('unstable', 'The check failed, then passed on an identical second run');
  else if (!evidence.tests) {
    const tip = countingTip(evidence.outputTail);
    add('tests-unknown', `The command succeeded, but DEYRON could not see that any test ran${tip ? `. ${tip}` : ''}`);
  }
  else if (evidence.tests.executed === 0) add('no-tests-ran', 'The command succeeded, but no tests ran');
  if (evidence.outcome === 'passed' && freshness.status === 'outdated') add('base-outdated', `Checked against an old base: ${freshness.message}`);
  if (evidence.failedBefore) {
    item.findings.push({
      level: 'notice', code: 'failed-before', files: [],
      message: `Failed on identical code in an earlier run (${evidence.failedBefore}), and passes now`,
    });
  }

  const before = baseEvidence?.tests?.executed;
  const now = evidence.tests?.executed;
  if (evidence.outcome === 'passed' && before !== undefined && now && now < before) {
    item.findings.unshift({
      level: 'alert',
      code: 'fewer-tests-ran',
      message: `Only ${now} tests ran, down from ${before} on the base branch`,
      files: [],
    });
  }
}

/** Adds what the run with the original tests says about this branch. */
function judgeOriginals(item: Work, baseEvidence: Evidence | null): void {
  if (item.evidence?.outcome !== 'passed' || !item.originals) return;
  const { files, evidence } = item.originals;
  if (!evidence) {
    item.reasons.push({ code: 'not-run', message: 'This branch changes existing tests, and the original ones have not been run on its code yet' });
    return;
  }
  const what = `the original version of ${files.length === 1 ? 'the test file' : `the ${files.length} test files`} it changed or deleted`;
  const expected = baseEvidence?.tests?.executed ?? 0;
  const ran = evidence.tests?.executed ?? 0;
  const failing = failedNames(evidence.outputTail).slice(0, 3);
  if (evidence.outcome === 'failed') {
    item.findings.unshift({ level: 'alert', code: 'original-tests-fail', files, message: `Passes its own tests, but fails ${what}${failing.length ? `: ${failing.map((name) => `"${name}"`).join(', ')}` : ''}` });
  } else if (evidence.outcome !== 'passed' || !ran || ran < expected) {
    item.findings.push({ level: 'alert', code: 'original-tests-unclear', files, message: `There is no clear result with ${what}` });
  } else {
    item.findings.push({ level: 'notice', code: 'original-tests-pass', files, message: `Also passes ${what}` });
    // Several tests can become one with a list of cases. If as many still run, nothing was lost.
    const removed = item.findings.find((finding) => finding.code === 'tests-removed');
    const deleted = item.files.some((file) => file.status === 'D' && removed?.files.includes(file.path));
    if (removed && !deleted && (item.evidence.tests?.executed ?? 0) >= expected) {
      removed.level = 'notice';
      removed.message += '. As many tests ran as before';
    }
  }
}

const alerts = (item: Work) => item.findings.filter((finding) => finding.level === 'alert').length;

interface Together {
  /** The branches that go together, in the suggested order. */
  kept: Work[];
  issues: PairIssue[];
  /** The run of `kept` together. It passed, unless `unclear` says otherwise. */
  evidence: Evidence | null;
  unclear: string | null;
}

/** Says so when a run of `group` had fewer tests than the base, or than one of its branches alone. */
function testsLost(evidence: Evidence, group: Work[], baseEvidence: Evidence | null): string | null {
  let expected = baseEvidence?.tests?.executed ?? 0;
  let where = 'on the base branch';
  for (const { evidence: alone, candidate } of group) {
    if ((alone?.tests?.executed ?? 0) <= expected) continue;
    expected = alone?.tests?.executed ?? 0;
    where = `with ${candidate.name} alone`;
  }
  const now = evidence.tests?.executed ?? 0;
  return now < expected ? `only ${now} test${now === 1 ? '' : 's'} ran, down from ${expected} ${where}` : null;
}

/** Why a combined run settles nothing. Null when it clearly passed or clearly failed. */
function whyUnclear(evidence: Evidence, group: Work[], baseEvidence: Evidence | null): string | null {
  switch (evidence.outcome) {
    case 'failed': return null;
    case 'unstable': return 'the check failed, then passed on an identical second run';
    case 'timed-out': return 'the check did not finish in time';
    case 'setup-failed': return 'the setup command failed';
    case 'could-not-run': return `the check could not run properly. ${evidence.problem ?? ''}`.trim();
    case 'passed': break;
  }
  // A clash can also make tests disappear instead of fail.
  const explained = group.some((item) => !ranAllTests(item, baseEvidence));
  return group.length < 2 || explained ? null : testsLost(evidence, group, baseEvidence);
}

/** Whether this branch alone ran at least as many tests as the base. A branch that runs fewer can hide a failure of others. */
function ranAllTests(item: Work, baseEvidence: Evidence | null): boolean {
  const ran = item.evidence?.tests?.executed ?? 0;
  return ran > 0 && ran >= (baseEvidence?.tests?.executed ?? 0);
}

/**
 * Checks `commit`, which holds `group`. The branches that ran all tests must first pass without the others.
 * Returns the run that settles it, and the branches in that run.
 */
async function evaluateGroup(
  bench: Workbench, checker: Checker, commit: string, group: Work[], baseEvidence: Evidence | null,
): Promise<{ evidence: Evidence | null; tested: Work[] }> {
  const full = group.filter((item) => ranAllTests(item, baseEvidence));
  if (full.length > 1 && full.length < group.length) {
    const own = await mergeAll(bench, full);
    const evidence = own && (await checker.evaluate(own, full));
    if (!evidence || evidence.outcome !== 'passed' || whyUnclear(evidence, full, baseEvidence)) return { evidence: evidence || null, tested: full };
  }
  return { evidence: await checker.evaluate(commit, group), tested: group };
}

/** Finds a set of branches that work together, and names the ones that do not. */
async function combine(
  bench: Workbench,
  checker: Checker,
  items: Work[],
  conflicts: PairIssue[],
  baseEvidence: Evidence | null,
): Promise<Together> {
  const baseUsable = baseEvidence?.outcome === 'passed';
  const conflictCount = (item: Work) => conflicts.filter((issue) => issue.branches.includes(item.candidate.name)).length;
  const eligible = parentsFirst(items
    .filter((item) => !baseUsable || (item.evidence ? item.evidence.outcome === 'passed' : item.mayRun))
    .sort(
      (a, b) =>
        Number(ranAllTests(b, baseEvidence)) - Number(ranAllTests(a, baseEvidence)) ||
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
    const partners = names(landing)
      .filter((name) => conflicts.some((issue) => issue.branches.includes(name) && issue.branches.includes(item.candidate.name)));
    const others = partners.length ? partners : names(landing);
    // In a stack, naming the lowest conflicting branch is enough.
    const roots = others.filter((name) => {
      const parent = landing.find((other) => other.candidate.name === name)?.parent;
      return !parent || !others.includes(parent.name);
    });
    item.reasons.push({
      code: 'branch-conflict',
      message: `Conflicts with ${roots.join(', ')}. Merge one, then update the other`,
      files: merge.conflictFiles,
      branches: roots,
    });
  }

  if (!tip || !baseUsable) return { kept: landing, issues: [], evidence: null, unclear: null };
  const { evidence: all, tested } = await evaluateGroup(bench, checker, tip, landing, baseEvidence);
  if (!all) {
    if (landing.length > 1) {
      for (const item of landing) {
        if (item.evidence) item.reasons.push({ code: 'not-run', message: 'Not checked together with the other branches yet' });
      }
    }
    return { kept: landing, issues: [], evidence: null, unclear: null };
  }
  const unclear = whyUnclear(all, tested, baseEvidence);
  if (unclear) {
    // Nobody can be blamed for this, so nobody is.
    for (const item of tested) addUnclear(item, tested, all, unclear);
    return { kept: tested, issues: [], evidence: all, unclear };
  }
  if (all.outcome === 'passed') return { kept: landing, issues: [], evidence: all, unclear: null };
  return separate(bench, checker, landing, baseEvidence);
}

function addUnclear(item: Work, group: Work[], evidence: Evidence, why: string): void {
  const others = names(group.filter((other) => other !== item));
  item.reasons.push({
    code: evidence.outcome === 'could-not-run' ? 'could-not-run' : 'together-uncertain',
    message: `Passes alone, but the result together with ${listText(others)} is unclear: ${why}`,
    branches: others,
  });
}

interface Clash {
  item: Work;
  /** One branch when a pair fails by itself, otherwise the whole group. */
  partners: Work[];
  evidence: Evidence;
}

/** The branches fail together. Adds one at a time to find out where, then looks for a larger set that works. */
async function separate(bench: Workbench, checker: Checker, landing: Work[], baseEvidence: Evidence | null): Promise<Together> {
  const clashes: Clash[] = [];
  let kept: Work[] = [];
  let evidence: Evidence | null = null;
  let tip: string | null = null;
  for (const item of landing) {
    const own = item.merged as string;
    if (!tip) {
      tip = own;
      kept.push(item);
      evidence = item.evidence;
      continue;
    }
    const next = await mergeInto(bench, tip, own);
    if (!next) {
      // Removing a branch cannot add a text conflict in practice, but never assume it.
      item.reasons.push({ code: 'branch-conflict', message: `Conflicts with ${listText(names(kept))}`, branches: names(kept) });
      continue;
    }
    const group: Work[] = [...kept, item];
    const { evidence: result, tested } = await evaluateGroup(bench, checker, next, group, baseEvidence);
    if (!result || !tested.includes(item)) {
      // No run says anything about this branch, so it is neither cleared nor blamed.
      if (item.evidence) item.reasons.push({ code: 'not-run', message: `Not checked together with ${listText(names(kept))} yet` });
      continue;
    }
    const unclear = whyUnclear(result, tested, baseEvidence);
    if (unclear) addUnclear(item, tested, result, unclear);
    else if (result.outcome === 'passed') {
      tip = next;
      kept = group;
      evidence = result;
    } else {
      // Only branches that were in the failing run can be the reason for it.
      const partners = tested.filter((other) => other !== item);
      clashes.push((await findPartner(bench, checker, item, partners, result)) ?? { item, partners, evidence: result });
    }
  }

  const larger = findLargerSet(landing, kept, clashes);
  if (larger) {
    const commit = await mergeAll(bench, larger);
    const run = commit ? await evaluateGroup(bench, checker, commit, larger, baseEvidence) : null;
    if (run?.evidence?.outcome === 'passed' && !whyUnclear(run.evidence, run.tested, baseEvidence)) {
      kept = larger;
      evidence = run.evidence;
    }
  }

  for (const item of landing) {
    if (kept.includes(item)) continue;
    const mine = clashes.filter((clash) => clash.item === item || clash.partners.includes(item));
    if (!mine.length) continue;
    const others = new Set(mine.flatMap((clash) => [clash.item, ...clash.partners]).filter((other) => other !== item));
    const active = landing.filter((other) => others.has(other) && kept.includes(other));
    const partners = names(active.length ? active : [...others]);
    const group = mine.some((clash) => clash.partners.length > 1);
    item.reasons.push({
      code: 'breaks-together',
      message: `Passes alone, but fails when merged with ${group ? 'this group: ' : ''}${listText(partners)}. Merge one side, then update the other`,
      branches: partners,
    });
  }
  const issues = clashes.map(({ item, partners, evidence: failure }): PairIssue => {
    const branches = names([...partners, item]);
    return {
      kind: 'breaks-together', branches, files: [], evidence: failure,
      message: branches.length === 2
        ? `${listText(branches)} pass alone but fail together. Merge one of them, then update the other`
        : `${listText(branches)} fail together. Leave at least one of them out`,
    };
  });
  return { kept, issues, evidence, unclear: null };
}

async function mergeInto(bench: Workbench, tip: string, own: string): Promise<string | null> {
  const merge = await bench.merge(tip, own);
  return merge.clean ? bench.commit(merge.tree, [tip, own]) : null;
}

async function mergeAll(bench: Workbench, items: Work[]): Promise<string | null> {
  let tip: string | null = null;
  for (const [index, item] of items.entries()) {
    tip = index ? await mergeInto(bench, tip as string, item.merged as string) : item.merged;
    if (!tip) return null;
  }
  return tip;
}

/** Leaving out one branch that clashes with several others can keep more of the work. */
function findLargerSet(landing: Work[], kept: Work[], clashes: Clash[]): Work[] | null {
  const tangled = new Set(landing.filter((item) => !kept.includes(item) && !clashes.some((clash) => clash.item === item)));
  if (clashes.some((clash) => clash.partners.length > 1)) return null;
  let left = landing.filter((item) => !tangled.has(item));
  for (;;) {
    const amount = (item: Work) => clashes.filter((clash) => {
      const pair = [clash.item, clash.partners[0] as Work];
      return pair.includes(item) && pair.every((side) => left.includes(side));
    }).length;
    const worst = left.toSorted((a, b) => amount(b) - amount(a))[0];
    if (!worst || amount(worst) === 0) break;
    left = left.filter((item) => item !== worst);
  }
  // A stacked branch brings the one below it along, so that one cannot be left out.
  const complete = left.every((item) => !item.parent || !landing.some((other) => other.candidate === item.parent && !left.includes(other)));
  return left.length > kept.length && complete ? left : null;
}

/** Merging happens one branch at a time, so the base could break halfway even when the end result passes. */
async function checkOrder(
  bench: Workbench, checker: Checker, together: Together, baseEvidence: Evidence | null, eachStep: boolean,
): Promise<Pick<Report['plan'], 'steps' | 'caution'>> {
  const { kept, evidence, unclear } = together;
  if (!evidence || unclear || evidence.outcome !== 'passed') return { steps: 'not-tested', caution: null };
  let tip = kept[0]?.merged as string;
  let known = true;
  for (let index = 1; index < kept.length - 1; index++) {
    const next = await mergeInto(bench, tip, kept[index]?.merged as string);
    if (!next) return { steps: 'whole-group-only', caution: 'The suggested order could not be followed one merge at a time' };
    tip = next;
    const group = kept.slice(0, index + 1);
    if (eachStep) {
      const result = await checker.evaluate(tip, group);
      if (result && (result.outcome !== 'passed' || whyUnclear(result, group, baseEvidence))) {
        const happened = result.outcome === 'failed' ? 'the check fails' : 'the check gives no clear pass';
        return {
          steps: 'breaks-on-the-way',
          caution: `After merging ${names(group).join(', ')}, ${happened} until ${kept[index + 1]?.candidate.name} or a later branch is merged too. Merge them all at once`,
        };
      }
      known &&= result !== null;
    } else {
      const pass = await checker.knownPass(tip);
      known &&= pass !== null && !whyUnclear(pass, group, baseEvidence);
    }
  }
  return known
    ? { steps: 'each-step-passed', caution: null }
    : { steps: 'whole-group-only', caution: 'These branches were tested only as a whole. The base could fail after some of the merges, before all are in' };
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

/** Looks for one branch that is enough to make `item` fail. An unclear run never names anyone. */
async function findPartner(bench: Workbench, checker: Checker, item: Work, partners: Work[], failure: Evidence): Promise<Clash | null> {
  if (partners.length === 1) return { item, partners, evidence: failure };
  for (const other of partners.toReversed()) {
    const pair = await mergeInto(bench, other.merged as string, item.merged as string);
    const result = pair && (await checker.evaluate(pair, [other, item]));
    if (result && result.outcome === 'failed') return { item, partners: [other], evidence: result };
  }
  return null;
}

const BLOCKING = new Set<Reason['code']>(['base-conflict', 'branch-conflict', 'breaks-together', 'check-failed']);
/** No proof either way. No alert or decision can make up for that. */
const NO_RESULT = new Set<Reason['code']>(['could-not-run', 'packages-differ', 'no-tests-ran', 'tests-unknown', 'not-trusted']);
const DECISION = new Set<Reason['code']>([
  'unstable', 'check-timed-out', 'setup-failed', 'parent-needs-decision', 'together-uncertain', 'base-outdated',
]);

function decide(item: Work): Verdict {
  if (item.reasons.some((reason) => BLOCKING.has(reason.code))) return 'blocked';
  if (item.reasons.some((reason) => NO_RESULT.has(reason.code))) return 'unverified';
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
        : (item.reasons.find((reason) => (verdict === 'blocked' ? BLOCKING : NO_RESULT).has(reason.code)) ?? item.reasons[0])?.message ?? '';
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
    originalTests: item.originals,
  };
}

function countSharedFiles(work: Work[]): (path: string) => number {
  const counts = new Map<string, number>();
  for (const item of work) for (const file of item.files) counts.set(file.path, (counts.get(file.path) ?? 0) + 1);
  return (path) => (counts.get(path) ?? 1) - 1;
}

function planSummary(together: Together, baseEvidence: Evidence | null, check: string | null): string {
  if (!check) return 'Order is based on conflicts and size only. Nothing was run';
  if (baseEvidence?.outcome === 'could-not-run') return 'The check could not be run on the base branch, so nothing was judged';
  if (baseEvidence && baseEvidence.outcome !== 'passed') return 'Fix the base branch first: it does not pass its own check';
  if (together.unclear) return `The result for these branches together is unclear: ${together.unclear}`;
  if (!together.evidence) return 'These branches have not been checked together yet';
  if (!together.evidence.tests?.executed) return 'The command succeeds with these branches merged, but DEYRON could not see that any test ran';
  const merged = together.kept.length > 1 ? `these ${together.kept.length} branches merged together` : 'this branch merged';
  const lost = testsLost(together.evidence, together.kept, baseEvidence);
  return lost ? `The command succeeds with ${merged}, but ${lost}` : `Your check passes with ${merged}`;
}

function listNotChecked(branches: BranchReport[], check: string | null, freshness: Freshness, leftOut: string[]): string[] {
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
  if (check) list.push('Whether the check itself was changed to print a false result: DEYRON reads its output and exit code');
  if (freshness.comparedWith && !freshness.askedServer) list.push(`Whether ${freshness.comparedWith} on the server is newer than your last fetch`);
  if (freshness.status === 'unknown') list.push(`Whether the base branch is up to date. ${freshness.message}`);
  return [...list, ...leftOut];
}
