'use strict';

// Opened from a file, the page replays a saved run. Served by demo/server.ts, it runs the real check.
const live = location.protocol !== 'file:';
const recording = window.DEYRON_RECORDING;
const LABELS = { checked: 'Ready to review', 'needs-decision': 'Your call', blocked: 'Blocked', unverified: 'Not verified' };
const NUMBERS = ['None', 'One', 'Two', 'Three', 'Four', 'Five'];

const $ = (id) => document.getElementById(id);
const state = { sample: null, selected: null, report: null, alone: new Map(), phase: 'start' };

/** Builds an element. Text is always set as text, never as HTML. */
function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children.filter((child) => child !== null));
  return node;
}

const resultOf = (name) => state.report?.branches.find((branch) => branch.name === name);

function drawRows() {
  $('rows').replaceChildren(
    ...state.sample.branches.map((branch) => {
      const button = el('button', { type: 'button', class: 'pick', 'aria-pressed': String(state.selected === branch.name) },
        el('strong', {}, branch.name), el('span', {}, branch.task));
      const row = el('tr', { 'data-name': branch.name }, el('td', {}, button), el('td', {}), el('td', {}));
      row.addEventListener('click', () => {
        select(branch.name);
        // On a narrow screen the details are below the table.
        const { top } = $('detail').getBoundingClientRect();
        if (top > innerHeight * 0.7) $('detail').scrollIntoView({ block: 'start' });
      });
      return row;
    }),
  );
  state.sample.branches.forEach((branch) => { drawAlone(branch.name); drawTogether(branch.name); });
  markSelected();
}

const cell = (name, index) => $('rows').querySelector(`[data-name="${name}"]`)?.children[index];

function drawAlone(name) {
  const result = state.alone.get(name);
  const tests = resultOf(name)?.tests;
  const texts = { running: 'Running', passed: tests ? `${tests} passed` : 'Passed', failed: 'Failed', unstable: 'Passed on second try' };
  const style = { running: 'working', passed: 'pass settle' }[result] ?? (result ? 'fail settle' : 'muted');
  cell(name, 1)?.replaceChildren(el('span', { class: style }, result ? (texts[result] ?? 'Did not finish') : 'Not run'));
}

function drawTogether(name) {
  const result = resultOf(name);
  const content = result
    ? el('span', { class: `chip settle ${result.verdict}` }, LABELS[result.verdict])
    : el('span', { class: state.phase === 'together' ? 'working' : 'muted' }, state.phase === 'together' ? 'Checking' : 'Not run');
  cell(name, 2)?.replaceChildren(content);
}

function markSelected() {
  for (const row of $('rows').children) {
    const selected = row.dataset.name === state.selected;
    row.classList.toggle('selected', selected);
    row.querySelector('button').setAttribute('aria-pressed', String(selected));
  }
}

function select(name) {
  state.selected = name;
  markSelected();
  drawDetail();
}

