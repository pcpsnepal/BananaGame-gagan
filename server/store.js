// Written with help from an AI coding agent.
// Accounts, best scores, statistics and the login history, stored in SQLite (node:sqlite, built into Node 22).
// The rest of the app reads and writes ordinary Maps. Each Map below writes a change to the database first and only
// then to memory, so a change the database refuses (a constraint) never reaches memory, and a restart reads it all back.
// ponytail: whole tables are loaded into memory at start; fine for a class-sized game, query SQL directly if it grows.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { newStats, DEFAULT_AVATAR } from './profile.js';

// What other players (and the public API) see instead of the real name: "Ann Lee" -> "Ann L.".
const shortName = (name) => { const w = String(name).trim().split(/\s+/); return w.length > 1 ? `${w[0]} ${[...w.at(-1)][0]}.` : w[0]; };

const SCHEMA = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    key      TEXT PRIMARY KEY,                -- lowercase username: one account per name
    username TEXT NOT NULL,                   -- as typed at registration
    name     TEXT NOT NULL,
    hash     TEXT NOT NULL,                   -- bcrypt hash, never the password
    role     TEXT NOT NULL DEFAULT 'player' CHECK (role IN ('player', 'admin')),
    avatar   TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS best (
    key   TEXT PRIMARY KEY REFERENCES users(key) ON DELETE CASCADE,
    score INTEGER NOT NULL CHECK (score >= 0)
  );
  CREATE TABLE IF NOT EXISTS stats (
    key  TEXT PRIMARY KEY REFERENCES users(key) ON DELETE CASCADE,
    data TEXT NOT NULL                        -- JSON: counters and badges (see profile.js)
  );
  CREATE TABLE IF NOT EXISTS login_history (  -- failed attempts too, so no link to users
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    at       TEXT NOT NULL,
    username TEXT NOT NULL,
    success  INTEGER NOT NULL,
    ip       TEXT,
    note     TEXT
  );`;

// A Map backed by a table: set/delete go to the database first.
class TableMap extends Map {
  constructor(write, remove) { super(); this.write = write; this.remove = remove; }
  set(key, value) { this.write(key, value); return super.set(key, value); }
  delete(key) { this.remove(key); return super.delete(key); }
  load(key, value) { return super.set(key, value); } // reading rows at start: already in the database
}

export function createStore(dataFile = null, { importFrom = null } = {}) {
  const db = new DatabaseSync(dataFile ?? ':memory:');
  db.exec(SCHEMA);

  const upsertUser = db.prepare(`INSERT INTO users (key, username, name, hash, role, avatar) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (key) DO UPDATE SET username = excluded.username, name = excluded.name, hash = excluded.hash, role = excluded.role, avatar = excluded.avatar`);
  const upsertBest = db.prepare('INSERT INTO best (key, score) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET score = excluded.score');
  const upsertStats = db.prepare('INSERT INTO stats (key, data) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET data = excluded.data');
  const insertLogin = db.prepare('INSERT INTO login_history (at, username, success, ip, note) VALUES (?, ?, ?, ?, ?)');
  const deleteLogin = db.prepare('DELETE FROM login_history WHERE id = ?');
  const [delUser, delBest, delStats] = ['users', 'best', 'stats'].map((table) => db.prepare(`DELETE FROM ${table} WHERE key = ?`));

  const users = new TableMap( // lowercase username -> { username, name, hash, role, avatar }
    (k, u) => upsertUser.run(k, u.username, u.name, u.hash, u.role ?? 'player', u.avatar ?? DEFAULT_AVATAR),
    (k) => delUser.run(k),
  );
  const best = new TableMap((k, score) => upsertBest.run(k, score), (k) => delBest.run(k)); // lowercase username -> best score
  const stats = new TableMap((k, s) => upsertStats.run(k, JSON.stringify(s)), (k) => delStats.run(k)); // see profile.js
  const history = []; // recent login attempts, newest last: { at, username, success, ip }
  const rowId = new WeakMap(); // history entry -> its row, so evicting one deletes the right row

  for (const r of db.prepare('SELECT * FROM users').all()) users.load(r.key, { username: r.username, name: r.name, hash: r.hash, role: r.role, avatar: r.avatar });
  for (const r of db.prepare('SELECT * FROM best').all()) best.load(r.key, r.score);
  for (const r of db.prepare('SELECT * FROM stats').all()) stats.load(r.key, { ...newStats(), ...JSON.parse(r.data) }); // older rows lack newer fields
  for (const r of db.prepare('SELECT * FROM login_history ORDER BY id').all()) {
    const entry = { at: r.at, username: r.username, success: r.success === 1, ip: r.ip, ...(r.note ? { note: r.note } : {}) };
    rowId.set(entry, r.id);
    history.push(entry);
  }

  function recordLogin(entry) {
    const e = { at: new Date().toISOString(), ...entry };
    rowId.set(e, insertLogin.run(e.at, e.username, e.success ? 1 : 0, e.ip ?? null, e.note ?? null).lastInsertRowid);
    history.push(e);
    // Over the cap, drop failed attempts first: otherwise a flood of failures could push a real login out of the record.
    while (history.length > 200) {
      const i = history.findIndex((h) => !h.success);
      const [gone] = history.splice(i < 0 ? 0 : i, 1);
      deleteLogin.run(rowId.get(gone));
    }
  }

  // Moving from the old JSON file: import it once, into an empty database, all or nothing.
  if (importFrom && existsSync(importFrom) && users.size === 0) {
    const d = JSON.parse(readFileSync(importFrom, 'utf8'));
    db.exec('BEGIN');
    try {
      d.users.forEach(([k, v]) => users.set(k, v));
      d.best.forEach(([k, v]) => best.set(k, v));
      (d.stats ?? []).forEach(([k, v]) => stats.set(k, { ...newStats(), ...v }));
      (d.history ?? []).forEach((h) => recordLogin(h));
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  return {
    users,
    best,
    stats,
    history,
    recordLogin,
    roleOf: (key) => users.get(key)?.role ?? 'player', // role lives on the account, never in the browser
    publicNameOf: (key) => (users.get(key)?.name ? shortName(users.get(key).name) : key),
    avatarOf: (key) => users.get(key)?.avatar ?? DEFAULT_AVATAR,
    top: () => [...best].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([key, score]) => ({ user: users.get(key)?.name ? shortName(users.get(key).name) : key, avatar: users.get(key)?.avatar ?? DEFAULT_AVATAR, score })),
  };
}
