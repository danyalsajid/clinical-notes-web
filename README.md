# Clinical Notes

A privacy-first prototype that turns GP consultation transcripts into structured SOAP notes, checks the AI's notes for made-up facts, and lets a clinician ask questions about one patient's history.

> **All data in this repository is fictional.** The names, dates of birth and NHS-style numbers in `transcripts/` were made up for testing and belong to no real person.

## What it does

1. **Pseudonymise** ([privacy.js](privacy.js)): Microsoft Presidio finds personal details (names, NHS numbers, phone numbers, dates of birth) and replaces them with placeholders like `[PERSON_1]` before any AI sees the text. The re-identification keys stay local and are never committed.
2. **Generate notes** ([generate-note.js](generate-note.js)): a local Llama 3.2 model (through Ollama) writes a SOAP note (Subjective, Objective, Assessment, Plan). Every point cites the transcript lines it came from.
3. **Check for hallucinations** ([check-note.js](check-note.js)): each point is compared with the lines it cites, by meaning (embeddings) and by numbers (doses, days, temperatures), and marked ✅ supported, ⚠️ check by hand, or ❌ not supported.
4. **Ask about this patient** ([rag.js](rag.js)): retrieval-augmented generation over Postgres + pgvector, filtered to a single patient, with answers that cite the date and line.
5. **Evaluate** ([evaluate.js](evaluate.js)): scores retrieval, patient isolation, answer accuracy and citations on a fixed test set ([eval-set.json](eval-set.json)).
6. **Web interface** ([server.js](server.js), [public/](public/)): browse consultations, see each note beside its transcript, and ask questions.

## Run it locally

You need Docker and the [Ollama](https://ollama.com) app, with the model pulled: `ollama pull llama3.2:1b`.

```sh
docker compose up --build
```

Then open http://localhost:3000.

Generating new notes also needs Presidio: `docker compose --profile tools up presidio`, then `node generate-note.js transcripts/consult-001.txt`.

## Deploy

[DEPLOY.md](DEPLOY.md) explains how to host it on Google Cloud Run for free, with Neon for the database and the Gemini API for answers.

## Configuration

| Variable | Purpose | Default |
|---|---|---|
| `DATABASE_URL` | Postgres connection string | local Docker database |
| `GEMINI_API_KEY` | Use Gemini instead of Ollama for answers | not set, so Ollama is used |
| `GEMINI_MODEL` | Which Gemini model to use | `gemini-3.5-flash-lite` |
| `APP_PASSWORD` / `APP_USER` | Turn on a login for the website | no login / `clinician` |
| `OLLAMA_HOST` | Where Ollama runs | `http://127.0.0.1:11434` |

Put these in a `.env` file. It's ignored by git, and you load it with `node --env-file=.env server.js`.
