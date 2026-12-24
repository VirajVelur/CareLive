// CareLive database: one SQLite file, using Node's built-in node:sqlite (no installs needed).
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      pw_hash TEXT NOT NULL,
      cal_token TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );

    -- Sign-in tokens. kind = 'session' (web/iOS app) or 'agent' (an AI agent the user approved).
    CREATE TABLE IF NOT EXISTS tokens (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      client_name TEXT NOT NULL,
      scopes TEXT NOT NULL,          -- 'read' or 'read write'
      created_at TEXT NOT NULL,
      last_used_at TEXT
    );

    -- Device sign-in for agents: the agent shows a code, the person approves it in the web app.
    CREATE TABLE IF NOT EXISTS device_codes (
      device_code TEXT PRIMARY KEY,
      user_code TEXT NOT NULL UNIQUE,
      client_name TEXT NOT NULL,
      status TEXT NOT NULL,          -- pending | approved | denied | collected
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      token TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS patients (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    -- Who is on the care team for a patient.
    CREATE TABLE IF NOT EXISTS team (
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL,            -- 'lead' or 'caregiver'
      PRIMARY KEY (patient_id, user_id)
    );

    -- Invites for people who haven't made an account yet; they join on sign-up.
    CREATE TABLE IF NOT EXISTS invites (
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      email TEXT NOT NULL COLLATE NOCASE,
      role TEXT NOT NULL,
      PRIMARY KEY (patient_id, email)
    );

    -- schedule_type 'fixed': given at each time in times (e.g. ["08:00","20:00"]) every day.
    -- schedule_type 'interval': next dose is due interval_hours after the last one was given;
    --   anchor_time is the usual time, used before the first dose and to explain early/late doses.
    CREATE TABLE IF NOT EXISTS medications (
      id INTEGER PRIMARY KEY,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      dose TEXT NOT NULL DEFAULT '',
      instructions TEXT NOT NULL DEFAULT '',
      schedule_type TEXT NOT NULL,
      times TEXT NOT NULL DEFAULT '[]',
      interval_hours REAL,
      anchor_time TEXT,
      supply INTEGER,                -- doses left; NULL = not tracked
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    -- One row per dose actually given. given_by = who gave it; recorded_by/via = who wrote it down and how.
    CREATE TABLE IF NOT EXISTS administrations (
      id INTEGER PRIMARY KEY,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      medication_id INTEGER NOT NULL REFERENCES medications(id) ON DELETE CASCADE,
      scheduled_for TEXT NOT NULL,
      given_at TEXT NOT NULL,
      given_by INTEGER NOT NULL REFERENCES users(id),
      recorded_by INTEGER NOT NULL REFERENCES users(id),
      via TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE (medication_id, scheduled_for)
    );

    -- Duty shifts: who is looking after the patient when.
    CREATE TABLE IF NOT EXISTS shifts (
      id INTEGER PRIMARY KEY,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      start_at TEXT NOT NULL,
      end_at TEXT NOT NULL
    );

    -- Activity feed and notifications for the whole care team.
    CREATE TABLE IF NOT EXISTS activity (
      id INTEGER PRIMARY KEY,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id),
      kind TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Doctor visits and other appointments, shown in the schedule and the calendar feed.
    CREATE TABLE IF NOT EXISTS appointments (
      id INTEGER PRIMARY KEY,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      starts_at TEXT NOT NULL,
      duration_min INTEGER NOT NULL DEFAULT 60,
      location TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      escort_id INTEGER REFERENCES users(id) ON DELETE SET NULL,   -- who is taking the patient
      created_by INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    -- Symptoms the team noticed, with the escalation advice CareLive gave at the time.
    CREATE TABLE IF NOT EXISTS symptoms (
      id INTEGER PRIMARY KEY,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id),
      symptom TEXT NOT NULL,
      severity TEXT NOT NULL,          -- mild | moderate | severe
      notes TEXT NOT NULL DEFAULT '',
      level TEXT NOT NULL,             -- watch | call_doctor | emergency
      via TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- OAuth 2.1 clients (registered dynamically by agents such as Claude Duet), codes and refresh tokens.
    CREATE TABLE IF NOT EXISTS oauth_clients (
      client_id TEXT PRIMARY KEY,
      client_name TEXT NOT NULL,
      redirect_uris TEXT NOT NULL,     -- JSON array
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS oauth_codes (
      code TEXT PRIMARY KEY,
      client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      redirect_uri TEXT NOT NULL,
      code_challenge TEXT NOT NULL,
      scopes TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS oauth_refresh (
      token TEXT PRIMARY KEY,
      client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      scopes TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  // Columns added after the first version. ALTER fails harmlessly when the column already exists.
  for (const sql of [
    'ALTER TABLE tokens ADD COLUMN expires_at TEXT',
    'ALTER TABLE tokens ADD COLUMN oauth_client_id TEXT',
    "ALTER TABLE patients ADD COLUMN doctor_name TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE patients ADD COLUMN doctor_phone TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE patients ADD COLUMN care_notes TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE patients ADD COLUMN diagnoses TEXT NOT NULL DEFAULT '[]'",   // [{condition, stage, onset_year, type, ...}]
    "ALTER TABLE symptoms ADD COLUMN noticed_at TEXT",   // when it started, if the caregiver said; otherwise created_at
    "ALTER TABLE symptoms ADD COLUMN code TEXT NOT NULL DEFAULT ''",   // checklist id, or '' for 'other'
  ]) { try { db.exec(sql); } catch {} }
  return db;
}

export const now = () => new Date().toISOString();
export const newToken = (bytes = 24) => randomBytes(bytes).toString('base64url');

export function hashPassword(pw) {
  const salt = randomBytes(16);
  const hash = scryptSync(pw, salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function checkPassword(pw, stored) {
  const [, saltHex, hashHex] = String(stored).split('$');
  if (!saltHex || !hashHex) return false;
  const want = Buffer.from(hashHex, 'hex');
  const got = scryptSync(pw, Buffer.from(saltHex, 'hex'), want.length);
  return timingSafeEqual(want, got);
}
