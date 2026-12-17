// Turns a consultation transcript into a structured SOAP note.
// Usage:
//   node generate-note.js transcripts/consult-001.txt
//   node generate-note.js transcripts/consult-001.txt --show-redacted   (also shows what the AI saw)

import fs from 'fs';
import path from 'path';
import ollama from './ollama-client.js';
import { pseudonymise, reidentify } from './privacy.js';

const MODEL = 'llama3.2';
const SECTIONS = ['subjective', 'objective', 'assessment', 'plan'];

// ---------- 1. Read and parse the transcript ----------
// The file has a header (PATIENT_ID, DATE, ...), a "---" line, then one line per utterance.
function parseTranscript(raw) {
  const [header, body] = raw.replace(/\r\n/g, '\n').split('\n---\n');

  const meta = {};
  for (const line of header.trim().split('\n')) {
    const colon = line.indexOf(':');
    meta[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }

  const utterances = body
    .split('\n')
    .filter(line => line.trim() !== '')
    .map((line, i) => {
      const colon = line.indexOf(':');
      return {
        id: i + 1, // line numbers start at 1
        speaker: line.slice(0, colon).trim(),
        text: line.slice(colon + 1).trim()
      };
    });

  return { meta, utterances };
}

// ---------- 2. Build the messages ----------
// The worked example goes in its OWN messages (user -> assistant), so the model
// sees it as a past conversation, not as part of the transcript it must summarise.
const RULES = `You are a clinical documentation assistant. Write a SOAP note from the consultation transcript the user sends.

Rules:
- Use ONLY information from the transcript in the user's latest message. Never invent facts, doses or findings.
- REWRITE everything as short clinical bullets. Never copy sentences word for word.
- Never include the doctor's questions. Record the patient's ANSWERS as facts (e.g. "No blood in urine").
- Include important negatives (symptoms the patient does NOT have).
- Subjective must also include: past history, regular medications, and allergies if mentioned.
- "objective" is only for things the clinician measured or observed. If none, return [].
- In the plan, always name any medication prescribed and how long it is for.
- Keep it short: at most 6 bullets per section, and never repeat a point.
- For every bullet, list the transcript line numbers it comes from in "sources".
- Placeholders like [PERSON_1] or [DATE_1] hide personal details. Leave out identity checks (name, date of birth, address, phone) entirely.
- Respond with JSON only: { "subjective": [...], "objective": [...], "assessment": [...], "plan": [...] }, each item { "text": "...", "sources": [numbers] }.`;

const EXAMPLE_TRANSCRIPT = `[1] DOCTOR: What brings you in?
[2] PATIENT: I twisted my ankle playing football yesterday. It's swollen.
[3] DOCTOR: Can you walk on it?
[4] PATIENT: Yes, but it hurts. I didn't hear a crack.
[5] DOCTOR: Any medical problems or regular medicines?
[6] PATIENT: No, nothing. No allergies either.
[7] DOCTOR: There's swelling over the outer ankle, but no bone tenderness.
[8] DOCTOR: This is a sprain. Use ice and rest, and take ibuprofen for 5 days.`;

const EXAMPLE_ANSWER = {
  subjective: [
    { text: 'Twisted ankle playing football yesterday; swelling', sources: [2] },
    { text: 'Able to weight-bear but painful; no crack heard', sources: [4] },
    { text: 'No past medical history, no regular medications, no known allergies', sources: [6] }
  ],
  objective: [{ text: 'Swelling over lateral ankle; no bony tenderness', sources: [7] }],
  assessment: [{ text: 'Ankle sprain', sources: [8] }],
  plan: [
    { text: 'Ice and rest', sources: [8] },
    { text: 'Ibuprofen for 5 days', sources: [8] }
  ]
};

function buildMessages(utterances) {
  const numbered = utterances.map(u => `[${u.id}] ${u.speaker}: ${u.text}`).join('\n');
  return [
    { role: 'system', content: RULES },                               // the rules
    { role: 'user', content: EXAMPLE_TRANSCRIPT },                    // example question...
    { role: 'assistant', content: JSON.stringify(EXAMPLE_ANSWER) },   // ...and a good answer
    { role: 'user', content: numbered }                               // the real transcript
  ];
}

// ---------- 3. Clean up the model's answer ----------
// Small models sometimes return odd shapes, so check everything rather than trusting it.
function cleanNote(note, maxLine) {
  const clean = {};
  for (const section of SECTIONS) {
    const items = Array.isArray(note[section]) ? note[section] : [];
    clean[section] = items
      .filter(item => item && typeof item.text === 'string' && item.text.trim() !== '')
      .map(item => ({
        text: item.text.trim(),
        // keep only real line numbers that exist in this transcript
        sources: (Array.isArray(item.sources) ? item.sources : [])
          .map(Number)
          .filter(n => Number.isInteger(n) && n >= 1 && n <= maxLine)
      }));
  }
  return clean;
}

// ---------- 4. Generate the note (the AI only ever sees pseudonymised text) ----------
async function generateNote(safeUtterances) {
  const MAX_ATTEMPTS = 3;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    // stream: true = receive the answer piece by piece as it's written,
    // instead of waiting (and possibly timing out) for the whole thing.
    const stream = await ollama.chat({
      model: MODEL,
      format: 'json',
      options: {
        temperature: attempt === 1 ? 0 : 0.3, // a little randomness on retries helps escape loops
        repeat_penalty: 1.2,                  // discourage repeating the same words
        num_predict: 1200                     // max answer length
      },
      messages: buildMessages(safeUtterances),
      stream: true
    });

    let content = '';
    let pieces = 0;
    for await (const part of stream) {
      content += part.message.content;
      pieces++;
      if (pieces % 20 === 0) process.stdout.write('.'); // progress bar
    }
    console.log(` (${pieces} pieces)`);

    try {
      return cleanNote(JSON.parse(content), safeUtterances.length);
    } catch {
      // Show only the END of the answer: that's where a loop or cut-off is visible.
      // Safe to print: the AI only ever sees placeholders, never real identifiers.
      console.log(`Attempt ${attempt}: not valid JSON. It ended with:\n  ...${content.slice(-200)}\n`);
    }
  }
  throw new Error(`The model failed to produce a valid note after ${MAX_ATTEMPTS} attempts.`);
}

