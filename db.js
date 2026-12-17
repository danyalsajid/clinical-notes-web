// db.js — connects to PostgreSQL (with pgvector) and creates our one table.
import pg from 'pg';

// Local development database started with Docker (see README steps).
// In a real project this would come from a secret store, never hard-coded.
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL || 'postgres://postgres:localdev@localhost:5432/postgres'
});

export async function setup() {
  await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS transcript_chunks (
      id           SERIAL PRIMARY KEY,
      patient_id   TEXT NOT NULL,       -- metadata used for filtering
      consult_id   TEXT NOT NULL,       -- e.g. consult-001
      consult_date TEXT,                -- e.g. 2026-10-14
      line_no      INT,                 -- line number in that transcript
      chunk_text   TEXT NOT NULL,       -- pseudonymised text only
      embedding    vector(384) NOT NULL -- 384 numbers from all-MiniLM-L6-v2
    )`);
}

// pgvector accepts vectors written as text like '[0.1,0.2,0.3]'
export const toVector = numbers => JSON.stringify(numbers);
