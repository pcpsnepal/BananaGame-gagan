// Written with help from an AI coding agent.
// Accounts and best scores, optionally persisted to a JSON file.
// ponytail: whole-file JSON rewrite on each change; use a database if this grows.
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { newStats, DEFAULT_AVATAR } from './profile.js';

// What other players (and the public API) see instead of the real name: "Ann Lee" -> "Ann L.".
const shortName = (name) => { const w = String(name).trim().split(/\s+/); return w.length > 1 ? `${w[0]} ${[...w.at(-1)][0]}.` : w[0]; };

export function createStore(dataFile = null) {
  const users = new Map(); // lowercase username -> { username, name, hash }
  const best = new Map();  // lowercase username -> best score
  const stats = new Map(); // lowercase username -> player statistics and badges (see profile.js)
  const history = [];      // recent login attempts, newest last: { at, username, success, ip }

  if (dataFile && existsSync(dataFile)) {
    const d = JSON.parse(readFileSync(dataFile, 'utf8'));
    d.users.forEach(([k, v]) => users.set(k, v));
    d.best.forEach(([k, v]) => best.set(k, v));
    (d.stats ?? []).forEach(([k, v]) => stats.set(k, { ...newStats(), ...v })); // older files lack the newer fields
    history.push(...(d.history ?? []));
  }

  return {
    users,
    best,
    stats,
    history,
    // Write a temp file, then rename it over the data file: a crash in the middle leaves the old file, never half a new one.
    save: () => {
      if (!dataFile) return;
      writeFileSync(`${dataFile}.tmp`, JSON.stringify({ users: [...users], best: [...best], stats: [...stats], history }));
      renameSync(`${dataFile}.tmp`, dataFile);
    },
    roleOf: (key) => users.get(key)?.role ?? 'player', // role lives on the account, never in the browser
    recordLogin(entry) {
      history.push({ at: new Date().toISOString(), ...entry });
      // Over the cap, drop failed attempts first: otherwise a flood of failures could push a real login out of the record.
      while (history.length > 200) { const i = history.findIndex((h) => !h.success); history.splice(i < 0 ? 0 : i, 1); }
      this.save();
    },
    publicNameOf: (key) => (users.get(key)?.name ? shortName(users.get(key).name) : key),
    avatarOf: (key) => users.get(key)?.avatar ?? DEFAULT_AVATAR,
    top: () => [...best].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([key, score]) => ({ user: users.get(key)?.name ? shortName(users.get(key).name) : key, avatar: users.get(key)?.avatar ?? DEFAULT_AVATAR, score })),
  };
}
