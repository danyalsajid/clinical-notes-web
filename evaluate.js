// evaluate.js — scores the system on a fixed set of test questions.
// Usage: node evaluate.js
//
// Measures three things SEPARATELY:
//   1. Retrieval:  did the top 5 results contain the line with the answer?
//   2. Isolation:  did every result belong to the right patient? (privacy)
//   3. Answers:    did the AI's answer contain the right fact (or say "not found")?
//   4. Citations:  did the answer cite the line where the fact really is?
//   Strict = right fact + right citation + no wrong "not found".
// Plus a summary of the hallucination checker results from notes/*.check.json.

import fs from 'fs';
import { pool } from './db.js';
import { retrieve, answer, MODEL, TOP_K } from './rag.js';

const tests = JSON.parse(fs.readFileSync('eval-set.json', 'utf8'));

// A chunk holds a line AND the line before it, so the evidence for line L
// can appear in the chunk for line L or the chunk for line L + 1.
function containsEvidence(row, evidence) {
  return evidence.some(e => row.consult_id === e.consult && (row.line_no === e.line || row.line_no === e.line + 1));
}

const lower = text => text.toLowerCase();
const results = [];

// Map each consultation date to its consultation, e.g. "2026-10-14" -> "consult-001",
// so a citation like "(2026-10-14, line 16)" can be checked against the evidence.
const { rows: consults } = await pool.query('SELECT DISTINCT consult_id, consult_date FROM transcript_chunks');
const dateToConsult = Object.fromEntries(consults.map(c => [c.consult_date, c.consult_id]));

// Find every citation in an answer: "(2026-10-14, line 16)" -> { consult: "consult-001", line: 16 }
function findCitations(reply) {
  return [...reply.matchAll(/\((\d{4}-\d{2}-\d{2}),\s*line\s*(\d+)\)/g)]
    .map(m => ({ consult: dateToConsult[m[1]], line: Number(m[2]) }));
}

for (const t of tests) {
  const rows = await retrieve(t.patient, t.question);
  const reply = await answer(t.question, rows);

  // 1. Retrieval (only for questions that have an answer in the records)
  const retrievalHit = t.evidence ? rows.some(r => containsEvidence(r, t.evidence)) : null;

  // 2. Isolation: every returned chunk must belong to the patient we asked about
  const isolated = rows.every(r => r.patient_id === t.patient);

  // 3. Answer correctness
  let answerOk;
  if (t.expectNotFound) {
    answerOk = lower(reply).includes('not found');
  } else {
    answerOk = t.answerContains.some(word => lower(reply).includes(lower(word)));
  }
  if (t.answerMustNotContain?.some(word => lower(reply).includes(lower(word)))) answerOk = false;

  // Wrong "not found": the question HAS an answer, but the reply says "not found" (alone or alongside a fact)
  const contradiction = !t.expectNotFound && lower(reply).includes('not found');

  // 4. Citation accuracy: at least one citation must point at the real evidence line
  //    (line L, or L + 1 because each chunk also contains the line before it)
  const citationOk = t.evidence
    ? findCitations(reply).some(c => containsEvidence({ consult_id: c.consult, line_no: c.line }, t.evidence))
    : null;

  // Strict: everything right at once
  const strictOk = t.expectNotFound ? answerOk : answerOk && citationOk && !contradiction;

  results.push({ ...t, retrievalHit, isolated, answerOk, citationOk, contradiction, strictOk, reply });

  const mark = ok => (ok === null ? ' - ' : ok ? ' ✅' : ' ❌');
  console.log(`\n${t.patient} | ${t.question}`);
  console.log(`  retrieval:${mark(retrievalHit)}  isolation:${mark(isolated)}  answer:${mark(answerOk)}  citation:${mark(citationOk)}  strict:${mark(strictOk)}${contradiction ? '  (said "not found" but the answer exists)' : ''}`);
  console.log(`  A: ${reply.replace(/\n/g, ' ')}`);
}

await pool.end();

// ---------- Summary ----------
const percent = (n, d) => (d === 0 ? 'n/a' : `${n}/${d} (${Math.round((100 * n) / d)}%)`);
const withEvidence = results.filter(r => r.retrievalHit !== null);
const notFoundTests = results.filter(r => r.expectNotFound);
const answerable = results.filter(r => !r.expectNotFound);

console.log('\n' + '='.repeat(60));
console.log(`EVALUATION SUMMARY  (model: ${MODEL}, top ${TOP_K})`);
console.log('='.repeat(60));
console.log(`Retrieval hit rate:      ${percent(withEvidence.filter(r => r.retrievalHit).length, withEvidence.length)}`);
console.log(`Patient isolation:       ${percent(results.filter(r => r.isolated).length, results.length)}`);
console.log(`Answer accuracy:         ${percent(answerable.filter(r => r.answerOk).length, answerable.length)}  (keyword only)`);
console.log(`Citation accuracy:       ${percent(answerable.filter(r => r.citationOk).length, answerable.length)}`);
console.log(`Wrongly said "not found": ${answerable.filter(r => r.contradiction).length}`);
console.log(`STRICT answer accuracy:  ${percent(answerable.filter(r => r.strictOk).length, answerable.length)}  (fact + citation + no wrong "not found")`);
console.log(`"Not found" handled:     ${percent(notFoundTests.filter(r => r.answerOk).length, notFoundTests.length)}`);

// Hallucination checker results, if check-note.js has been run on any notes
const checkFiles = fs.existsSync('notes') ? fs.readdirSync('notes').filter(f => f.endsWith('.check.json')) : [];
if (checkFiles.length > 0) {
  const total = { '✅': 0, '⚠️': 0, '❌': 0 };
  for (const f of checkFiles) {
    const { tally } = JSON.parse(fs.readFileSync(`notes/${f}`, 'utf8'));
    for (const k of Object.keys(total)) total[k] += tally?.[k] || 0;
  }
  const points = total['✅'] + total['⚠️'] + total['❌'];
  console.log(`Note points supported:   ${percent(total['✅'], points)}  (from ${checkFiles.length} checked notes, ⚠️ ${total['⚠️']}, ❌ ${total['❌']})`);
}

// Save with a timestamp, so runs can be compared (e.g. 1b vs 3b, before vs after a change)
fs.mkdirSync('eval-results', { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.writeFileSync(`eval-results/${stamp}.json`, JSON.stringify({ model: MODEL, topK: TOP_K, results }, null, 2));
console.log(`\nSaved details to eval-results/${stamp}.json`);
