import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EngineEvent, Evidence, Finding, PairIssue, Reason, Report, Verdict } from '../src/core/index.ts';
import { BRANCHES, CHECK, type CodeNote, type SampleProject } from './sample.ts';

/** What the page needs, without local paths or raw output. */
export interface SampleView {
  check: string;
  branches: Array<{ name: string; task: string; plainWords: string; notes: CodeNote[]; files: string[]; lines: number; diff: string }>;
}

export interface ReportView {
  branches: Array<{
    name: string;
    verdict: Verdict;
    summary: string;
    reasons: Reason[];
    findings: Array<Pick<Finding, 'level' | 'code' | 'message' | 'files'>>;
    /** Names of tests that failed once this branch was combined with others. */
    failedTogether: string[];
    /** Every pair problem this branch is part of, including those that make another branch wait. */
    clashes: Array<{ kind: PairIssue['kind']; with: string[] }>;
    outcome: string | null;
    tests: number | null;
  }>;
  base: { name: string; outcome: string | null; tests: number | null };
  conflicts: number;
  order: string[];
  planSummary: string;
  combinedOutcome: string | null;
  combinedTests: number | null;
  notChecked: string[];
  runs: number;
  durationMs: number;
}

export type Message =
  | { type: 'event'; at: number; event: EngineEvent }
  | { type: 'report'; at: number; report: ReportView }
  | { type: 'error'; at: number; message: string };

export interface Recording {
  recordedAt: string;
  sample: SampleView;
  messages: Message[];
}

export async function describeSample(project: SampleProject): Promise<SampleView> {
  const branches = await Promise.all(
    BRANCHES.map(async ({ name, task, plainWords, notes }) => {
      const range = [`main...${name}`, '--'];
      const [numbers, diff] = await Promise.all([
        project.git('diff', '--numstat', ...range),
        project.git('diff', '--unified=2', ...range),
      ]);
      const rows = numbers.trim().split('\n').map((line) => line.split('\t'));
      return {
        name,
        task,
        plainWords,
        notes,
        files: rows.map((row) => row[2] ?? ''),
        lines: rows.reduce((sum, row) => sum + Number(row[0]) + Number(row[1]), 0),
        diff,
      };
    }),
  );
  return { check: CHECK, branches };
}

export async function toView(project: SampleProject, report: Report): Promise<ReportView> {
  const failures = await readFailures(project);
  return {
    branches: report.branches.map((branch) => ({
      name: branch.name,
      verdict: branch.verdict,
      summary: branch.summary,
      reasons: branch.reasons,
      findings: branch.findings.map(({ level, code, message, files }) => ({ level, code, message, files })),
      failedTogether: branch.reasons.some((reason) => reason.code === 'breaks-together') ? failures : [],
      clashes: report.pairIssues
        .filter((issue) => issue.branches.includes(branch.name))
        .map((issue) => ({ kind: issue.kind, with: issue.branches.filter((name) => name !== branch.name) })),
      outcome: branch.evidence?.outcome ?? null,
      tests: branch.evidence?.tests?.executed ?? null,
    })),
    base: {
      name: report.base.name,
      outcome: report.base.evidence?.outcome ?? null,
      tests: report.base.evidence?.tests?.executed ?? null,
    },
    conflicts: report.pairIssues.filter((issue) => issue.kind === 'conflict').length,
    order: report.plan.order,
    planSummary: report.plan.summary,
    combinedOutcome: report.plan.combinedEvidence?.outcome ?? null,
    combinedTests: report.plan.combinedEvidence?.tests?.executed ?? null,
    notChecked: report.notChecked,
    runs: report.stats.checkRuns,
    durationMs: report.stats.durationMs,
  };
}

/** The report does not carry the output of failed combinations, so read the stored results. */
async function readFailures(project: SampleProject): Promise<string[]> {
  const file = join(project.dir, '.git', 'deyron', 'evidence.json');
  const { results } = JSON.parse(await readFile(file, 'utf8')) as { results: Record<string, Evidence> };
  const names = Object.values(results)
    .filter((evidence) => evidence.outcome === 'failed')
    .flatMap((evidence) => [...evidence.outputTail.matchAll(/^\s*(?:✖|not ok \d+ -) (.+?)(?: \([\d.]+ms\))?$/gm)])
    .map((match) => match[1] ?? '')
    .filter((name) => name && name !== 'failing tests:');
  return [...new Set(names)];
}
