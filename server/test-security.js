// Written with help from an AI coding agent.
// Security tests: CSRF, cross-site blocking, session timeout, login lockout, roles, login history, CSV safety.
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { build } from './app.js';
import { makeAdmin } from './make-admin.js';
import { csvCell } from './routes/admin.js';
import { createLoginLimiter } from './security.js';

const banana = { getDigits: async (n) => ({ digits: Array(n).fill(7), source: 'live', latencyMs: 5 }), stats: () => ({}) };
const quotes = { getQuote: async () => ({ text: 'q', author: 'a', source: 'local' }) };
const acct = (name, username) => ({ name, username, password: 'secret123', confirm: 'secret123' });

// raw client: the test decides which headers to send
function client(app) {
  let cookie = '';
  const send = async (method, url, payload, headers = {}) => {
    const res = await app.inject({ method, url, payload, headers: { cookie, ...headers } });
    const c = res.cookies.at(-1);
    if (c) cookie = `${c.name}=${c.value}`;
    let body; try { body = res.json(); } catch { body = res.body; }
    return { code: res.statusCode, body, headers: res.headers };
  };
  return send;
}

const app = build({ banana, quotes });
const web = client(app);

// --- CSRF ---
const reg = await web('POST', '/api/register', acct('Ann Lee', 'ann'));
const token = reg.body.csrfToken;
assert.equal(token.length, 64);
assert.equal(reg.body.role, 'player');
assert.equal((await web('POST', '/api/game', { difficulty: 'easy' })).code, 403); // no token
assert.equal((await web('POST', '/api/game', { difficulty: 'easy' }, { 'x-csrf-token': 'x'.repeat(64) })).code, 403); // wrong token
assert.equal((await web('POST', '/api/game', { difficulty: 'easy' }, { 'x-csrf-token': token })).code, 200);
assert.equal((await web('GET', '/api/me')).body.csrfToken, token); // page reload recovers the token
assert.equal((await web('GET', '/api/leaderboard')).code, 200); // reads need no token

// cross-site Origin is refused even with a valid token; same-site Origin is fine
const sameHost = { host: 'localhost:5173' };
assert.equal((await web('POST', '/api/hint', {}, { 'x-csrf-token': token, origin: 'http://evil.example', ...sameHost })).code, 403);
assert.equal((await web('POST', '/api/hint', {}, { 'x-csrf-token': token, origin: 'http://localhost:5173', ...sameHost })).code, 200);
// dev setup: the web app (:5173) proxies to the API (:3001), so Origin and Host differ but the origin is on the allow-list
assert.notEqual((await web('POST', '/api/hint', {}, { 'x-csrf-token': token, origin: 'http://localhost:5173', host: 'localhost:3001' })).code, 403); // passed the security check
assert.equal((await web('POST', '/api/hint', {}, { 'x-csrf-token': token, origin: 'http://localhost:5174', host: 'localhost:3001' })).code, 403); // other port: not allowed
const lo = await web('POST', '/api/login', { username: 'ann', password: 'secret123' }, { 'x-csrf-token': token });
assert.notEqual(lo.body.csrfToken, token); // new session, new token
assert.equal((await web('POST', '/api/game', { difficulty: 'easy' }, { 'x-csrf-token': token })).code, 403); // old token is dead
const lo2 = await web('POST', '/api/logout', {}, { 'x-csrf-token': lo.body.csrfToken });
assert.equal(lo2.code, 200);
assert.equal((await web('GET', '/api/me')).body.user, null);

// security headers
const h = await web('GET', '/api/me');
assert.deepEqual([h.headers['x-content-type-options'], h.headers['x-frame-options']], ['nosniff', 'DENY']);

// --- cookie attributes ---
const ck = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'ann', password: 'secret123' } })).cookies[0];
assert.equal(ck.httpOnly, true);
assert.equal(ck.sameSite, 'Lax');
assert.ok(ck.maxAge === 900 || ck.expires, 'cookie expires after 15 minutes of inactivity');
const prod = build({ banana, quotes, secureCookies: true });
const pc = (await prod.inject({ method: 'POST', url: '/api/register', payload: acct('Pat Lee', 'pat'), headers: { 'x-forwarded-proto': 'https' } })).cookies[0];
assert.equal(pc?.secure, true);

// --- inactivity timeout ---
const short = build({ banana, quotes, sessionTtlMs: 200 });
const s = client(short);
await s('POST', '/api/register', acct('Sam Idle', 'sam'));
assert.equal((await s('GET', '/api/me')).body.user, 'sam');
await new Promise((r) => setTimeout(r, 400)); // idle past the limit
assert.equal((await s('GET', '/api/me')).body.user, null);
assert.equal((await s('GET', '/api/round')).code, 401);

