'use strict';

// The rule from the Phase 0 plan, fixed before any interview.
const TARGET = 5;
const SAMPLE = 10;
const REGULAR = ['Daily', 'Weekly'];

/** [key, label, choices or 'text' or 'long'] in the order of docs/interview-script.md. */
const GROUPS = [
  ['About them', [
    ['date', 'Date', 'date'],
    ['role', 'Kind of work', 'text'],
    ['team', 'Works', ['Alone', 'In a team of 2 to 10', 'In a larger team']],
    ['agents', 'Uses AI agents', ['Daily', 'Weekly', 'Less often', 'Never']],
    ['branches', 'Agent branches open at once', ['None', '1', '2 or 3', '4 or more']],
    ['knows', 'Knows you personally', ['No', 'Yes']],
  ]],
  ['Before the demo', [
    ['today', 'How they decide what to merge today', 'long'],
    ['difficult', 'What is difficult, in their words', 'long'],
    ['incident', 'Last time something went wrong, and what it cost', 'long'],
    ['problem', 'Described this problem before seeing the demo', ['Yes', 'Partly', 'No']],
  ]],
  ['After the demo', [
    ['words', 'What it does, in their words', 'long'],
    ['understood', 'Did they understand it?', ['Yes', 'Partly', 'No']],
    ['frequency', 'How often they would use it (first answer)', ['Daily', 'Weekly', 'Monthly', 'Less often', 'Never', 'Not sure']],
    ['why', 'Why', 'long'],
    ['blockers', 'What would stop them', 'long'],
    ['unclear', 'What was unclear', 'long'],
    ['trial', 'Trying it on their own project', ['Tried it', 'Agreed on a day', 'Said maybe', 'Declined', 'Not asked']],
    ['themes', 'Themes, separated by commas', 'text'],
  ]],
];
const FIELDS = GROUPS.flatMap(([, fields]) => fields);

const $ = (id) => document.getElementById(id);
let interviews = [];
let editing = null;
let before = '';

function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

function problem(text) {
  $('problem').textContent = text;
  $('problem').hidden = !text;
}

