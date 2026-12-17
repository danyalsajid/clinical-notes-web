// ask.js — "Ask about this patient".
// Usage: node ask.js P001 "Has this patient had a cough before?"

import { pool } from './db.js';
import { retrieve, answer } from './rag.js';

const [patientId, ...words] = process.argv.slice(2);
const question = words.join(' ');
if (!patientId || !question) {
  console.log('Usage: node ask.js P001 "Has this patient had a cough before?"');
  process.exit(1);
}

const rows = await retrieve(patientId, question);
await pool.end();

if (rows.length === 0) {
  console.log(`No records found for patient ${patientId}.`);
  process.exit(0);
}

console.log(`\nTop ${rows.length} matches for ${patientId}:`);
for (const r of rows) {
  console.log(`  [${r.consult_date}, line ${r.line_no}] score ${Number(r.similarity).toFixed(2)}: ${r.chunk_text.replace(/\n/g, ' | ')}`);
}

console.log(`\nQ: ${question}`);
console.log(`A: ${await answer(question, rows)}\n`);
