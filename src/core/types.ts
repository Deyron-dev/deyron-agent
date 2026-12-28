// The report is the contract between the engine and any interface (CLI today, a
// dashboard later). Change REPORT_SCHEMA whenever its shape changes.
export const REPORT_SCHEMA = 'deyron.report/2';

export type Verdict = 'checked' | 'needs-decision' | 'blocked' | 'unverified';

/**
 * `passed` only means that the command succeeded. Whether tests ran is in `tests`.
 * `could-not-run` means the computer or DEYRON's copy got in the way, so there is no result.
 */
export type Outcome = 'passed' | 'failed' | 'unstable' | 'timed-out' | 'setup-failed' | 'could-not-run';

export interface TestCounts {
  executed: number;
  skipped: number;
}

/** One run of the check. */
export interface Attempt {
  startedAt: string;
  outcome: Outcome;
  exitCode: number | null;
  durationMs: number;
  /** null when the check's output did not contain a test summary we recognise. */
  tests: TestCounts | null;
  failedTests: number | null;
  /** The end of the output, with known secrets hidden. */
  outputTail: string;
  leftProcesses: boolean;
  /** What went wrong with the computer or the copy, for `could-not-run`. */
  problem: string | null;
}

/** The exact commits that were merged and checked. */
export interface Tested {
  base: string;
  branches: Array<{ name: string; commit: string }>;
  /** Set when the test files that a branch changed were put back to how they are in this commit. */
  testsFrom?: string;
}

export interface Evidence extends Omit<Attempt, 'startedAt'> {
  key: string;
  /** Git's fingerprint of the exact files that were checked. */
  tree: string;
  check: string;
  setup: string | null;
  links: string[];
  environment: { platform: string; arch: string; node: string; passedVariables: string[] };
  tested: Tested;
  /** For a reused result: the commits it was first run on, which had identical files. */
  firstTested: Tested | null;
  attempts: Attempt[];
  /** When identical files failed in an earlier run, although they pass now. */
  failedBefore: string | null;
  ranAt: string;
  /** True when this result was reused instead of run again. */
  reused: boolean;
}

export type ReasonCode =
  | 'base-conflict'
  | 'base-unhealthy'
  | 'branch-conflict'
  | 'breaks-together'
  | 'check-failed'
  | 'check-timed-out'
  | 'setup-failed'
  | 'unstable'
  | 'no-check'
  | 'not-run'
  | 'stale-evidence'
  | 'tests-removed'
  | 'tests-skipped'
  | 'tests-focused'
  | 'assertion-always-true'
  | 'fewer-tests-ran'
  | 'original-tests-fail'
  | 'original-tests-unclear'
  | 'check-config-changed'
  | 'check-weakened'
  | 'parent-needs-decision'
  | 'dependencies-changed'
  | 'packages-differ'
  | 'already-in-base'
  | 'could-not-run'
  | 'no-tests-ran'
  | 'tests-unknown'
  | 'base-outdated'
  | 'together-uncertain'
  | 'not-trusted';

export interface Reason {
  code: ReasonCode;
  message: string;
  files?: string[];
  branches?: string[];
}

/** `alert` needs a person to decide. `notice` is context and never changes a verdict. */
export interface Finding {
  level: 'alert' | 'notice';
  code: ReasonCode | 'assertions-reduced' | 'expectations-changed' | 'tests-replaced' | 'failed-before' | 'original-tests-pass';
  message: string;
  files: string[];
}

export interface AttentionFile {
  path: string;
  reasons: string[];
  score: number;
}

export interface BranchReport {
  name: string;
  ref: string | null;
  commit: string;
  agent: string | null;
  /** Another unmerged branch this one is built on. Changes are counted from there. */
  stackedOn: string | null;
  worktree: string | null;
  uncommittedFiles: number;
  changedFiles: number;
  changedLines: number;
  verdict: Verdict;
  summary: string;
  reasons: Reason[];
  findings: Finding[];
  attention: AttentionFile[];
  evidence: Evidence | null;
  /** The same check with the changed test files as they were before. Null when the branch changes no existing test. */
  originalTests: { files: string[]; evidence: Evidence | null } | null;
}

export interface PairIssue {
  kind: 'conflict' | 'breaks-together';
  branches: string[];
  files: string[];
  message: string;
  /** The failed run that shows it. Null for a text conflict. */
  evidence: Evidence | null;
}

/** Whether the base branch is the newest one, as far as DEYRON can tell. */
export interface Freshness {
  status: 'up-to-date' | 'outdated' | 'unknown' | 'no-remote';
  comparedWith: string | null;
  /** Commits missing from the base. Null when unknown. */
  behind: number | null;
  /** False means it was compared with the copy from the last fetch only. */
  askedServer: boolean;
  lastFetch: string | null;
  message: string;
}

export interface Report {
  schema: typeof REPORT_SCHEMA;
  generatedAt: string;
  repository: string;
  base: { name: string; commit: string; evidence: Evidence | null; freshness: Freshness };
  check: string | null;
  branches: BranchReport[];
  pairIssues: PairIssue[];
  plan: {
    order: string[];
    combinedEvidence: Evidence | null;
    summary: string;
    /** Whether the check also passes after each merge in the order, not only at the end. */
    steps: 'each-step-passed' | 'breaks-on-the-way' | 'whole-group-only' | 'not-tested';
    caution: string | null;
  };
  /** Every group of branches that was checked together, including the ones that failed. */
  combinations: Evidence[];
  /** What kept the checked code away from the rest of the computer. */
  isolation: { level: 'none'; message: string };
  /** Names only. `withheld` variables exist here but were not given to the check. */
  environment: { passed: string[]; withheld: string[] };
  notChecked: string[];
  stats: { checkRuns: number; reusedResults: number; durationMs: number };
  warnings: string[];
}

export type EngineEvent =
  | { type: 'phase'; phase: 'discover' | 'compare' | 'base' | 'branches' | 'together' | 'done' }
  | { type: 'run-started'; label: string }
  | { type: 'run-finished'; label: string; outcome: Outcome; durationMs: number; reused: boolean };

export interface InspectOptions {
  repository: string;
  base?: string;
  /** Shell command that decides pass or fail, for example `npm test`. */
  check?: string;
  /** Runs before the check in every scratch folder, for example `npm ci`. */
  setup?: string;
  /** Installed folders to copy from the main working copy, for example `node_modules`. The originals are only read. */
  links?: string[];
  /** Limit to these branch names. */
  branches?: string[];
  /** Extra ref prefixes to inspect, for example `refs/remotes/origin/`. */
  refPrefixes?: string[];
  /** False reads existing evidence without running anything. */
  run?: boolean;
  /** Ignore stored evidence and run everything again. */
  fresh?: boolean;
  timeoutMs?: number;
  /** Checks to run at once. More than 1 can cause port or resource clashes. */
  jobs?: number;
  /** Names of extra environment variables the check may see. */
  env?: string[];
  /** Also run code that came from a remote. There is no isolation, so this is off by default. */
  trustRemote?: boolean;
  /** Check after every merge in the suggested order, not only at the end. Costs more runs. */
  eachStep?: boolean;
  /** Ask the remote for its newest base commit. Uses the network, changes nothing. */
  askServer?: boolean;
  /** Where evidence is stored. Defaults to `deyron/` inside the Git folder. */
  storeDir?: string;
  onEvent?: (event: EngineEvent) => void;
  signal?: AbortSignal;
}