async function call(path, options) {
  const response = await fetch(path, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

function buildForm() {
  $('fields').replaceChildren(...GROUPS.map(([title, fields]) =>
    el('fieldset', {}, el('legend', {}, title), ...fields.map(([key, label, kind]) => {
      const id = `field-${key}`;
      const input = Array.isArray(kind)
        ? el('select', { id, name: key }, el('option', { value: '' }, 'Not answered'), ...kind.map((choice) => el('option', {}, choice)))
        : kind === 'long' ? el('textarea', { id, name: key, rows: '3' }) : el('input', { id, name: key, type: kind, autocomplete: 'off' });
      return el('div', { class: kind === 'long' ? 'field wide' : 'field' }, el('label', { for: id }, label), input);
    }))));
}

const readForm = () => Object.fromEntries(FIELDS.map(([key]) => [key, $(`field-${key}`).value.trim()]));
const isDirty = () => !$('form').hidden && JSON.stringify(readForm()) !== before;

function today() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function openForm(interview) {
  if (isDirty() && !confirm('Discard the changes you have not saved?')) return;
  editing = interview ?? null;
  for (const [key] of FIELDS) $(`field-${key}`).value = interview?.[key] ?? '';
  if (!interview) $('field-date').value = today();
  before = JSON.stringify(readForm());
  $('form-title').textContent = interview ? `Developer ${interview.number}` : 'New interview';
  $('delete').hidden = !interview;
  $('saved').textContent = '';
  problem('');
  $('form').hidden = false;
  $('form').scrollIntoView({ block: 'start' });
  $('field-date').focus({ preventScroll: true });
}

function closeForm() {
  $('form').hidden = true;
  editing = null;
  $('add').focus();
}

/** An interview counts once question 12 has an answer. Only the first ten count toward the rule. */
const finished = () => interviews.filter((item) => item.frequency).sort((a, b) => Number(a.number) - Number(b.number));

function draw() {
  const done = finished();
  const counted = done.slice(0, SAMPLE);
  const regular = counted.filter((item) => REGULAR.includes(item.frequency)).length;
  const unknown = SAMPLE - counted.length;
  const verdict = regular >= TARGET ? 'Met' : regular + unknown < TARGET ? 'Not met' : 'Not decided yet';
  const tile = (label, value, note) => el('div', {}, el('span', { class: 'small muted' }, label), el('strong', {}, value), el('span', { class: 'small muted' }, note));
  $('summary').replaceChildren(
    tile('Interviews finished', `${counted.length} of ${SAMPLE}`, done.length > SAMPLE ? `${done.length - SAMPLE} more do not count toward the rule` : 'Counted once "how often" is answered'),
    tile('Would use it daily or weekly', `${regular} of ${counted.length}`, `The rule needs ${TARGET} of the first ${SAMPLE}`),
    tile('Phase 0 rule', verdict, 'Set before the first interview'),
  );

  const tally = (title, key) => {
    const choices = FIELDS.find(([name]) => name === key)[2];
    return el('div', {}, el('h3', {}, title), el('dl', {}, ...choices.flatMap((choice) =>
      [el('dt', {}, choice), el('dd', {}, String(counted.filter((item) => item[key] === choice).length))])));
  };
  const themes = new Map();
  for (const item of counted) {
    for (const theme of new Set((item.themes ?? '').toLowerCase().split(',').map((text) => text.trim()).filter(Boolean))) {
      themes.set(theme, (themes.get(theme) ?? 0) + 1);
    }
  }
  const top = [...themes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8);
  $('tallies').replaceChildren(
    tally('Had the problem already', 'problem'), tally('Understood the demo', 'understood'), tally('Trying it themselves', 'trial'),
    el('div', {}, el('h3', {}, 'Common themes'), top.length
      ? el('dl', {}, ...top.flatMap(([theme, count]) => [el('dt', {}, theme), el('dd', {}, String(count))]))
      : el('p', { class: 'small muted' }, 'None yet')),
  );
  $('tallies').hidden = !counted.length;

  $('export').disabled = !interviews.length;
  if (!interviews.length) {
    $('list').replaceChildren(el('p', { class: 'empty' }, 'No interviews yet. Add the first one after you have spoken to someone.'));
    return;
  }
  const rows = [...interviews].sort((a, b) => Number(a.number) - Number(b.number)).map((item) => {
    const edit = el('button', { class: 'btn', type: 'button', 'aria-label': `Open developer ${item.number}` }, 'Open');
    edit.addEventListener('click', () => openForm(item));
    return el('tr', {}, el('th', { scope: 'row' }, `Developer ${item.number}`),
      ...['date', 'role', 'problem', 'understood', 'frequency', 'trial'].map((key) => el('td', {}, item[key] || 'Not answered')), el('td', {}, edit));
  });
  $('list').replaceChildren(el('table', { class: 'list' },
    el('thead', {}, el('tr', {}, ...['Who', 'Date', 'Kind of work', 'Had the problem', 'Understood', 'Would use', 'Trying it', 'Notes'].map((text) => el('th', { scope: 'col' }, text)))),
    el('tbody', {}, ...rows)));
}

async function save(event) {
  event.preventDefault();
  const number = editing?.number ?? String(Math.max(0, ...interviews.map((item) => Number(item.number))) + 1);
  const interview = { id: editing?.id ?? crypto.randomUUID(), number, ...readForm() };
  try {
    interviews = await call('/api/feedback', { method: 'PUT', body: JSON.stringify(interview) });
    problem('');
    closeForm();
    draw();
    $('saved').textContent = `Developer ${number} saved.`;
  } catch (error) {
    problem(`Not saved: ${error.message}. Your answers are still in the form.`);
    $('problem').scrollIntoView({ block: 'center' });
  }
}

async function remove() {
  if (!confirm(`Delete developer ${editing.number}? This cannot be undone.`)) return;
  try {
    const { number } = editing;
    interviews = await call(`/api/feedback/${editing.id}`, { method: 'DELETE' });
    closeForm();
    draw();
    $('saved').textContent = `Developer ${number} deleted.`;
  } catch (error) {
    problem(`Not deleted: ${error.message}`);
  }
}

function exportCsv() {
  // Excel would run text that starts with these characters as a formula.
  const safe = (text) => `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
  const rows = [['Developer', ...FIELDS.map(([, label]) => label)], ...interviews.map((item) => [item.number, ...FIELDS.map(([key]) => item[key] ?? '')])];
  const link = el('a', { download: `deyron-interviews-${today()}.csv` });
  link.href = URL.createObjectURL(new Blob(['\ufeff', rows.map((row) => row.map(safe).join(',')).join('\r\n')], { type: 'text/csv' }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function open() {
  buildForm();
  $('add').addEventListener('click', () => openForm());
  $('cancel').addEventListener('click', () => { if (!isDirty() || confirm('Discard the changes you have not saved?')) closeForm(); });
  $('delete').addEventListener('click', remove);
  $('export').addEventListener('click', exportCsv);
  $('form').addEventListener('submit', save);
  window.addEventListener('beforeunload', (event) => { if (isDirty()) event.preventDefault(); });
  try {
    if (location.protocol === 'file:') throw new Error('Start the demo first, then open this page from the address it prints');
    interviews = await call('/api/feedback');
    draw();
  } catch (error) {
    $('add').disabled = $('export').disabled = true;
    for (const id of ['summary', 'tallies', 'list']) $(id).hidden = true;
    problem(`Interview notes could not be opened. ${error.message}.`);
  }
}

open();
