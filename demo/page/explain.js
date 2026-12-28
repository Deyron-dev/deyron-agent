'use strict';

// Turns the engine's result codes into plain English. Nothing here knows about the sample
// project, and nothing here decides a result: it only explains what the engine reported.

const STATUSES = {
  checked: { label: 'Ready to review', icon: 'check', meaning: 'Its tests pass, alone and with the others. Read the code, then merge it.' },
  'needs-decision': { label: 'Your call', icon: 'question', meaning: 'Something makes the result less certain. A person has to decide.' },
  blocked: { label: 'Blocked', icon: 'stop', meaning: 'Merging it now would cause a problem. DEYRON is working; the branch has to wait.' },
  unverified: { label: 'Not verified', icon: 'dash', meaning: 'There is not enough evidence to say anything about it.' },
};

/** The engine's real steps, in the order they run. `phases` are the names it reports. */
const STAGES = [
  { phases: ['discover', 'compare'], icon: 'compare', title: 'Compare the branches', text: 'Reads what each branch changed. Looks for edits to the same lines, and for removed or weakened tests.' },
  { phases: ['base'], icon: 'base', title: 'Test main first', text: 'Runs your tests on main. If main is already broken, no branch can be judged fairly.' },
  { phases: ['branches'], icon: 'branch', title: 'Test each one alone', text: 'Merges each branch with main in a temporary copy and runs the same tests. If it changed tests, the original ones run too.' },
  { phases: ['together'], icon: 'merge', title: 'Test them together', text: 'Merges the branches that passed. If tests now fail, it finds which branches clash.' },
  { phases: ['done'], icon: 'list', title: 'Sort the results', text: 'Gives every branch a status, and suggests an order for merging.' },
];

const list = (names) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const AGAIN = 'Run the check again.';

