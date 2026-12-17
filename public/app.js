// app.js — the web page's front end. Runs in the browser.
// It talks to server.js using fetch(), and builds the page from the JSON it gets back.

const $ = id => document.getElementById(id);

// Small helper to create an element with text. Using textContent (not innerHTML)
// means text from the AI can never be run as code in the page (prevents XSS attacks).
function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

// ---------- 1. Load the list of consultations ----------
async function loadConsults() {
  const consults = await (await fetch('/api/consults')).json();
  const list = $('consults');
  list.textContent = '';
  list.className = '';
  if (consults.length === 0) list.append(el('p', 'No notes yet. Run generate-note.js first.', 'muted'));

  for (const c of consults) {
    const item = el('div', `${c.patientId} · ${c.date}`, 'consult');
    item.append(el('small', c.type));
    item.onclick = () => {
      document.querySelectorAll('.consult').forEach(x => x.classList.remove('active'));
      item.classList.add('active');
      loadConsult(c.id);
    };
    list.append(item);
  }
}

// ---------- 2. Show one consultation's note and transcript ----------
async function loadConsult(id) {
  const data = await (await fetch(`/api/consults/${id}`)).json();

  // Pre-fill the "Ask" box with this patient
  document.querySelector('#ask-form [name=patientId]').value = data.meta.PATIENT_ID;

  // Transcript: one row per line, with its number
  const transcript = $('transcript');
  transcript.textContent = '';
  transcript.className = 'transcript';
  for (const u of data.transcript) {
    const row = el('div', undefined, 'line');
    row.id = `line-${u.id}`;
    row.append(el('b', u.id), `${u.speaker}: ${u.text}`);
    transcript.append(row);
  }

  // Checker summary, if check-note.js has been run
  $('tally').textContent = data.tally
    ? `✅ ${data.tally['✅']}  ⚠️ ${data.tally['⚠️']}  ❌ ${data.tally['❌']}`
    : '(not checked yet)';

  // Note: each point is clickable and shows the checker's verdict if there is one
  const note = $('note');
  note.textContent = '';
  note.className = '';
  for (const section of ['subjective', 'objective', 'assessment', 'plan']) {
    note.append(el('h3', section));
    const points = data.note[section] || [];
    if (points.length === 0) note.append(el('div', '(nothing recorded)', 'muted'));

    for (const p of points) {
      const item = el('div', `${p.status ? p.status + ' ' : ''}${p.text}`, 'point');
      item.append(el('small', `lines ${p.sources.join(', ') || '–'}${p.reason ? ' · ' + p.reason : ''}`));
      item.onclick = () => showSources(item, p.sources);
      note.append(item);
    }
  }
}

// ---------- 3. Clicking a note point highlights its source lines ----------
function showSources(item, sources) {
  document.querySelectorAll('.point').forEach(x => x.classList.remove('active'));
  document.querySelectorAll('.line').forEach(x => x.classList.remove('highlight'));
  item.classList.add('active');

  for (const n of sources) $(`line-${n}`)?.classList.add('highlight');
  $(`line-${sources[0]}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// ---------- 4. Ask about this patient ----------
$('ask-form').onsubmit = async event => {
  event.preventDefault(); // stop the browser reloading the page
  const form = new FormData(event.target);
  const box = $('answer');
  box.textContent = '';
  box.append(el('p', 'Thinking…', 'muted'));

  const response = await fetch('/api/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ patientId: form.get('patientId').trim(), question: form.get('question') })
  });
  const data = await response.json();

  box.textContent = '';
  if (!response.ok) return box.append(el('p', data.error, 'answer'));

  box.append(el('div', data.answer, 'answer'));
  box.append(el('h3', 'Records it used'));
  for (const r of data.records) {
    box.append(el('div', `[${r.date}, line ${r.line}] score ${r.score.toFixed(2)}: ${r.text.replace(/\n/g, ' | ')}`, 'record'));
  }
};

loadConsults();
