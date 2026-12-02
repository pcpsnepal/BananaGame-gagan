// Written with help from an AI coding agent.
// Virtual identity: registration, login (bcrypt + session cookie), logout, roles.
import bcrypt from 'bcryptjs';
import { validateRegistration } from '../validation.js';
import { newCsrfToken } from '../security.js';
import { DEFAULT_AVATAR } from '../profile.js';

// preHandler for routes that need a logged-in user. The user comes from the server-side session, never from the request body.
export const requireLogin = async (req, reply) => {
  if (!req.session.user) return reply.code(401).send({ error: 'login required' });
};

// Role-based access control: the role is read from the stored account on every request, so a demotion takes effect at once.
// Hiding a link in the UI is not protection; this is.
export const requireRole = (store, role) => async (req, reply) => {
  if (!req.session.user) return reply.code(401).send({ error: 'login required' });
  if (store.roleOf(req.session.user) !== role) return reply.code(403).send({ error: 'forbidden' });
};

// Compared against when the username does not exist, so "unknown user" and "wrong password" take the same time.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);
const clean = (s) => String(s).replace(/[^\w.@-]/g, '?').slice(0, 20); // safe to store in the login history

export function authRoutes(app, { store, events, limiter, ipLimiter, registerLimiter }) {
  const { users, save } = store;
  const identity = (req, key) => ({ user: key, name: users.get(key).name, avatar: store.avatarOf(key), role: store.roleOf(key), csrfToken: req.session.csrf });

  app.post('/api/register', async (req, reply) => {
    // Every account costs a bcrypt hash and a stored record, so one address may only create so many (counts successes only).
    if (registerLimiter.blocked(req.ip)) return reply.code(429).header('Retry-After', registerLimiter.retryAfterSec(req.ip)).send({ error: 'Too many accounts created from this address. Try again later.' });
    const fields = validateRegistration(req.body ?? {});
    const key = String(req.body?.username ?? '').trim().toLowerCase();
    if (!fields.username && users.has(key)) fields.username = 'That username is taken';
    if (Object.keys(fields).length) return reply.code(Object.values(fields).includes('That username is taken') ? 409 : 400).send({ error: Object.values(fields)[0], fields });
    const { name, username, password } = req.body;
    const hash = await bcrypt.hash(password, 10);
    // Hashing takes time, so someone else may have taken the name meanwhile. Check again with no await before the write.
    if (users.has(key)) return reply.code(409).send({ error: 'That username is taken', fields: { username: 'That username is taken' } });
    users.set(key, { username: username.trim(), name: name.trim(), hash, role: 'player', avatar: DEFAULT_AVATAR });
    registerLimiter.fail(req.ip); // the limiter counts events: this is one more account
    save();
    events.closeFor(req.session.sessionId); // streams opened by the old session
    await req.session.regenerate();
    req.session.user = key;
    req.session.loginAt = Date.now(); // for the absolute session lifetime (security.js)
    req.session.csrf = newCsrfToken();
    store.recordLogin({ username: clean(key), success: true, ip: req.ip });
    return identity(req, key);
  });

  app.post('/api/login', async (req, reply) => {
    const { username, password } = req.body ?? {};
    const key = String(username ?? '').trim().toLowerCase();
    const attempt = `${req.ip}|${key.slice(0, 20)}`;
    // Two limits: one username from one address, and one address across all usernames (password spraying).
    const [lockedBy, lockedKey] = [[limiter, attempt], [ipLimiter, req.ip]].find(([l, k]) => l.blocked(k)) ?? [];
    if (lockedBy) {
      const wait = lockedBy.retryAfterSec(lockedKey);
      store.recordLogin({ username: clean(key), success: false, ip: req.ip, note: 'locked out' });
      return reply.code(429).header('Retry-After', wait).send({ error: `Too many failed attempts. Try again in ${Math.ceil(wait / 60)} minute(s).` });
    }
    const u = users.get(key);
    const match = await bcrypt.compare(String(password ?? ''), u?.hash ?? DUMMY_HASH);
    if (!u || !match) {
      limiter.fail(attempt);
      ipLimiter.fail(req.ip);
      store.recordLogin({ username: clean(key), success: false, ip: req.ip });
      return reply.code(401).send({ error: 'Wrong username or password' });
    }
    limiter.reset(attempt);
    events.closeFor(req.session.sessionId);
    await req.session.regenerate(); // fresh session id: prevents session fixation
    req.session.user = key;
    req.session.loginAt = Date.now();
    req.session.csrf = newCsrfToken(); // and a fresh CSRF token
    store.recordLogin({ username: clean(key), success: true, ip: req.ip });
    return identity(req, key);
  });

  app.post('/api/logout', async (req) => { events.closeFor(req.session.sessionId); await req.session.destroy(); return { ok: true }; });

  app.get('/api/me', async (req) => {
    const key = req.session.user;
    return key && users.has(key) ? identity(req, key) : { user: null, name: null, role: null, csrfToken: null };
  });
}
