// Written with help from an AI coding agent.
// Banana Game backend (Fastify). This file only wires the parts together:
//   config.js        constants                       validation.js    registration rules
//   store.js         accounts + best scores          events.js        pub/sub bus + Server-Sent Events
//   game.js          timing and scoring rules        services/banana  Banana API client (timeout, cache, breaker)
//                                                    services/quotes  ZenQuotes client (timeout, cache, local fallback)
//   routes/auth.js   virtual identity (bcrypt, session cookie, roles)   security.js  CSRF, origin check, headers, login limiter
//   routes/admin.js  admin-only: players, login history, CSV export
//   profile.js       stats + badge rules (pure)      routes/profile.js  profile page data, avatar
//   routes/game.js   game endpoints                  routes/public.js leaderboard, event stream, public /api/v1
// The Banana API call pattern follows the public docs; everything else was written with help from an AI coding agent.
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import session from '@fastify/session';
import { createStore } from './store.js';
import { createEvents } from './events.js';
import { createGame } from './game.js';
import { createBananaClient } from './services/banana.js';
import { createQuoteClient } from './services/quotes.js';
import { registerSecurity, createLoginLimiter } from './security.js';
import { authRoutes } from './routes/auth.js';
import { adminRoutes } from './routes/admin.js';
import { profileRoutes } from './routes/profile.js';
import { gameRoutes } from './routes/game.js';
import { publicRoutes } from './routes/public.js';

export { validateRegistration } from './validation.js';

// banana / quotes can be injected (tests do) so external services are never needed to run the suite.
export function build({
  timeLimitMs = null, // null: use each level's own time limit (tests pass a tiny value)
  dataFile = null, importFrom = null, banana = createBananaClient(), quotes = createQuoteClient(), // dataFile: SQLite file (null: in memory); importFrom: old JSON file to import once
  sessionTtlMs = 15 * 60 * 1000, // inactivity timeout: the cookie is renewed on every response, so it expires after 15 idle minutes
  secureCookies = process.env.NODE_ENV === 'production', // Secure cookies need HTTPS
  sessionMaxMs = 8 * 60 * 60 * 1000, // absolute lifetime: logged out this long after login even if never idle
  loginMaxFailures = 5, ipMaxFailures = loginMaxFailures * 4, loginWindowMs = 5 * 60 * 1000, // per (address, username) pair; per address across all usernames
  registerMax = 10, registerWindowMs = 60 * 60 * 1000, // new accounts per address per hour
  codesPerHour = 60, // new codes one player may start per hour (anti-farming)
  // Where the web app is served from when that differs from the API (the Vite dev server). Set ALLOWED_ORIGINS in production.
  allowedOrigins = (process.env.ALLOWED_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173').split(','),
  // Behind a reverse proxy, set TRUST_PROXY=true so the client address (for the login and sign-up limits) comes from X-Forwarded-For.
  // Leave it off when the server is reached directly: the header could then be forged.
  trustProxy = process.env.TRUST_PROXY === 'true',
} = {}) {
  const app = Fastify({ trustProxy });
  const store = createStore(dataFile, { importFrom });
  const events = createEvents(store, { streamMaxMs: sessionTtlMs });
  const game = createGame({ timeLimitMs, bus: events.bus });

  // The built-in secret is public (it is in this file), so production must bring its own or anyone could forge a session cookie.
  const secret = process.env.SESSION_SECRET;
  if (process.env.NODE_ENV === 'production' && !(secret?.length >= 32)) throw new Error('SESSION_SECRET (32+ characters) must be set in production');

  app.register(cookie);
  app.register(session, {
    secret: secret || 'dev-only-secret-change-me-it-must-be-32+chars',
    cookie: { secure: secureCookies, httpOnly: true, sameSite: 'lax', maxAge: sessionTtlMs },
    saveUninitialized: false,
  });

  registerSecurity(app, { allowedOrigins, sessionMaxMs, onSessionEnd: events.closeFor });
  authRoutes(app, {
    store,
    events,
    limiter: createLoginLimiter({ max: loginMaxFailures, windowMs: loginWindowMs }),
    ipLimiter: createLoginLimiter({ max: ipMaxFailures, windowMs: loginWindowMs }),
    registerLimiter: createLoginLimiter({ max: registerMax, windowMs: registerWindowMs }),
  });
  adminRoutes(app, { store });
  gameRoutes(app, { game, getDigits: banana.getDigits, getImage: banana.getImage, getQuote: quotes.getQuote, store, codeLimiter: createLoginLimiter({ max: codesPerHour, windowMs: 60 * 60 * 1000 }) });
  profileRoutes(app, { store });
  publicRoutes(app, { store, events, banana });

  return app;
}