/** One entry for every code that can decide a status. `x` holds the names used in the text. */
const EXPLANATIONS = {
  'base-conflict': (x) => (x.files ? {
    title: 'Conflicts with main',
    why: 'This branch and main changed the same lines, so Git cannot merge them by itself. Its tests were not run.',
    next: [`Update this branch with the latest main and settle the conflict${x.files}.`, AGAIN],
  } : {
    title: 'Cannot be merged with main',
    why: 'This branch and main have no shared history, so Git has nothing to merge them from. Its tests were not run.',
    next: ['Make sure this is the right branch.', 'If it is, copy its changes onto a new branch made from main.', AGAIN],
  }),
  'check-failed': () => ({
    title: 'Its own tests fail',
    why: 'With this branch merged into main, the project\u2019s tests fail. DEYRON ran them twice and they failed both times.',
    next: ['Fix the failing test, or ask the agent that wrote the branch to do it.', AGAIN],
  }),
  'branch-conflict': (x) => ({
    title: `Edits the same lines as ${x.partners}`,
    why: `Each branch merges with main by itself. But both change the same lines${x.files}, so once ${x.partners} is merged, Git cannot add this one.`,
    next: [`Review and merge ${x.partners} first, if you want it.`, `Update this branch with the new main and settle the shared lines${x.files}.`, AGAIN],
  }),
  'breaks-together': (x) => ({
    title: `Breaks when merged with ${x.partners}`,
    why: `Its tests pass alone, and Git reports no conflict. But when ${x.partners} is merged too, the project\u2019s tests no longer pass. Merging both would break main.`,
    next: [`Do not merge both yet. Start with ${x.partners}, if you want it.`, `Change this branch so it works with ${x.partners}, or ask its agent to.`, AGAIN],
  }),
  unstable: () => ({
    title: 'Its tests give mixed results',
    why: 'The tests failed, then passed on exactly the same code. A pass like that cannot be trusted.',
    next: ['Find the test that changes its answer and fix it.', AGAIN],
  }),
  'check-timed-out': () => ({
    title: 'Its tests did not finish',
    why: 'The tests were still running when the time limit was reached, so there is no result.',
    next: ['See whether this branch made something hang. If the tests are just slow, allow more time.', AGAIN],
  }),
  'setup-failed': () => ({
    title: 'The project could not be set up',
    why: 'The setup command failed with this branch, so its tests could not start.',
    next: ['Run the setup command on this branch yourself and fix the error.', AGAIN],
  }),
  'parent-needs-decision': (x) => ({
    title: `Depends on ${x.partners}`,
    why: `This branch is built on ${x.partners}, which needs a decision from you. Merging this one would bring that in as well.`,
    next: [`Decide on ${x.partners} first.`, 'Then come back to this branch.'],
  }),
  'original-tests-fail': () => ({
    title: 'Passes its own tests, but not the original ones',
    why: 'This branch changed or deleted existing tests. DEYRON ran the original versions on its code, and they fail. Either the code should work differently now, or the tests were changed to hide a mistake.',
    next: ['Compare the old and new tests, and decide which of the two is right.', 'If the new behaviour is what you asked for, review and merge as usual.', 'If not, ask for the original tests back, fix the code, and run the check again.'],
  }),
  'original-tests-unclear': () => ({
    title: 'Passes, but the original tests gave no answer',
    why: 'This branch changed or deleted existing tests. DEYRON ran the original versions on its code, but that gave no clear result.',
    next: ['Read what changed in the tests, and decide whether it was intended.', AGAIN],
  }),
  'tests-removed': () => ({
    title: 'Passes, but it removed tests',
    why: 'The tests that are left all pass. But this branch deleted tests, so passing proves less than it did before.',
    next: ['Look at what was removed, and decide whether that was intended.', 'If it was, review and merge as usual.', 'If not, ask for the test back, fix the code, and run the check again.'],
  }),
  'tests-skipped': () => ({
    title: 'Passes, but it switched tests off',
    why: 'This branch marks tests to be skipped. Skipped tests cannot fail, so passing proves less than it did before.',
    next: ['Find out why they are skipped.', 'If there is a good reason, review and merge as usual.', 'If not, ask for them to be switched on, and run the check again.'],
  }),
  'tests-focused': () => ({
    title: 'Passes, but only some tests ran',
    why: 'This branch marks tests as "only", which stops the others from running.',
    next: ['Remove the "only" mark so that every test runs.', AGAIN],
  }),
  'assertion-always-true': () => ({
    title: 'Passes, but a test proves nothing',
    why: 'This branch adds a test condition that is always true. It passes whatever the code does.',
    next: ['Read the new test and make it check something real.', AGAIN],
  }),
  'check-weakened': () => ({
    title: 'Passes, but the check is weaker',
    why: 'This branch changes the test setup so that it checks less, or ignores failures.',
    next: ['Read the change to the test setup and decide whether it was intended.', 'If not, undo it and run the check again.'],
  }),
  'fewer-tests-ran': () => ({
    title: 'Passes, but fewer tests ran',
    why: 'Fewer tests ran than on main, so passing proves less than it did before.',
    next: ['Find out which tests are missing, and why.', 'If that was intended, review and merge as usual.'],
  }),
  'dependencies-changed': () => ({
    title: 'Passes, but with your installed packages',
    why: 'This branch changes the packages the project uses, but the tests ran with the ones you already have.',
    next: ['Install the new packages, then run the check again.'],
  }),
  'packages-differ': () => ({
    title: 'Tested with the wrong packages',
    why: 'The tests fail, but they used the packages you already have. This branch changes which packages the project has, so that alone can be the reason.',
    next: ['Install the packages for each branch with a setup command, and run the check again.'],
  }),
  'base-unhealthy': () => ({
    title: 'Main has to be fixed first',
    why: 'The project\u2019s tests do not pass on main. A failure here could come from main, so this branch was not judged.',
    next: ['Fix main so that its tests pass.', AGAIN],
  }),
  'no-check': () => ({
    title: 'No tests were run',
    why: 'DEYRON was not given a test command, so it only looked for conflicts and weakened tests.',
    next: ['Run the check again with your test command.'],
  }),
  'not-run': () => ({ title: 'Not tested yet', why: 'There is no test result for this version of the branch.', next: ['Run the check.'] }),
  'stale-evidence': () => ({
    title: 'The last result is out of date',
    why: 'The branch, main or the test setup changed after the last check, so the old result no longer counts.',
    next: [AGAIN],
  }),
  'already-in-base': () => ({
    title: 'Already in main',
    why: 'Main already contains everything in this branch.',
    next: ['Nothing to merge. You can delete the branch if you no longer need it.'],
  }),
  'together-uncertain': (x) => ({
    title: 'Unclear together with the others',
    why: `It passes alone. The run together with ${x.partners || 'the others'} gave no clear answer, so DEYRON does not blame any branch for it.`,
    next: ['Look for a test that is slow, or that changes its answer.', AGAIN],
  }),
  'base-outdated': () => ({
    title: 'Passes, but on an old main',
    why: 'Your copy of main misses newer changes. The tests passed with the old one, which may not be true for the new one.',
    next: ['Update your main branch.', AGAIN],
  }),
  'could-not-run': () => ({
    title: 'The tests could not run',
    why: 'The computer, or DEYRON\u2019s temporary copy, got in the way. That says nothing about the code, so the branch was not judged.',
    next: ['Read the message in the report.', AGAIN],
  }),
  'no-tests-ran': () => ({
    title: 'No tests ran',
    why: 'The test command finished without an error, but it ran no tests. That proves nothing about the branch.',
    next: ['Check that the command finds your tests.', AGAIN],
  }),
  'tests-unknown': () => ({
    title: 'No sign that tests ran',
    why: 'The command finished without an error, but its output shows no test count that DEYRON can read.',
    next: ['Use a command that prints a test summary.', AGAIN],
  }),
  'not-trusted': () => ({
    title: 'Not run, because it came from a remote',
    why: 'DEYRON cannot keep code away from the rest of your computer yet, so it does not run code you may not have read.',
    next: ['Read the code first. If you trust it, check the branch out and run the check again.'],
  }),
};

