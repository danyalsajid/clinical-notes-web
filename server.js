// server.js — the web interface's back end.
// Usage: node server.js   then open http://localhost:3000
//
// It serves the web page (public/) and three small JSON "API" routes:
//   GET  /api/consults        -> list of consultations
//   GET  /api/consults/:id    -> one note + transcript + checker results
//   POST /api/ask             -> "Ask about this patient"

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import express from 'express';
import { retrieve, answer } from './rag.js';

const app = express();

// ---------- Password protection (only when APP_PASSWORD is set, e.g. on Cloud Run) ----------
// The browser shows its built-in login box. Locally, with no APP_PASSWORD, nothing changes.
const USER = process.env.APP_USER || 'clinician';
const PASSWORD = process.env.APP_PASSWORD;
const sameText = (a, b) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && crypto.timingSafeEqual(x, y); // compares without leaking timing
};
if (PASSWORD) {
  app.use((req, res, next) => {
    const [scheme, encoded] = (req.headers.authorization || '').split(' ');
    const [user, ...rest] = Buffer.from(encoded || '', 'base64').toString().split(':');
    if (scheme === 'Basic' && sameText(user, USER) && sameText(rest.join(':'), PASSWORD)) return next();
    res.set('WWW-Authenticate', 'Basic realm="Clinical notes"').status(401).send('Login required');
  });
}

app.use(express.json());                 // lets us read JSON sent by the page
app.use(express.static('public'));       // serves index.html, app.js

// Read one saved file from the notes folder (or null if it doesn't exist)
function readNoteFile(name) {
  const file = path.join('notes', name);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

// ---------- List all consultations ----------
app.get('/api/consults', (req, res) => {
  const files = fs.readdirSync('notes').filter(f => /^consult-\d+\.json$/.test(f));
  const list = files.map(f => {
    const { meta } = readNoteFile(f);
    return { id: f.replace('.json', ''), patientId: meta.PATIENT_ID, date: meta.DATE, type: meta.TYPE };
  });
  res.json(list.sort((a, b) => a.date.localeCompare(b.date)));
});

// ---------- One consultation: note, transcript, checker results ----------
app.get('/api/consults/:id', (req, res) => {
  const { id } = req.params;
  // Only allow names like "consult-001", so nobody can request other files (e.g. "../keys/...")
  if (!/^consult-\d+$/.test(id)) return res.status(400).json({ error: 'Invalid consultation id' });

  const saved = readNoteFile(`${id}.json`);
  if (!saved) return res.status(404).json({ error: 'Not found' });

  const check = readNoteFile(`${id}.check.json`); // null if check-note.js hasn't been run
  res.json({
    id,
    meta: saved.meta,
    transcript: saved.transcript,
    // Use the checked version of the note if there is one (it includes ✅ ⚠️ ❌)
    note: check ? check.results : saved.note,
    tally: check ? check.tally : null
  });
});

// ---------- Ask about this patient ----------
app.post('/api/ask', async (req, res) => {
  const { patientId, question } = req.body;
  if (!/^P\d+$/.test(patientId || '') || !question?.trim()) {
    return res.status(400).json({ error: 'Need a patient ID like P001 and a question' });
  }
  try {
    const rows = await retrieve(patientId, question);
    const reply = await answer(question, rows);
    res.json({
      answer: reply,
      records: rows.map(r => ({ date: r.consult_date, line: r.line_no, text: r.chunk_text, score: Number(r.similarity) }))
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Couldn't get an answer. Check the server logs." });
  }
});

// 127.0.0.1 = only this computer can open the app, not other devices on your network.
// Inside Docker, compose.yaml sets HOST=0.0.0.0 (so Docker can forward to it) and
// limits the forwarded port to 127.0.0.1 on your Mac instead.
// Cloud Run tells the app which port to use through PORT (and needs HOST=0.0.0.0, set at deploy).
const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, process.env.HOST || '127.0.0.1', () => console.log(`Open http://localhost:${PORT}`));
