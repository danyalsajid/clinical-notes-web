// privacy.js — Presidio version
// Presidio (running in Docker) FINDS personal details; this file REPLACES them
// with placeholders, keeps the key, and puts real values back later.

const PRESIDIO_URL = process.env.PRESIDIO_URL || 'http://localhost:5002/analyze';

// Which Presidio detections we trust. We skip DATE_TIME on purpose: it also flags
// "four days", "Sunday" and "last month", which are clinically important, not identifiers.
const KEEP = ['PERSON', 'PHONE_NUMBER', 'UK_NHS', 'EMAIL_ADDRESS', 'LOCATION'];
const MIN_SCORE = 0.3; // ignore very low-confidence guesses

// Our own pattern for dates of birth, e.g. "12/03/1968" or "3rd of May 1994"
const DATE_REGEX = /\b\d{1,2}\/\d{1,2}\/\d{4}\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4}\b/gi;

// Ask Presidio what's sensitive in one piece of text
async function askPresidio(text) {
  const response = await fetch(PRESIDIO_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, language: 'en' })
  });
  if (!response.ok) throw new Error(`Presidio error: ${response.status}`);
  return response.json(); // e.g. [{ entity_type: 'PERSON', start: 9, end: 18, score: 0.85 }]
}

export async function pseudonymise(utterances, meta) {
  const key = {};    // e.g. { "[PERSON_1]": "Daniel" }  -> never sent to the AI
  const counts = {}; // e.g. { PERSON: 2, PHONE_NUMBER: 1 }

  function placeholderFor(label, value) {
    counts[label] = (counts[label] || 0) + 1;
    const placeholder = `[${label}_${counts[label]}]`;
    key[placeholder] = value;
    return placeholder;
  }

  const safeUtterances = [];
  for (const u of utterances) {
    // 1. Collect everything to hide: Presidio's findings + our date pattern
    const found = (await askPresidio(u.text))
      .filter(r => KEEP.includes(r.entity_type) && r.score >= MIN_SCORE);
    for (const m of u.text.matchAll(DATE_REGEX)) {
      found.push({ entity_type: 'DATE', start: m.index, end: m.index + m[0].length, score: 1 });
    }

    // 2. If two findings overlap, keep the more confident one
    found.sort((a, b) => a.start - b.start || b.score - a.score);
    const chosen = [];
    for (const r of found) {
      const last = chosen[chosen.length - 1];
      if (!last || r.start >= last.end) chosen.push(r);
    }

    // 3. Swap each finding for a placeholder (working backwards so positions stay correct)
    const withPlaceholders = chosen.map(r => ({ ...r, placeholder: placeholderFor(r.entity_type, u.text.slice(r.start, r.end)) }));
    let text = u.text;
    for (const r of withPlaceholders.reverse()) {
      text = text.slice(0, r.start) + r.placeholder + text.slice(r.end);
    }

    safeUtterances.push({ ...u, text });
  }

  return { safeUtterances, key, counts };
}

// Put the real values back, e.g. "[PERSON_1]" -> "Daniel"
export function reidentify(text, key) {
  for (const [placeholder, value] of Object.entries(key)) {
    text = text.split(placeholder).join(value);
  }
  return text;
}
