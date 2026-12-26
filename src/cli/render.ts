import type { BranchReport, Report, Verdict } from '../core/index.ts';

const LABELS: Record<Verdict, { text: string; color: number }> = {
  checked: { text: 'CHECKED', color: 32 },
  'needs-decision': { text: 'YOUR CALL', color: 33 },
  blocked: { text: 'BLOCKED', color: 31 },
  unverified: { text: 'UNVERIFIED', color: 36 },
};

/** Plain text for a terminal. ASCII only, so older Windows consoles show it properly. */
export function render(report: Report, color: boolean): string {
  const paint = (code: number, text: string) => (color ? `\u001b[${code}m${text}\u001b[0m` : text);
  const bold = (text: string) => paint(1, text);
  const lines: string[] = [];

  lines.push(bold(`${report.branches.length} unmerged branch${report.branches.length === 1 ? '' : 'es'}`) + `, compared with ${report.base.name} (${report.base.commit.slice(0, 8)})`);
  const base = report.base.evidence;
  if (base && base.outcome !== 'passed') {
    lines.push('', paint(31, `${report.base.name} does not pass its own check (${base.outcome}), so no branch can be judged.`), indent(base.outputTail, 4));
  }
  for (const branch of report.branches) lines.push('', ...renderBranch(branch, paint, bold));

  const otherIssues = report.pairIssues.filter((issue) => issue.kind === 'conflict');
  if (otherIssues.length) {
    lines.push('', bold('Branches that conflict with each other'));
    for (const issue of otherIssues) lines.push(`  ${issue.message}: ${issue.files.slice(0, 3).join(', ')}`);
  }
  if (report.plan.order.length) {
    lines.push('', bold('Suggested order'), ...report.plan.order.map((name, index) => `  ${index + 1}. ${name}`), `  ${report.plan.summary}.`);
  }
  lines.push('', bold('Not checked'), ...report.notChecked.map((item) => `  - ${item}`));
  for (const warning of report.warnings) lines.push('', paint(33, `Warning: ${warning}`));
  const { checkRuns, reusedResults, durationMs } = report.stats;
  lines.push('', `${checkRuns} runs, ${reusedResults} results reused, ${(durationMs / 1000).toFixed(1)}s`);
  return lines.join('\n');
}

function renderBranch(branch: BranchReport, paint: (code: number, text: string) => string, bold: (text: string) => string): string[] {
  const label = LABELS[branch.verdict];
  const agent = branch.agent ? ` by ${branch.agent}` : '';
  const lines = [
    `${paint(label.color, label.text.padEnd(10))} ${bold(branch.name)}${agent}, ${branch.changedFiles} files, ${branch.changedLines} lines${branch.stackedOn ? ` on top of ${branch.stackedOn}` : ''}`,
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
  if (branch.evidence && branch.evidence.outcome !== 'passed') lines.push(indent(lastLines(branch.evidence.outputTail, 12), 13));
  if (branch.attention.length) {
    lines.push('           Look first at:');
    for (const file of branch.attention) lines.push(`             ${file.path} (${file.reasons.join('; ')})`);
  }
  return lines;
}

const lastLines = (text: string, amount: number) => text.split('\n').slice(-amount).join('\n');
const indent = (text: string, spaces: number) => text.split('\n').map((line) => ' '.repeat(spaces) + line).join('\n');