// The first code found decides the text, in the same order of importance as the engine.
const DECIDING = {
  blocked: ['base-conflict', 'check-failed', 'branch-conflict', 'breaks-together'],
  'needs-decision': [
    'unstable', 'check-timed-out', 'setup-failed', 'parent-needs-decision', 'together-uncertain', 'base-outdated', 'original-tests-fail', 'original-tests-unclear', 'tests-removed', 'tests-skipped', 'tests-focused',
    'assertion-always-true', 'check-weakened', 'fewer-tests-ran', 'dependencies-changed',
  ],
  unverified: ['could-not-run', 'packages-differ', 'no-tests-ran', 'tests-unknown', 'not-trusted', 'base-unhealthy', 'no-check', 'already-in-base', 'stale-evidence', 'not-run'],
};

/** Why a branch has its status, what to do about it, and the evidence for each check. */
function explain(branch, report) {
  const reason = (code) => branch.reasons.find((item) => item.code === code);
  const alerts = branch.findings.filter((finding) => finding.level === 'alert');
  const notices = branch.findings.filter((finding) => finding.level === 'notice');
  const position = report.order.filter((name) => report.branches.find((item) => item.name === name)?.verdict === 'checked').indexOf(branch.name) + 1;
  const together = report.combinedOutcome === 'passed';
  const inPlan = report.order.includes(branch.name);
  const companions = report.order.filter((name) => name !== branch.name);

  let text;
  const code = DECIDING[branch.verdict]?.find((item) => reason(item) || alerts.some((alert) => alert.code === item));
  if (branch.verdict === 'checked') {
    text = {
      title: companions.length && together ? 'Passes alone and with the others' : 'Passes its tests',
      why: `DEYRON merged this branch with main in a temporary copy, and the project\u2019s tests passed.${
        companions.length && together ? ` They passed again with ${list(companions)} merged as well.` : ''}`,
      next: [
        'Read the changes. Tests cannot tell you whether this is what you asked for.',
        ...notices.map((notice) => `Look closely at ${list(notice.files)}: it ${notice.message.charAt(0).toLowerCase()}${notice.message.slice(1)}.`),
        position > 0 ? `If you are happy with it, merge it. It is number ${position} in the suggested order.` : 'If you are happy with it, merge it.',
      ],
    };
  } else if (code) {
    const { branches = [], files = [] } = reason(code) ?? {};
    text = EXPLANATIONS[code]({ partners: list(branches), files: files.length ? ` in ${list(files)}` : '' });
  } else {
    text = { title: STATUSES[branch.verdict].label, why: branch.summary, next: [AGAIN] };
  }
  if (branch.verdict === 'blocked' && alerts.length) {
    text.next = [...text.next, 'Also read the warning about its tests or packages below.'];
  }
  return { ...text, checks: checksOf(branch, report, { reason, alerts, notices, inPlan, together, companions }) };
}

