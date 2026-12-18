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
  `);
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