// ---------- 5. Print the note for the clinician (real details put back) ----------
function printNote(meta, note, key) {
  console.log(`\nSOAP NOTE: ${meta.PATIENT_ID} | ${meta.DATE} | ${meta.TYPE}`);
  console.log('='.repeat(60));
  for (const section of SECTIONS) {
    console.log(`\n${section.toUpperCase()}`);
    if (note[section].length === 0) console.log('  (nothing recorded)');
    for (const item of note[section]) {
      const refs = item.sources.length ? `  [lines ${item.sources.join(', ')}]` : '  [no source!]';
      console.log(`  - ${reidentify(item.text, key)}${refs}`);
    }
  }
  console.log();
}

// ---------- Run it ----------
const file = process.argv[2];
const showRedacted = process.argv.includes('--show-redacted');
if (!file) {
  console.log('Usage: node generate-note.js transcripts/consult-001.txt [--show-redacted]');
  process.exit(1);
}

const { meta, utterances } = parseTranscript(fs.readFileSync(file, 'utf8'));

// Privacy step: replace identifiers BEFORE anything is sent to the AI
const { safeUtterances, key, counts } = await pseudonymise(utterances, meta);
const summary = Object.entries(counts).map(([label, n]) => `${label} x${n}`).join(', ') || 'none found';
console.log(`Read ${utterances.length} lines for patient ${meta.PATIENT_ID}.`);
console.log(`Pseudonymised identifiers: ${summary}`);

if (showRedacted) {
  console.log('\n--- What the AI sees ---');
  for (const u of safeUtterances) console.log(`[${u.id}] ${u.speaker}: ${u.text}`);
  console.log('------------------------');
}

console.log('\nGenerating note...');
const note = await generateNote(safeUtterances);
printNote(meta, note, key);

// Save the pseudonymised note and the key in SEPARATE folders.
// The note alone doesn't reveal who the patient is; the key is what you'd lock away.
const name = path.basename(file, '.txt');
const { PATIENT_NAME, ...safeMeta } = meta; // drop the real name from the saved note

fs.mkdirSync('notes', { recursive: true });
fs.mkdirSync('keys', { recursive: true });
// The pseudonymised transcript is saved too, so the checker can verify the note
// without ever needing the raw transcript (or Presidio) again.
fs.writeFileSync(path.join('notes', `${name}.json`), JSON.stringify({ meta: safeMeta, transcript: safeUtterances, note }, null, 2));
fs.writeFileSync(path.join('keys', `${name}.key.json`), JSON.stringify({ PATIENT_NAME, key }, null, 2));
console.log(`Saved note to notes/${name}.json (pseudonymised)`);
console.log(`Saved key  to keys/${name}.key.json (keep private!)`);