/** The same five questions for every branch, each with its real answer. */
function checksOf(branch, report, { reason, alerts, notices, inPlan, together, companions }) {
  const baseConflict = reason('base-conflict');
  const conflict = reason('branch-conflict');
  const breaks = reason('breaks-together');
  const waiting = (kind) => list(branch.clashes.filter((clash) => clash.kind === kind).flatMap((clash) => clash.with));
  const amount = branch.tests === null ? '' : `${branch.tests} test${branch.tests === 1 ? '' : 's'} passed`;
  const alone = {
    passed: branch.tests ? ['pass', 'Passes its tests alone', amount] : ['none', 'No sign that tests ran', ''],
    failed: ['fail', 'Fails its tests alone', ''],
    unstable: ['warn', 'Tests gave mixed results', 'Failed once, then passed'],
    'timed-out': ['warn', 'Tests did not finish', ''],
    'setup-failed': ['warn', 'Setup failed', ''],
    'could-not-run': ['none', 'Tests could not run', 'A computer problem, not a failure'],
  }[branch.outcome] ?? ['none', 'Tests alone', 'Not run'];

  const lines = waiting('conflict');
  const broken = waiting('breaks-together');
  return [
    baseConflict ? ['fail', 'Conflicts with main', (baseConflict.files ?? []).join(', ')] : ['pass', 'Merges with main', 'No conflict'],
    alone,
    baseConflict ? ['none', 'Edits compared with other branches', 'Not possible yet']
      : conflict ? ['fail', `Edits the same lines as ${list(conflict.branches ?? [])}`, (conflict.files ?? []).join(', ')]
      : lines ? ['note', `Edits the same lines as ${lines}`, `${lines} has to wait`]
      : ['pass', 'No edits to the same lines', 'Compared with every other branch'],
    breaks ? ['fail', `Fails together with ${list(breaks.branches ?? [])}`, branch.failedTogether.map((name) => `Failed test: ${name}`).join('. ')]
      : conflict ? ['none', 'Tests with the others', 'Not possible until the conflict is settled']
      : inPlan && together && companions.length ? ['pass', 'Passes together with the others', broken ? `Without ${broken}, which has to wait` : `With ${list(companions)}`]
      : reason('together-uncertain') ? ['warn', 'Unclear with the others', 'No branch is blamed']
      : ['none', 'Tests with the others', 'Not run'],
    alerts.length ? ['warn', alerts.every((alert) => alert.code === 'dependencies-changed') ? 'Changed packages' : 'Changed, removed or weakened tests', alerts.map((alert) => alert.message).join('. ')]
      : notices.length ? ['note', 'Test changes to read', notices.map((notice) => notice.message).join('. ')]
      : ['pass', 'No removed or weakened tests found', ''],
  ].map(([state, label, note]) => ({ state, label, note }));
}

globalThis.DEYRON = { STATUSES, STAGES, EXPLANATIONS, DECIDING, explain, list };
