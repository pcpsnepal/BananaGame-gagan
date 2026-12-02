// Written with help from an AI coding agent.
// Store tests: the login history cannot be flushed by a flood of failures, saves are atomic, and other players see short names.
import assert from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from './store.js';

// --- login history: 200 entries, but failures are evicted first, so an attacker cannot erase a real login ---
const s = createStore();
s.recordLogin({ username: 'victim', success: true, ip: '1.1.1.1' });
for (let i = 0; i < 250; i++) s.recordLogin({ username: `x${i}`, success: false, ip: '2.2.2.2' });
assert.ok(s.history.some((h) => h.username === 'victim' && h.success), 'a flood of failed logins does not push a real login out');
assert.equal(s.history.length, 200);
for (let i = 0; i < 250; i++) s.recordLogin({ username: `ok${i}`, success: true, ip: '1.1.1.1' });
assert.equal(s.history.length, 200, 'the cap still holds when everything is a success');

// --- saving: write a temp file, then rename it over the data file, so a crash mid-write cannot leave half a file ---
const dir = mkdtempSync(join(tmpdir(), 'banana-store-'));
const f = join(dir, 'data.json');
writeFileSync(`${f}.tmp`, '{ half-written garbage'); // what an earlier crash during a save would leave behind
const st = createStore(f);
st.users.set('ann', { username: 'Ann', name: 'Ann Lee', hash: 'x' });
st.save();
assert.equal(existsSync(`${f}.tmp`), false, 'a save leaves no temp file behind');
assert.equal(JSON.parse(readFileSync(f, 'utf8')).users.length, 1);
assert.equal(createStore(f).users.size, 1);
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
