'use strict';

// Opened from a file, the page replays a saved run. Served by demo/server.ts, it runs the real check.
const live = location.protocol !== 'file:';
const recording = window.DEYRON_RECORDING;
// STATUSES, STAGES, explain and list come from explain.js, which is loaded first.
const GROUPS = [
  ['checked', 'Review these first, then merge them in this order'],
  ['needs-decision', 'Tests pass, but a person should decide'],
  ['blocked', 'Leave these until the problem is settled'],
  ['unverified', 'Not enough evidence yet'],
];
const CHECK_ICONS = { pass: 'check', fail: 'cross', warn: 'question', note: 'note', none: 'dash' };
const CHECK_WORDS = { pass: 'Passed', fail: 'Problem', warn: 'Needs attention', note: 'Note', none: 'Not done' };

const $ = (id) => document.getElementById(id);
const table = document.querySelector('.branches');
// `stage` is the step being worked on. -1 means not started, STAGES.length means finished.
const state = { sample: null, selected: null, report: null, alone: new Map(), stage: -1 };

/** Builds an element. Text is always set as text, never as HTML. */
function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children.filter((child) => child !== null));
  return node;
}

function icon(name, extra = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', `icon ${extra}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

const chip = (verdict) => el('span', { class: `chip ${verdict}` }, icon(STATUSES[verdict].icon), STATUSES[verdict].label);
const branchOf = (name) => state.sample.branches.find((branch) => branch.name === name);
const resultOf = (name) => state.report?.branches.find((branch) => branch.name === name);
/** Keeps branch names in one piece, in the same type as everywhere else. */
function named(text) {
  const names = state.sample.branches.map((branch) => branch.name).join('|');
  return text.split(new RegExp(`(${names})`)).map((part, index) => (index % 2 ? el('span', { class: 'name' }, part) : part));
}

const plural = (amount, word, many = `${word}s`) => `${amount} ${amount === 1 ? word : many}`;

/* The five steps */

function stageResult(index) {
  const { report } = state;
  const total = state.sample.branches.length;
  if (index === 2 && state.stage === 2) return `${[...state.alone.values()].filter((value) => value !== 'running').length} of ${total} done`;
  if (!report) return index < state.stage ? 'Done' : index === state.stage ? 'Working' : 'Waiting';
  const count = (test) => report.branches.filter(test).length;
  const weakened = count((branch) => branch.findings.some((finding) => finding.level === 'alert'));
  const broken = count((branch) => branch.reasons.some((reason) => reason.code === 'breaks-together'));
  return [
    `${plural(report.conflicts, 'pair')} with shared edits, ${weakened} with weaker tests`,
    report.base.outcome === 'passed' ? `Main passes${report.base.tests === null ? '' : ` ${plural(report.base.tests, 'test')}`}` : report.base.outcome === 'could-not-run' ? 'Main could not be tested' : 'Main does not pass',
    `${count((branch) => branch.outcome === 'passed')} of ${report.branches.length} pass alone`,
    broken ? `${plural(broken, 'hidden clash', 'hidden clashes')} found` : report.combinedOutcome === 'passed' ? 'They pass together' : 'Not run',
    `${count((branch) => branch.verdict === 'checked')} of ${report.branches.length} ready to review`,
  ][index];
}

function drawStages() {
  $('stages').replaceChildren(...STAGES.map((stage, index) => {
    const status = index < state.stage ? 'done' : index === state.stage ? 'active' : 'waiting';
    return el('li', status === 'active' ? { class: status, 'aria-current': 'step' } : { class: status },
      el('span', { class: 'stage-icon' }, icon(status === 'active' ? 'running' : stage.icon, status === 'active' ? 'spin' : '')),
      el('h3', {}, `${index + 1}. ${stage.title}`),
      el('p', {}, stage.text),
      el('strong', {}, stageResult(index)));
  }));
}

function goTo(stage) {
  state.stage = stage;
  drawStages();
}

/* The list of branches */

function aloneCell(name) {
  const outcome = state.alone.get(name);
  const tests = resultOf(name)?.tests;
  if (!outcome) return el('span', { class: 'cell muted' }, 'Not run');
  if (outcome === 'running') return el('span', { class: 'cell working' }, icon('running', 'spin'), 'Running');
  if (outcome === 'passed') return el('span', { class: 'cell pass' }, icon('check'), tests ? `${tests} passed` : 'Passed');
  return el('span', { class: 'cell fail' }, icon('cross'), { failed: 'Failed', unstable: 'Mixed results', 'could-not-run': 'Could not run' }[outcome] ?? 'Did not finish');
}

function togetherCell(name) {
  const result = resultOf(name);
  if (!result) {
    return state.stage === 3 ? el('span', { class: 'cell working' }, icon('running', 'spin'), 'Testing') : el('span', { class: 'cell muted' }, 'Not run');
  }
  const has = (code) => result.reasons.some((reason) => reason.code === code);
  if (has('breaks-together')) return el('span', { class: 'cell fail' }, icon('cross'), 'Tests fail');
  if (has('branch-conflict')) return el('span', { class: 'cell fail' }, icon('cross'), 'Shared edits');
  if (has('together-uncertain')) return el('span', { class: 'cell muted' }, 'Unclear');
  if (state.report.order.includes(name) && state.report.combinedOutcome === 'passed') return el('span', { class: 'cell pass' }, icon('check'), 'Passes');
  return el('span', { class: 'cell muted' }, 'Not run');
}

function drawRow(branch, position) {
  const button = el('button', { type: 'button', class: 'pick', 'aria-pressed': String(state.selected === branch.name) },
    position ? el('span', { class: 'order' }, el('span', { class: 'hidden' }, 'Merge number '), String(position)) : icon('branch'),
    el('span', {}, el('strong', {}, branch.name), el('span', {}, branch.task)));
  const row = el('tr', { 'data-name': branch.name }, el('td', {}, button), el('td', { 'data-label': 'Alone' }, aloneCell(branch.name)), el('td', { 'data-label': 'With the others' }, togetherCell(branch.name)));
  row.addEventListener('click', () => {
    select(branch.name);
    // On a narrow screen the details are below the list.
    const { top } = $('detail').getBoundingClientRect();
    if (top > innerHeight * 0.7) $('detail').scrollIntoView({ block: 'start' });
  });
  return row;
}

/** One list while running. Afterwards it is sorted by what the person should do. */
function drawRows() {
  const focused = document.activeElement?.closest?.('tr')?.dataset.name;
  table.querySelectorAll('tbody').forEach((body) => body.remove());
  const { report } = state;
  if (!report) {
    table.append(el('tbody', {}, ...state.sample.branches.map((branch) => drawRow(branch))));
  } else {
    const position = (name) => (report.order.includes(name) ? report.order.indexOf(name) : Infinity);
    for (const [verdict, advice] of GROUPS) {
      const names = report.branches.filter((branch) => branch.verdict === verdict).map((branch) => branch.name).sort((a, b) => position(a) - position(b) || 0);
      if (!names.length) continue;
      table.append(el('tbody', { class: `group ${verdict}` },
        el('tr', { class: 'group-head' }, el('th', { colspan: '3', scope: 'rowgroup' }, el('div', {}, chip(verdict), el('span', {}, advice)))),
        ...names.map((name, index) => drawRow(branchOf(name), verdict === 'checked' ? index + 1 : 0))));
    }
  }
  markSelected();
  if (focused) table.querySelector(`[data-name="${CSS.escape(focused)}"] button`)?.focus({ preventScroll: true });
}

function markSelected() {
  for (const row of table.querySelectorAll('tr[data-name]')) {
    const selected = row.dataset.name === state.selected;
    row.classList.toggle('selected', selected);
    row.querySelector('button').setAttribute('aria-pressed', String(selected));
  }
}

function select(name) {
  if (state.selected === name && $('detail').childElementCount) return;
  state.selected = name;
  markSelected();
  drawDetail();
}

/* The selected branch */

/** Splits a Git diff into files, keeping only the changed parts. */
function diffFiles(diff) {
  return diff.split(/^diff --git /m).slice(1).map((part) => {
    const lines = part.split('\n');
    const start = lines.findIndex((line) => line.startsWith('@@'));
    return { path: /^a\/(.+) b\//.exec(lines[0])?.[1] ?? '', lines: lines.slice(start + 1).filter((line) => line && !line.startsWith('\\')) };
  });
}

const isTest = (file) => file.path.startsWith('test/');

function drawDiff(name, wanted) {
  const branch = branchOf(name);
  return diffFiles(branch.diff).filter(wanted).map((file) =>
    el('figure', { class: 'diff' },
      el('figcaption', {}, icon('file'), el('span', {}, file.path), el('span', { class: 'muted' }, name)),
      el('pre', { tabindex: '0', 'aria-label': `Changes to ${file.path} in ${name}` },
        el('code', {}, ...file.lines.flatMap((line) => {
          const kind = line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : '';
          const note = state.report && kind ? branch.notes.find((item) => line.includes(item.line)) : undefined;
          return [
            el('span', { class: `${kind} ${note ? 'key' : ''}`.trim() }, line.startsWith('@@') ? '...' : line),
            ...(note ? [el('span', { class: 'code-note' }, icon('note'), note.text)] : []),
          ];
        })))));
}

function drawDetail() {
  const branch = branchOf(state.selected);
  const result = resultOf(branch.name);
  $('detail').replaceChildren(
    el('header', { class: 'detail-head' },
      el('div', {}, el('h2', {}, branch.name), el('p', {}, branch.task)),
      result ? chip(result.verdict) : null),
    ...(result ? resultDetail(branch, result) : [
      el('div', { class: 'pad' },
        el('p', { class: 'muted' }, `Changes ${plural(branch.lines, 'line')} in ${plural(branch.files.length, 'file')}. Not checked yet.`),
        ...drawDiff(branch.name, (file) => !isTest(file))),
    ]),
  );
  $('detail').getAnimations?.().forEach((animation) => animation.cancel());
  $('detail').firstElementChild.classList.add('settle');
}

function resultDetail(branch, result) {
  const { title, why, next, checks } = explain(result, state.report);
  const alerts = result.findings.filter((finding) => finding.level === 'alert');
  const exact = [...new Set([result.summary, ...result.reasons.map((reason) => reason.message), ...result.findings.map((finding) => finding.message)])].filter(Boolean);

  // Show the shared file for a conflict, or the other branch's first source file otherwise.
  const partner = result.reasons.flatMap((reason) => reason.branches ?? []).find(branchOf);
  const others = partner ? diffFiles(branchOf(partner).diff).filter((file) => !isTest(file)) : [];
  const shared = others.find((file) => branch.files.includes(file.path)) ?? others[0];

  return [
    el('div', { class: `reason ${result.verdict}` },
      el('h3', {}, ...named(title)),
      el('div', { class: 'reason-columns' },
        el('div', {}, el('h4', {}, 'Why'), el('p', {}, ...named(why))),
        el('div', {}, el('h4', {}, 'What to do next'), el('ol', {}, ...next.map((step) => el('li', {}, ...named(step))))))),
    el('div', { class: 'pad' },
      el('h3', {}, 'What was checked'),
      el('ul', { class: 'checks' }, ...checks.map((check) =>
        el('li', { class: check.state }, icon(CHECK_ICONS[check.state]),
          el('span', {}, el('span', { class: 'hidden' }, `${CHECK_WORDS[check.state]}: `), ...named(check.label)),
          el('span', { class: 'muted' }, ...named(check.note))))),
      el('h3', {}, 'What happened in this example'),
      el('p', { class: 'story' }, branch.plainWords),
      ...drawDiff(branch.name, (file) => !isTest(file) || alerts.length > 0),
      ...(shared ? drawDiff(partner, (file) => file.path === shared.path) : []),
      el('p', { class: 'small muted' }, 'This story and the notes in the code were written by hand for the demo. Everything above them comes from the check.'),
      el('details', {}, el('summary', {}, 'Exact messages from DEYRON'), el('ul', {}, ...exact.map((message) => el('li', {}, message))))),
  ];
}

/* Running the check */

function say(headline, status) {
  $('headline').textContent = headline;
  $('status').textContent = status;
}

function handle(message) {
  if (message.type === 'error') throw new Error(message.message);
  if (message.type === 'report') return finish(message.report);
  const { event } = message;
  if (event.type === 'phase') {
    const stage = STAGES.findIndex((item) => item.phases.includes(event.phase));
    if (stage !== state.stage) goTo(stage);
    say(STAGES[stage].title, STAGES[stage].text);
    drawRows();
  } else if (state.stage === 2 && branchOf(event.label)) {
    state.alone.set(event.label, event.type === 'run-started' ? 'running' : event.outcome);
    drawRows();
    drawStages();
  }
}

function finish(report) {
  state.report = report;
  goTo(STAGES.length);
  const total = report.branches.length;
  const count = (verdict) => report.branches.filter((branch) => branch.verdict === verdict).length;
  const passed = report.branches.filter((branch) => branch.outcome === 'passed').length;
  const rest = [
    count('blocked') ? `${count('blocked')} ${count('blocked') === 1 ? 'is' : 'are'} blocked` : '',
    count('needs-decision') ? `${count('needs-decision')} ${count('needs-decision') === 1 ? 'needs' : 'need'} your decision` : '',
    count('unverified') ? `${count('unverified')} could not be verified` : '',
  ].filter(Boolean);
  say(`${count('checked')} of ${total} branches ${count('checked') === 1 ? 'is' : 'are'} ready to review`,
    `${passed === total ? `All ${total}` : `${passed} of ${total}`} passed their own tests.${rest.length ? ` ${passed === total ? 'Even so, ' : ''}${list(rest)}.` : ''} Select a branch to see why.`);
  $('list-title').textContent = 'What to do next';
  $('list-note').textContent = 'Sorted by what needs you';
  $('combined').textContent =
    `${report.planSummary}: ${list(report.order)}. ${report.runs} test runs in ${(report.durationMs / 1000).toFixed(0)} seconds. Your own files and branches were not changed.`;
  $('not-checked').replaceChildren(...report.notChecked.map((text) => el('li', {}, text)));
  $('after').hidden = false;
  const story = report.branches.find((branch) => branch.failedTogether.length) ?? report.branches.find((branch) => branch.verdict === 'blocked') ?? report.branches[0];
  state.selected = story.name;
  drawRows();
  drawDetail();
}

function reset(stage) {
  Object.assign(state, { report: null, stage });
  state.alone.clear();
  $('list-title').textContent = 'Branches';
  $('list-note').textContent = 'Select one to see what it changed';
  $('after').hidden = true;
  drawStages();
  drawRows();
  drawDetail();
}

async function start(play) {
  $('check').disabled = $('replay').disabled = true;
  $('problem').hidden = true;
  $('intro').classList.add('compact');
  $('picture').hidden = $('audience').hidden = true;
  say('Starting the check', 'This takes a few seconds.');
  reset(0);
  try {
    await play();
    if (!state.report) throw new Error('The run ended early');
  } catch (error) {
    reset(-1);
    say('The check did not finish', recording ? 'Try again, or play the recorded run.' : 'Try again.');
    $('problem').textContent = `${error.message}.`;
    $('problem').hidden = false;
  }
  $('check').disabled = $('replay').disabled = false;
  $('check').lastElementChild.textContent = live ? 'Check again' : 'Play again';
}

async function runLive() {
  mode('Live run on a sample shop. Its branches were staged for this demo.');
  const response = await fetch('/api/check', { method: 'POST' });
  if (!response.ok) throw new Error((await response.json()).error);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const lines = (text + value).split('\n');
    text = lines.pop();
    for (const line of lines) handle(JSON.parse(line));
  }
}

/** Replays a saved run at its original speed. */
async function runRecording() {
  const day = new Date(recording.recordedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  mode(`Recording of a real run on ${day}. Its branches were staged for this demo.`);
  const started = performance.now();
  for (const message of recording.messages) {
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, message.at - (performance.now() - started))));
    handle(message);
  }
}

function mode(text) {
  $('mode').textContent = text;
}

async function open() {
  // A demo started before an update keeps its old server until it is restarted.
  const outdated = 'the demo was updated. Close the demo window and start it again';
  try {
    if (!window.DEYRON) throw new Error(outdated);
    $('guide').replaceChildren(...Object.entries(STATUSES).map(([verdict, { meaning }]) => el('div', {}, el('dt', {}, chip(verdict)), el('dd', {}, meaning))));
    state.sample = live ? await (await fetch('/api/sample')).json() : recording.sample;
    if (!state.sample.branches[0].notes) throw new Error(outdated);
    state.selected = state.sample.branches[0].name;
    reset(-1);
  } catch (error) {
    $('problem').textContent = `The sample project could not be loaded: ${error.message}.`;
    $('problem').hidden = false;
    return;
  }
  $('check').disabled = false;
  $('check').addEventListener('click', () => start(live ? runLive : runRecording));
  if (live && recording) {
    $('replay').hidden = false;
    $('replay').addEventListener('click', () => start(runRecording));
  }
}

open();
