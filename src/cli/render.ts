import type { BranchReport, Evidence, Report, Verdict } from '../core/index.ts';
import { plainLine, plainText } from '../core/text.ts';

const LABELS: Record<Verdict, { text: string; color: number }> = {
  checked: { text: 'CHECKED', color: 32 },
  'needs-decision': { text: 'YOUR CALL', color: 33 },
  blocked: { text: 'BLOCKED', color: 31 },
  unverified: { text: 'UNVERIFIED', color: 36 },
};

/** Plain text for a terminal. ASCII only, so older Windows consoles show it properly. */
export function render(raw: Report, color: boolean, notes: string[] = []): string {
  const report = printable(raw);
  const paint = (code: number, text: string) => (color ? `\u001b[${code}m${text}\u001b[0m` : text);
  const bold = (text: string) => paint(1, text);
  const lines: string[] = [];

  lines.push(bold(amount(report.branches.length, 'unmerged branch', 'unmerged branches')) + `, compared with ${report.base.name} (${report.base.commit.slice(0, 8)})`);
  if (report.branches.length > 1) {
    const totals = (Object.keys(LABELS) as Verdict[]).map((verdict) => ({ ...LABELS[verdict], total: report.branches.filter((branch) => branch.verdict === verdict).length }));
    lines.push(totals.filter(({ total }) => total).map(({ text, color: code, total }) => paint(code, `${total} ${text}`)).join(', '));
  }
  if (!report.branches.length) lines.push(`Nothing to check: every local branch is already part of ${report.base.name}. Commit work to a branch first, or name another base with --base.`);
  const base = report.base.evidence;
  if (base && base.outcome !== 'passed') {
    const problem = base.outcome === 'could-not-run' ? `The check could not be run on ${report.base.name}` : `${report.base.name} does not pass its own check (${base.outcome})`;
    lines.push('', paint(31, `${problem}, so no branch can be judged.`), ...(base.problem ? [`    ${base.problem}`] : []), indent(base.outputTail, 4));
  }
  for (const branch of report.branches) lines.push('', ...renderBranch(branch, paint, bold));

  const clashes = report.pairIssues.filter((issue) => issue.kind === 'breaks-together');
  if (clashes.length) lines.push('', bold('Your choice: these do not work together'), ...clashes.map((issue) => `  ${issue.message}`));
  const otherIssues = report.pairIssues.filter((issue) => issue.kind === 'conflict');
  if (otherIssues.length) {
    lines.push('', bold('Branches that conflict with each other'));
    for (const issue of otherIssues) lines.push(`  ${issue.message}: ${issue.files.slice(0, 3).join(', ')}`);
  }
  if (report.plan.order.length) {
    lines.push('', bold('Suggested order'), ...report.plan.order.map((name, index) => `  ${index + 1}. ${name}`), `  ${report.plan.summary}.`);
    if (report.plan.caution) lines.push(paint(33, `  ${report.plan.caution}.`));
    if (report.plan.combinedEvidence) lines.push(`  ${trail(report.plan.combinedEvidence)}`);
  }
  lines.push('', bold('Not checked'), ...report.notChecked.map((item) => `  - ${item}`));
  if (report.check) {
    lines.push('', bold('Protection'), `  None: ${report.isolation.message}.`);
    const { withheld, passed } = report.environment;
    if (withheld.length) lines.push(`  ${withheld.length} environment variable${withheld.length === 1 ? ' was' : 's were'} not given to the check${passed.length ? `. Given on request: ${passed.join(', ')}` : ''}.`);
  }
  if (notes.length) lines.push('', bold('Good to know'), ...notes.map((note) => `  - ${note}`));
  for (const warning of report.warnings) lines.push('', paint(33, `Warning: ${warning}`));
  const { checkRuns, reusedResults, durationMs } = report.stats;
  lines.push('', `${amount(checkRuns, 'run')}, ${amount(reusedResults, 'result')} reused, ${(durationMs / 1000).toFixed(1)}s`);
  return lines.join('\n');
}

function renderBranch(branch: BranchReport, paint: (code: number, text: string) => string, bold: (text: string) => string): string[] {
  const label = LABELS[branch.verdict];
  const agent = branch.agent ? ` by ${branch.agent}` : '';
  const lines = [
    `${paint(label.color, label.text.padEnd(10))} ${bold(branch.name)}${agent}, ${amount(branch.changedFiles, 'file')}, ${amount(branch.changedLines, 'line')}${branch.stackedOn ? ` on top of ${branch.stackedOn}` : ''}`,
    `           ${branch.summary}`,
  ];
  for (const reason of branch.reasons) {
    if (reason.message !== branch.summary) lines.push(`           ${reason.message}`);
    if (reason.files?.length) lines.push(`             ${reason.files.slice(0, 5).join(', ')}`);
  }
  for (const finding of branch.findings) {
    const mark = finding.level === 'alert' ? '!' : '-';
    if (finding.message !== branch.summary) lines.push(`           ${mark} ${finding.message}`);
    if (finding.files.length) lines.push(`             ${finding.files.slice(0, 3).join(', ')}`);
  }
  if (branch.evidence) lines.push(`           ${trail(branch.evidence)}`);
  if (branch.originalTests?.evidence) lines.push(`           ${trail(branch.originalTests.evidence)}`);
  if (branch.evidence && branch.evidence.outcome !== 'passed') lines.push(indent(lastLines(branch.evidence.outputTail, 12), 13));
  if (branch.attention.length) {
    lines.push('           Look first at:');
    for (const file of branch.attention) lines.push(`             ${file.path} (${file.reasons.join('; ')})`);
  }
  return lines;
}

/** Exactly what was run, on which commits, so that anyone can repeat it. */
function trail(evidence: Evidence): string {
  const { base, branches } = evidence.tested;
  const what = [base.slice(0, 8), ...branches.map(({ name, commit }) => `${name} ${commit.slice(0, 8)}`)].join(' + ') +
    (evidence.tested.testsFrom ? ` with the original tests from ${evidence.tested.testsFrom.slice(0, 8)}` : '');
  const tests = evidence.tests ? `${amount(evidence.tests.executed, 'test')} ran` : 'no test count';
  const tries = evidence.attempts.length > 1 ? `, ${evidence.attempts.length} tries: ${evidence.attempts.map((attempt) => attempt.outcome).join(', ')}` : '';
  return `Evidence: ${what}; ${evidence.check}; exit ${evidence.exitCode ?? 'none'}, ${tests}${tries}; ${evidence.ranAt.slice(0, 16)}Z${evidence.reused ? ' (stored result)' : ''}`;
}

const amount = (total: number, one: string, many = `${one}s`) => `${total} ${total === 1 ? one : many}`;

/** The report without anything that could control the terminal or pass for a line of DEYRON. Only test output keeps its lines. */
function printable<T>(value: T, key = ''): T {
  if (typeof value === 'string') return (key === 'outputTail' ? plainText(value) : plainLine(value)) as T;
  if (Array.isArray(value)) return value.map((item) => printable(item, key)) as T;
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, printable(item, name)])) as T;
}

const lastLines = (text: string, amount: number) => text.split('\n').slice(-amount).join('\n');
const indent = (text: string, spaces: number) => text.split('\n').map((line) => `${' '.repeat(spaces)}| ${line}`.trimEnd()).join('\n');
