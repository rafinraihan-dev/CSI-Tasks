import Database from 'better-sqlite3';
import * as fs from 'fs';
import * as path from 'path';

export function openDatabase(file = 'data/factory.db'): Database.Database {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');   // durable + crash-safe
  db.pragma('synchronous = FULL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS junctions (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      version    INTEGER NOT NULL,
      state_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      junction_id TEXT NOT NULL,
      timestamp   TEXT NOT NULL,
      event_type  TEXT NOT NULL,
      direction   TEXT,
      mode        TEXT,
      details     TEXT NOT NULL
    );

        CREATE TABLE IF NOT EXISTS processed_events (
      event_id    TEXT PRIMARY KEY,
      junction_id TEXT NOT NULL,
      received_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vehicle_ledger (
      junction_id  TEXT NOT NULL,
      vehicle_id   TEXT NOT NULL,
      last_seq     INTEGER NOT NULL,
      present      INTEGER NOT NULL,
      direction    TEXT NOT NULL,
      vehicle_type TEXT NOT NULL,
      PRIMARY KEY (junction_id, vehicle_id)
    );
    CREATE INDEX IF NOT EXISTS idx_audit_junction ON audit_log(junction_id, id);

    -- Immutable audit log: updates and deletes are rejected by the DB itself
    CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log
    BEGIN SELECT RAISE(ABORT, 'audit_log is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log
    BEGIN SELECT RAISE(ABORT, 'audit_log is immutable'); END;
  `);

  return db;
}