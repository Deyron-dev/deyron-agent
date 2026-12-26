// The report is the contract between the engine and any interface (CLI today, a
// dashboard later). Change REPORT_SCHEMA whenever its shape changes.
export const REPORT_SCHEMA = 'deyron.report/0';

export type Verdict = 'checked' | 'needs-decision' | 'blocked' | 'unverified';

export type Outcome = 'passed' | 'failed' | 'unstable' | 'timed-out' | 'setup-failed';

export interface TestCounts {
  executed: number;
  skipped: number;
}

export interface Evidence {
  key: string;
  tree: string;
  check: string;
  outcome: Outcome;
  exitCode: number | null;
  durationMs: number;
  /** null when the check's output did not contain a test summary we recognise. */
  tests: TestCounts | null;
  outputTail: string;
  leftProcesses: boolean;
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
  | 'check-config-changed'
  | 'check-weakened'
  | 'parent-needs-decision'
  | 'dependencies-changed'
  | 'already-in-base';

export interface Reason {
  code: ReasonCode;
  message: string;
  files?: string[];
  branches?: string[];
}

/** `alert` needs a person to decide. `notice` is context and never changes a verdict. */
export interface Finding {
  level: 'alert' | 'notice';
  code: ReasonCode | 'assertions-reduced' | 'expectations-changed' | 'tests-replaced';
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
}

export interface PairIssue {
  kind: 'conflict' | 'breaks-together';
  branches: string[];
  files: string[];
  message: string;
}

export interface Report {
  schema: typeof REPORT_SCHEMA;
  generatedAt: string;
  repository: string;
  base: { name: string; commit: string; evidence: Evidence | null };
  check: string | null;
  branches: BranchReport[];
  pairIssues: PairIssue[];
  plan: {
    order: string[];
    combinedEvidence: Evidence | null;
    summary: string;
  };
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
  /** Folders to link from the main working copy, for example `node_modules`. */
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
  /** Where evidence is stored. Defaults to `deyron/` inside the Git folder. */
  storeDir?: string;
  onEvent?: (event: EngineEvent) => void;
  signal?: AbortSignal;
}