// --- login lockout ---
const lock = build({ banana, quotes, loginMaxFailures: 3 });
const l = client(lock);
await l('POST', '/api/register', acct('Lou Lock', 'lou'));
await l('POST', '/api/logout', {}, { 'x-csrf-token': (await l('GET', '/api/me')).body.csrfToken });
for (let i = 0; i < 3; i++) assert.equal((await l('POST', '/api/login', { username: 'lou', password: 'wrongpass1' })).code, 401);
const locked = await l('POST', '/api/login', { username: 'lou', password: 'secret123' }); // right password, but locked
assert.equal(locked.code, 429);
assert.ok(Number(locked.headers['retry-after']) > 0);
assert.equal((await l('POST', '/api/login', { username: 'someone-else', password: 'x' })).code, 401); // other usernames unaffected
// limiter unit: window expires, success resets
let t = 0;
const lim = createLoginLimiter({ max: 2, windowMs: 1000, now: () => t });
lim.fail('k'); lim.fail('k');
assert.equal(lim.blocked('k'), true);
t = 1001;
assert.equal(lim.blocked('k'), false);

// --- password spraying: one address trying many different usernames is stopped too (the pair limit alone never trips) ---
const spray = build({ banana, quotes, loginMaxFailures: 2 }); // per-address limit defaults to 4x: 8 failures
const sp = client(spray);
for (let i = 0; i < 8; i++) assert.equal((await sp('POST', '/api/login', { username: `target${i}`, password: 'secret123' })).code, 401);
const sprayed = await sp('POST', '/api/login', { username: 'target99', password: 'secret123' });
assert.equal(sprayed.code, 429, 'the ninth username from the same address is refused');
assert.ok(Number(sprayed.headers['retry-after']) > 0);

// --- account flooding: one address cannot create accounts without limit (each one costs a bcrypt hash and a stored record) ---
const flood = build({ banana, quotes, registerMax: 3 });
const fl = (...args) => client(flood)(...args); // a new browser each time: no logged-in session, so no CSRF token needed
const floodUser = (i) => fl('POST', '/api/register', acct(`Flood ${'ABC'[i]}`, `flood${i}`));
for (let i = 0; i < 2; i++) assert.equal((await floodUser(i)).code, 200);
assert.equal((await fl('POST', '/api/register', { name: '', username: '', password: '' })).code, 400); // invalid: creates nothing
assert.equal((await floodUser(2)).code, 200, 'the invalid request did not use up one of the three');
const flooded = await fl('POST', '/api/register', acct('Flood Four', 'flood4'));
assert.equal(flooded.code, 429, 'the fourth account from the same address is refused');
assert.ok(Number(flooded.headers['retry-after']) > 0);

// --- behind a reverse proxy: the client address comes from X-Forwarded-For only when trustProxy is on ---
const loginFrom = (a, ip) => a.inject({ method: 'POST', url: '/api/login', payload: { username: 'nobody', password: 'secret123' }, headers: { 'x-forwarded-for': ip } });
const proxied = build({ banana, quotes, trustProxy: true, loginMaxFailures: 1 });
assert.equal((await loginFrom(proxied, '10.0.0.1')).statusCode, 401);
assert.equal((await loginFrom(proxied, '10.0.0.1')).statusCode, 429, 'the same client is locked out');
assert.equal((await loginFrom(proxied, '10.0.0.2')).statusCode, 401, 'another client behind the proxy is not');
const direct = build({ banana, quotes, loginMaxFailures: 1 }); // trustProxy off: the header is ignored
assert.equal((await loginFrom(direct, '10.0.0.1')).statusCode, 401);
assert.equal((await loginFrom(direct, '10.0.0.2')).statusCode, 429, 'a forged X-Forwarded-For cannot dodge the lockout');

// --- logging out ends the open event stream (it used to keep pushing data to a logged-out browser) ---
const live = build({ banana, quotes });
await live.listen({ port: 0, host: '127.0.0.1' });
const eve = await live.inject({ method: 'POST', url: '/api/register', payload: acct('Eve Open', 'eve') });
const eveCookie = `${eve.cookies.at(-1).name}=${eve.cookies.at(-1).value}`;
const streamClosed = new Promise((resolve) => {
  http.get({ host: '127.0.0.1', port: live.server.address().port, path: '/api/events', headers: { cookie: eveCookie } }, (res) => {
    res.on('data', () => {});
    res.on('close', () => resolve(true));
  });
});
await new Promise((r) => setTimeout(r, 150)); // the stream is open now
await live.inject({ method: 'POST', url: '/api/logout', headers: { cookie: eveCookie, 'x-csrf-token': eve.json().csrfToken } });
assert.equal(await Promise.race([streamClosed, new Promise((r) => setTimeout(() => r(false), 1500))]), true, 'logout closes the stream');

