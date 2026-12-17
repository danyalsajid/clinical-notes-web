// rag.js — the two halves of "Ask about this patient", shared by ask.js and evaluate.js.
import ollama from './ollama-client.js';
import { pool, toVector } from './db.js';
import { embed } from './embeddings.js';
import { GoogleGenAI } from '@google/genai';

// Which AI writes the answers:
//   - GEMINI_API_KEY set (e.g. on Cloud Run) -> Google's Gemini API
//   - otherwise                              -> Ollama on this computer, as before
const gemini = process.env.GEMINI_API_KEY ? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }) : null;
// GEMINI_MODEL lets you switch Gemini models without changing code (Google retires old ones).
export const MODEL = gemini ? (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite') : 'llama3.2:1b';
export const TOP_K = 5;

// ---------- Retrieve: the closest chunks, ONLY from this patient ----------
export async function retrieve(patientId, question, k = TOP_K) {
  const { rows } = await pool.query(
    `SELECT patient_id, consult_id, consult_date, line_no, chunk_text,
            1 - (embedding <=> $1) AS similarity      -- <=> is cosine distance
     FROM transcript_chunks
     WHERE patient_id = $2                            -- the privacy filter
     ORDER BY embedding <=> $1                        -- closest first
     LIMIT $3`,
    [toVector(await embed(question)), patientId, k]
  );
  return rows;
}

// ---------- Generate: answer using only the retrieved chunks ----------
export async function answer(question, rows) {
  if (rows.length === 0) return "Not found in this patient's records.";

  // Give the AI the records in date order (oldest first), so timelines make sense
  const records = [...rows]
    .sort((a, b) => a.consult_date.localeCompare(b.consult_date) || a.line_no - b.line_no)
    .map(r => `(${r.consult_date}, line ${r.line_no})\n${r.chunk_text}`)
    .join('\n\n');

  const instructions = `You answer a clinician's question using ONLY the patient records provided.
- If the records don't contain the answer, say "Not found in this patient's records."
- After each fact, cite where it came from, like (2026-10-14, line 5).
- Records are in date order, oldest first. Pay attention to dates for questions about "before", "first" or "since".
- Placeholders like [PERSON_1] hide personal details. Leave them as they are.
- Be brief: one or two sentences. Do not repeat the records.`;
  const prompt = `Records:\n${records}\n\nQuestion: ${question}`;

  if (gemini) {
    const response = await gemini.models.generateContent({
      model: MODEL,
      contents: prompt,
      config: { systemInstruction: instructions, temperature: 0, maxOutputTokens: 300 }
    });
    return (response.text || '').trim();
  }

  const response = await ollama.chat({
    model: MODEL,
    options: { temperature: 0, num_predict: 300 },
    messages: [
      { role: 'system', content: instructions },
      { role: 'user', content: prompt }
    ]
  });
  return response.message.content.trim();
}
