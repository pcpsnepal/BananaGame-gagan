// Written with help from an AI coding agent.
// Store tests: data lives in SQLite and survives a restart, the old JSON file is imported once, the login history
// cannot be flushed by a flood of failures, and other players see short names.
import assert from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from './store.js';
import { newStats } from './profile.js';

// --- login history: 200 entries, but failures are evicted first, so an attacker cannot erase a real login ---
const s = createStore();
s.recordLogin({ username: 'victim', success: true, ip: '1.1.1.1' });
for (let i = 0; i < 250; i++) s.recordLogin({ username: `x${i}`, success: false, ip: '2.2.2.2' });
assert.ok(s.history.some((h) => h.username === 'victim' && h.success), 'a flood of failed logins does not push a real login out');
assert.equal(s.history.length, 200);
for (let i = 0; i < 250; i++) s.recordLogin({ username: `ok${i}`, success: true, ip: '1.1.1.1' });
assert.equal(s.history.length, 200, 'the cap still holds when everything is a success');

// --- SQLite: every change is written to the database file when it happens, and a restart reads it back ---
const dir = mkdtempSync(join(tmpdir(), 'banana-store-'));
const db = join(dir, 'data.db');
const st = createStore(db);
st.users.set('ann', { username: 'Ann', name: 'Ann Lee', hash: 'x', role: 'player', avatar: '🦜' });
st.best.set('ann', 120);
st.stats.set('ann', { ...newStats(), games: 2, total: 150, badges: ['first_banana'] });
st.recordLogin({ username: 'ann', success: true, ip: '1.1.1.1' });
assert.ok(existsSync(db) && readFileSync(db).subarray(0, 15).toString() === 'SQLite format 3', 'the data file is a SQLite database');
const re = createStore(db); // like a server restart
assert.deepEqual(re.users.get('ann'), { username: 'Ann', name: 'Ann Lee', hash: 'x', role: 'player', avatar: '🦜' });
assert.equal(re.best.get('ann'), 120);
assert.deepEqual([re.stats.get('ann').games, re.stats.get('ann').badges], [2, ['first_banana']]);
assert.deepEqual(re.history.map((h) => [h.username, h.success, h.ip]), [['ann', true, '1.1.1.1']]);
re.users.set('ann', { ...re.users.get('ann'), role: 'admin' }); // changing an existing account is saved too
assert.equal(createStore(db).roleOf('ann'), 'admin');
// foreign keys: the database refuses a score for an account that does not exist, and memory stays unchanged
assert.throws(() => re.best.set('ghost', 5), /FOREIGN KEY/i);
assert.equal(re.best.has('ghost'), false);

// the history cap and its eviction order are kept in the database as well
const hs = createStore(join(dir, 'history.db'));
hs.recordLogin({ username: 'victim', success: true, ip: '1.1.1.1' });
for (let i = 0; i < 250; i++) hs.recordLogin({ username: `x${i}`, success: false, ip: '2.2.2.2' });
const hr = createStore(join(dir, 'history.db'));
assert.equal(hr.history.length, 200);
assert.ok(hr.history.some((h) => h.username === 'victim' && h.success));

// moving from the old JSON file: imported once into an empty database, never twice
const json = join(dir, 'data.json');
writeFileSync(json, JSON.stringify({
  users: [['bo', { username: 'Bo', name: 'Bo Kim', hash: 'h', role: 'admin' }]],
  best: [['bo', 77]],
  stats: [['bo', { games: 1, total: 77 }]],
  history: [{ at: '2026-11-01T00:00:00.000Z', username: 'bo', success: true, ip: '1.1.1.1' }],
}));
const im = createStore(join(dir, 'import.db'), { importFrom: json });
assert.deepEqual([im.users.get('bo').name, im.roleOf('bo'), im.best.get('bo'), im.stats.get('bo').games, im.history.length], ['Bo Kim', 'admin', 77, 1, 1]);
assert.equal(createStore(join(dir, 'import.db'), { importFrom: json }).history.length, 1, 'a second start does not import again');
rmSync(dir, { recursive: true });

// --- other players see "Ann L.", never the full real name ---
const p = createStore();
p.users.set('ann', { username: 'Ann', name: 'Ann Lee', hash: 'x' });
p.users.set('bo', { username: 'bo', name: 'Bo', hash: 'x' });
p.users.set('mj', { username: 'mj', name: "Mary-Jane de O'Neil", hash: 'x' });
p.best.set('ann', 30); p.best.set('bo', 20); p.best.set('mj', 10);
assert.deepEqual(p.top().map((r) => r.user), ['Ann L.', 'Bo', "Mary-Jane O."]);
assert.equal(p.publicNameOf('ann'), 'Ann L.');
assert.equal(p.publicNameOf('ghost'), 'ghost'); // unknown key: nothing to shorten

console.log('store ok');