// --- absolute session lifetime: staying active does not keep a session alive for ever ---
const capped = build({ banana, quotes, sessionMaxMs: 400 }); // the 15-minute inactivity timeout stays at its default
const cp = client(capped);
await cp('POST', '/api/register', acct('Abe Busy', 'abe'));
for (let i = 0; i < 6; i++) { // active every 100 ms, so never idle
  await new Promise((r) => setTimeout(r, 100));
  if (i < 2) assert.equal((await cp('GET', '/api/me')).body.user, 'abe', 'still inside the lifetime');
}
assert.equal((await cp('GET', '/api/me')).body.user, null, 'lifetime over: logged out although never idle');
assert.equal((await cp('GET', '/api/round')).code, 401);
assert.equal((await cp('POST', '/api/login', { username: 'abe', password: 'secret123' })).code, 200, 'logging in again starts a new session');

// --- roles (RBAC) + login history + CSV ---
const dir = mkdtempSync(join(tmpdir(), 'banana-sec-'));
const f = join(dir, 'data.db');
const a1 = build({ banana, quotes, dataFile: f });
const p = client(a1);
await p('POST', '/api/register', acct('Root Boss', 'root'));
const player = client(a1);
const pr = await player('POST', '/api/register', acct('Plain Player', 'plain'));
assert.equal((await player('GET', '/api/admin/players')).code, 403); // player: forbidden
assert.equal((await client(a1)('GET', '/api/admin/players')).code, 401); // anonymous: unauthenticated
assert.equal((await player('GET', '/api/admin/export.csv')).code, 403);
await player('POST', '/api/login', { username: 'plain', password: 'wrongpass1' }, { 'x-csrf-token': pr.body.csrfToken });

assert.throws(() => makeAdmin(f, 'nobody'), /no such user/);
makeAdmin(f, 'root'); // offline promotion, then a restart picks it up
const a2 = build({ banana, quotes, dataFile: f });
const admin = client(a2);
const al = await admin('POST', '/api/login', { username: 'root', password: 'secret123' });
assert.equal(al.body.role, 'admin');
const dash = await admin('GET', '/api/admin/players');
assert.equal(dash.code, 200);
assert.deepEqual(dash.body.players.map((x) => [x.username, x.role]).sort(), [['plain', 'player'], ['root', 'admin']]);
assert.ok(dash.body.players.every((x) => !('hash' in x)));
assert.ok(dash.body.history.some((e) => e.username === 'plain' && e.success === false)); // failed login recorded
assert.ok(dash.body.history.some((e) => e.username === 'root' && e.success === true));
const csv = await admin('GET', '/api/admin/export.csv');
assert.match(csv.headers['content-type'], /text\/csv/);
assert.match(csv.body, /^name,username,role,best_score,total_score,games_played,last_login\n/);
const saved = new DatabaseSync(f); // sanity: hashes only live in users.hash, and every stored password is a bcrypt hash
const elsewhere = [...saved.prepare('SELECT data FROM stats').all(), ...saved.prepare('SELECT username, ip, note FROM login_history').all()].flatMap(Object.values);
assert.ok(!elsewhere.some((v) => /\$2[aby]\$/.test(String(v))));
assert.ok(saved.prepare('SELECT hash FROM users').all().every((r) => /^\$2[aby]\$/.test(r.hash)));
saved.close();
assert.ok(!csv.body.includes('$2a$'), 'CSV never contains password hashes');
rmSync(dir, { recursive: true });

// --- production must not run on the built-in development secret (anyone could forge a session cookie with it) ---
const env = { NODE_ENV: process.env.NODE_ENV, SESSION_SECRET: process.env.SESSION_SECRET };
const setEnv = (k, v) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
process.env.NODE_ENV = 'production';
delete process.env.SESSION_SECRET;
assert.throws(() => build({ banana, quotes }), /SESSION_SECRET/, 'production without a secret refuses to start');
process.env.SESSION_SECRET = 'too-short';
assert.throws(() => build({ banana, quotes }), /SESSION_SECRET/, 'a short secret is refused too');
process.env.SESSION_SECRET = 'x'.repeat(32);
await build({ banana, quotes }).close(); // a proper secret starts fine
process.env.NODE_ENV = 'development';
delete process.env.SESSION_SECRET;
await build({ banana, quotes }).close(); // development keeps the convenient built-in secret
setEnv('NODE_ENV', env.NODE_ENV); setEnv('SESSION_SECRET', env.SESSION_SECRET);

// --- CSV formula injection ---
assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
assert.equal(csvCell('+1'), "'+1");
assert.equal(csvCell('a,b'), '"a,b"');
assert.equal(csvCell(null), '');

console.log('security ok');
for (const a of [app, prod, short, lock, a1, a2, proxied, direct, live]) await a.close();
