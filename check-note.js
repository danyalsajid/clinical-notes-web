// check-note.js — the hallucination checker
// Checks every point in a generated note against the transcript lines it cites.
// Usage: node check-note.js notes/consult-002.json
//
// Two simple checks for each point:
//   1. MEANING: is the point similar in meaning to its cited lines? (embeddings, like our RAG app)
//   2. NUMBERS: does every number in the point (doses, days, temperatures) appear in those lines?

import fs from 'fs';
import { pipeline } from '@huggingface/transformers';

// Similarity thresholds — starting values. Tune them by looking at real scores!
const SUPPORTED = 0.35; // at or above: ✅ supported
const WEAK = 0.20;      // between WEAK and SUPPORTED: ⚠️ check by hand; below: ❌

const SECTIONS = ['subjective', 'objective', 'assessment', 'plan'];

// ---------- Embeddings (same as the RAG app) ----------
const embedder = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2');
async function embed(text) {
  const out = await embedder(text, { pooling: 'mean', normalize: true });
  return Array.from(out.data);
}
const similarity = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);

// ---------- Numbers ----------
// Pull out the numbers in a piece of text: "three days" -> 3, "38.3 degrees" -> 38.3
const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
function findNumbers(text) {
  const clean = text.replace(/\[[A-Z_]+_\d+\]/g, ''); // ignore placeholders like [PERSON_1]
  const digits = (clean.match(/\d+(\.\d+)?/g) || []).map(Number);
  const words = (clean.toLowerCase().match(/\b[a-z]+\b/g) || []).filter(w => WORDS[w]).map(w => WORDS[w]);
  return [...digits, ...words];
}

// ---------- Check one point ----------
function checkPoint(item, lineVectors, pointVector, transcript) {
  if (item.sources.length === 0) {
    return { status: '❌', reason: 'no source lines given' };
  }

  // 1. Meaning: best similarity between the point and any of its cited lines
  const score = Math.max(...item.sources.map(id => similarity(pointVector, lineVectors[id])));

  // Is there a much better matching line somewhere else? (a wrong citation)
  let bestId = null, bestScore = -1;
  for (const u of transcript) {
    const s = similarity(pointVector, lineVectors[u.id]);
    if (s > bestScore) { bestScore = s; bestId = u.id; }
  }
  const hint = !item.sources.includes(bestId) && bestScore >= SUPPORTED && bestScore - score > 0.15
    ? ` (better match: line ${bestId})` : '';

  // 2. Numbers: every number in the point must appear in the cited lines
  const sourceText = item.sources.map(id => transcript[id - 1].text).join(' ');
  const sourceNumbers = findNumbers(sourceText);
  const missing = findNumbers(item.text).filter(n => !sourceNumbers.includes(n));
  if (missing.length > 0) {
    return { status: '❌', score, reason: `number ${missing.join(', ')} not in cited lines${hint}` };
  }

  if (score >= SUPPORTED) return { status: '✅', score, reason: 'supported' };
  if (score >= WEAK)      return { status: '⚠️', score, reason: `weak match, check by hand${hint}` };
  return { status: '❌', score, reason: `not supported by cited lines${hint}` };
}

// ---------- Run it ----------
const file = process.argv[2];
if (!file) {
  console.log('Usage: node check-note.js notes/consult-002.json');
  process.exit(1);
}

const { meta, transcript, note } = JSON.parse(fs.readFileSync(file, 'utf8'));
if (!transcript) {
  console.log('This note has no saved transcript. Re-run generate-note.js to create it again.');
  process.exit(1);
}

// Embed every transcript line once, stored by line number
const lineVectors = {};
for (const u of transcript) lineVectors[u.id] = await embed(u.text);

console.log(`\nCHECKING NOTE: ${meta.PATIENT_ID} | ${meta.DATE}`);
console.log('='.repeat(60));

const tally = { '✅': 0, '⚠️': 0, '❌': 0 };
const results = {};

for (const section of SECTIONS) {
  console.log(`\n${section.toUpperCase()}`);
  results[section] = [];
  if (note[section].length === 0) console.log('  (nothing recorded)');
  for (const item of note[section]) {
    const result = checkPoint(item, lineVectors, await embed(item.text), transcript);
    tally[result.status]++;
    results[section].push({ ...item, ...result });

    const scoreText = result.score !== undefined ? ` [score ${result.score.toFixed(2)}]` : '';
    console.log(`  ${result.status} ${item.text}`);
    console.log(`       lines ${item.sources.join(', ') || '-'}${scoreText}: ${result.reason}`);
  }
}

console.log(`\nSUMMARY: ✅ ${tally['✅']} supported   ⚠️ ${tally['⚠️']} to check   ❌ ${tally['❌']} not supported\n`);

const outFile = file.replace(/\.json$/, '.check.json');
fs.writeFileSync(outFile, JSON.stringify({ meta, results, tally }, null, 2));
console.log(`Saved results to ${outFile}`);
