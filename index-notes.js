// index-notes.js — loads every pseudonymised transcript into PostgreSQL.
// Usage: node index-notes.js
//
// Reads notes/*.json (made by generate-note.js), so it only ever stores
// pseudonymised text, never the raw transcripts.

import fs from 'fs';
import path from 'path';
import { pool, setup, toVector } from './db.js';
import { embed } from './embeddings.js';

await setup();

const files = fs.readdirSync('notes').filter(f => f.endsWith('.json') && !f.endsWith('.check.json'));

for (const file of files) {
  const { meta, transcript } = JSON.parse(fs.readFileSync(path.join('notes', file), 'utf8'));
  if (!transcript) {
    console.log(`Skipping ${file}: no saved transcript (re-run generate-note.js for it)`);
    continue;
  }

  const consultId = path.basename(file, '.json');

  // Remove old rows for this consultation, so running the script twice doesn't duplicate data
  await pool.query('DELETE FROM transcript_chunks WHERE consult_id = $1', [consultId]);

  for (let i = 0; i < transcript.length; i++) {
    const line = transcript[i];
    const previous = transcript[i - 1];

    // Chunk = previous line + this line, so an answer like "No, never." keeps its question
    const chunk = (previous ? `${previous.speaker}: ${previous.text}\n` : '') + `${line.speaker}: ${line.text}`;

    await pool.query(
      `INSERT INTO transcript_chunks (patient_id, consult_id, consult_date, line_no, chunk_text, embedding)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [meta.PATIENT_ID, consultId, meta.DATE, line.id, chunk, toVector(await embed(chunk))]
    );
  }
  console.log(`Indexed ${transcript.length} chunks from ${consultId} (patient ${meta.PATIENT_ID})`);
}

await pool.end();