/** Splits a Git diff into files, keeping only the changed parts. */
function diffFiles(diff) {
  return diff.split(/^diff --git /m).slice(1).map((part) => {
    const lines = part.split('\n');
    const start = lines.findIndex((line) => line.startsWith('@@'));
    return { path: /^a\/(.+) b\//.exec(lines[0])?.[1] ?? '', lines: lines.slice(start + 1).filter((line) => line && !line.startsWith('\\')) };
  });
}

function drawDiff(name, wanted) {
  const files = diffFiles(state.sample.branches.find((branch) => branch.name === name).diff);
  return files.filter(wanted).map((file) =>
    el('figure', { class: 'diff' },
      el('figcaption', {}, `${file.path} in ${name}`),
      el('pre', { tabindex: '0', 'aria-label': `Changes to ${file.path} in ${name}` },
        el('code', {}, ...file.lines.map((line) =>
          el('span', line.startsWith('+') ? { class: 'add' } : line.startsWith('-') ? { class: 'del' } : {}, line.startsWith('@@') ? '...' : line))))));
}

function drawDetail() {
  const branch = state.sample.branches.find((item) => item.name === state.selected);
  const result = resultOf(branch.name);
  const nodes = [
    el('header', {}, el('h2', {}, branch.name), result ? el('span', { class: `chip ${result.verdict}` }, LABELS[result.verdict]) : null),
    el('p', { class: 'muted' }, branch.task),
  ];
  const isTest = (file) => file.path.startsWith('test/');
  if (!result) {
    nodes.push(el('h3', {}, 'What it changed'), ...drawDiff(branch.name, (file) => !isTest(file)));
  } else {
    const alerts = result.findings.filter((finding) => finding.level === 'alert').map((finding) => finding.message);
    const messages = [...new Set([result.summary, ...result.reasons, ...alerts])]
      // A reason repeats the summary and adds the file names.
      .filter((message, _, all) => !all.some((other) => other !== message && other.startsWith(`${message} (`)));
    nodes.push(
      el('h3', {}, 'DEYRON reported'),
      el('ul', { class: 'found' },
        ...messages.map((message) => el('li', {}, message)),
        ...result.failedTogether.map((test) => el('li', { class: 'failed' }, `Failed test: ${test}`))),
      el('h3', {}, 'In plain words, written for this demo'),
      el('p', { class: 'plain' }, branch.plainWords),
      el('h3', {}, 'The code behind it'),
    );
    const partners = result.partners.filter((name) => state.sample.branches.some((item) => item.name === name)).slice(0, 1);
    const own = diffFiles(branch.diff).map((file) => file.path);
    nodes.push(...drawDiff(branch.name, (file) => !isTest(file) || alerts.length > 0));
    for (const partner of partners) {
      // Show the shared file for a conflict, or the other branch's first source file otherwise.
      const files = diffFiles(state.sample.branches.find((item) => item.name === partner).diff).filter((file) => !isTest(file));
      const file = files.find((item) => own.includes(item.path)) ?? files[0];
      if (file) nodes.push(...drawDiff(partner, (item) => item.path === file.path));
    }
  }
  $('detail').replaceChildren(...nodes);
}

function drawPlan() {
  const { report } = state;
  const named = (verdict) => report.branches.filter((branch) => branch.verdict === verdict).map((branch) => branch.name);
  const ready = report.order.filter((name) => named('checked').includes(name));
  const steps = [
    ['checked', ready, 'Review, then merge in this order'],
    ['needs-decision', named('needs-decision'), 'Decide whether the change is what you want'],
    ['blocked', named('blocked'), 'Update after the others are merged, then check again'],
    ['unverified', named('unverified'), 'Run the check again'],
  ].filter(([, names]) => names.length);
  $('steps').replaceChildren(
    ...steps.map(([verdict, names, advice]) =>
      el('li', {}, el('span', {}, el('span', { class: `chip ${verdict}` }, LABELS[verdict])),
        el('div', {}, el('div', { class: 'mono' }, names.join(', ')), el('div', { class: 'small muted' }, advice)))),
  );
  $('combined').textContent =
    `Merged together and tested: ${report.order.join(', ')}. ${report.runs} test runs in ${(report.durationMs / 1000).toFixed(0)} seconds. Your files are not changed.`;
  $('not-checked').replaceChildren(...report.notChecked.map((text) => el('li', {}, text)));
  $('after').hidden = false;
}

function say(headline, status) {
  $('headline').textContent = headline;
  $('status').textContent = status;
}

function handle(message) {
  if (message.type === 'error') throw new Error(message.message);
  if (message.type === 'report') return finish(message.report);
  const { event } = message;
  if (event.type === 'phase' && event.phase === 'branches') say('First, each branch on its own', 'Running the project\u2019s own tests on every branch, merged with main.');
  if (event.type === 'phase' && event.phase === 'together') {
    state.phase = 'together';
    const passed = [...state.alone.values()].every((outcome) => outcome === 'passed');
    say(passed ? 'Every branch passes. Now all together.' : 'Now all together', 'Merging them in a temporary copy and running the same tests.');
    state.sample.branches.forEach((branch) => drawTogether(branch.name));
  }
  if (state.phase === 'alone' && state.sample.branches.some((branch) => branch.name === event.label)) {
    state.alone.set(event.label, event.type === 'run-started' ? 'running' : event.outcome);
    drawAlone(event.label);
  }
}

function finish(report) {
  state.report = report;
  state.phase = 'done';
  const total = report.branches.length;
  const ready = report.branches.filter((branch) => branch.verdict === 'checked').length;
  const passed = report.branches.filter((branch) => branch.outcome === 'passed').length;
  const count = `${NUMBERS[ready] ?? ready} ${ready === 1 ? 'is' : 'are'} ready to review.`;
  say(passed === total ? `All ${(NUMBERS[total] ?? String(total)).toLowerCase()} pass alone. ${count}` : `${passed} of ${total} pass alone. ${count}`,
    'Select a branch to see why.');
  state.sample.branches.forEach((branch) => { drawAlone(branch.name); drawTogether(branch.name); });
  drawPlan();
  const hidden = report.branches.find((branch) => branch.failedTogether.length) ?? report.branches.find((branch) => branch.verdict === 'blocked');
  select((hidden ?? report.branches[0]).name);
}

async function start(play) {
  $('check').disabled = $('replay').disabled = true;
  $('problem').hidden = true;
  $('after').hidden = true;
  Object.assign(state, { report: null, phase: 'alone' });
  state.alone.clear();
  say('Starting', 'Checking that main passes its own tests first.');
  drawRows();
  drawDetail();
  try {
    await play();
    if (!state.report) throw new Error('The run ended early');
  } catch (error) {
    state.phase = 'start';
    state.alone.clear();
    drawRows();
    say('The check did not finish', recording ? 'Try again, or play the recorded run.' : 'Try again.');
    $('problem').textContent = `${error.message}.`;
    $('problem').hidden = false;
  }
  $('check').disabled = $('replay').disabled = false;
  $('check').textContent = live ? 'Check again' : 'Play again';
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
  try {
    state.sample = live ? await (await fetch('/api/sample')).json() : recording.sample;
    state.selected = state.sample.branches[0].name;
    drawRows();
    drawDetail();
  } catch (error) {
    $('check').disabled = true;
    $('problem').textContent = `The sample project could not be loaded: ${error.message}`;
    $('problem').hidden = false;
    return;
  }
  $('check').addEventListener('click', () => start(live ? runLive : runRecording));
  if (live && recording) {
    $('replay').hidden = false;
    $('replay').addEventListener('click', () => start(runRecording));
  }
}

open();
