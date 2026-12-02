// Written with help from an AI coding agent.
// Game endpoints. The secret code stays in the server-side session; the browser never receives it until the code is over.
import { DIFF, CODE_LENGTH, LIVES, HINTS, SKIPS, MAX_REVEALS } from '../config.js';
import { requireLogin } from './auth.js';
import { BADGES } from '../profile.js';
import { scoreGuess } from '../game.js';
import { lock, unlock } from '../serialise.js';

export function gameRoutes(app, { game, getDigits, getImage, getQuote, store, codeLimiter }) {
  const auth = { preHandler: requireLogin };
  const play = { preHandler: requireLogin, onRequest: lock, onSend: unlock }; // routes that change the game: one request at a time per player
  const { limitMs, expired, view, settle, attemptsLeft } = game;

  // Start a new code: the secret is made of digits from the Banana API.
  async function withCode(g) {
    const c = await getDigits(CODE_LENGTH);
    return { ...g, secret: c.digits, images: c.images ?? [], api: { source: c.source, latencyMs: c.latencyMs }, history: [], revealed: [], hinted: false, issuedAt: Date.now() };
  }
  const unavailable = (reply) => reply.code(502).send({ error: 'Banana API unavailable' });
  // Hourly allowance of new codes per player: a person never reaches it, a solver script farming the leaderboard does.
  // Returns true (and answers 429) when the player has used it up; counted() records one more code.
  const overCap = (req, reply) => {
    const user = req.session.user;
    if (!codeLimiter.blocked(user)) return false;
    const wait = codeLimiter.retryAfterSec(user);
    reply.code(429).header('Retry-After', wait).send({ error: `You have played a lot of codes. Try again in ${Math.ceil(wait / 60)} minute(s).` });
    return true;
  };
  const counted = (req) => codeLimiter.fail(req.session.user); // the limiter counts events

  // Settle a code, then tell the player about badges it earned (stats are updated synchronously by the event subscribers).
  function settleAndAward(user, g, solved, timedOut) {
    const had = new Set(store.stats.get(user)?.badges ?? []);
    const { next, result } = settle(user, g, solved, timedOut);
    const newBadges = (store.stats.get(user)?.badges ?? []).filter((id) => !had.has(id)).map((id) => ({ id, ...BADGES[id] }));
    return { next, result: { ...result, newBadges } };
  }
  // When a game ends, attach a motivational quote (external API with local fallback).
  const finish = async (result) => (result.over ? { ...result, quote: await getQuote() } : result);

  app.post('/api/game', play, async (req, reply) => {
    const difficulty = req.body?.difficulty;
    if (!DIFF[difficulty]) return reply.code(400).send({ error: 'difficulty must be easy, normal or hard' });
    if (overCap(req, reply)) return reply;
    try {
      const g = await withCode({ difficulty, lives: LIVES, score: 0, streak: 0, bestStreak: 0, hints: HINTS, skips: SKIPS });
      counted(req);
      req.session.game = g;
      return view(g);
    } catch {
      return unavailable(reply);
    }
  });

  // Current code (the same one after a page reload, so reloading cannot dodge the timer) or a new one.
  app.get('/api/round', play, async (req, reply) => {
    let g = req.session.game;
    if (g && g.lives <= 0) g = req.session.game = null;
    if (!g) return reply.code(409).send({ error: 'no active game' });
    if (g.secret != null) {
      if (!expired(g)) return view(g);
      const { next, result } = settleAndAward(req.session.user, g, false, true);
      req.session.game = next;
      return { result: await finish(result) };
    }
    if (overCap(req, reply)) return reply;
    try {
      g = await withCode(g);
    } catch {
      return unavailable(reply);
    }
    counted(req);
    req.session.game = g;
    return view(g);
  });

  // The Banana puzzle picture for one digit of the player's current (or just finished) code. The server downloads it
  // and serves it from here, because the Banana filename ends in the solution digit and must not reach the browser.
  // `v` must match the code's id (see puzzleUrl in game.js), so an old URL never shows the next code's picture.
  app.get('/api/puzzle/:index', auth, async (req, reply) => {
    const g = req.session.game;
    const i = Number(req.params.index);
    if (!g || req.query.v !== String(g.issuedAt) || !Number.isInteger(i) || !g.images?.[i]) return reply.code(404).send({ error: 'no such puzzle' });
    const link = g.images[i];
    // This route only reads the session. Drop it now: @fastify/session saves on every response, and this request can be
    // slow (it may download the picture), so it would write its old copy back over a guess or reveal made in the meantime.
    req.session = {};
    try {
      const { type, body } = await getImage(link);
      return reply.header('Cache-Control', 'private, max-age=600').type(type).send(body);
    } catch {
      return reply.code(502).send({ error: 'puzzle picture unavailable' });
    }
  });

  // One guess: an array of CODE_LENGTH digits, or {timeout:true} when the browser's clock ran out.
  app.post('/api/guess', play, async (req, reply) => {
    const g = req.session.game;
    if (!g || g.secret == null) return reply.code(409).send({ error: 'no active code' });
    // The time limit is enforced here, not in the browser: a late guess counts as a timeout.
    // The client sends {timeout:true} when its countdown hits 0 (allowed 1s early for network/clock skew).
    const elapsed = Date.now() - g.issuedAt;
    const timedOut = elapsed > limitMs(g) || (req.body?.timeout === true && elapsed >= limitMs(g) - 1000);
    if (timedOut) {
      const { next, result } = settleAndAward(req.session.user, g, false, true);
      req.session.game = next;
      return finish(result);
    }
    const guess = req.body?.guess;
    if (!Array.isArray(guess) || guess.length !== CODE_LENGTH || !guess.every((d) => Number.isInteger(d) && d >= 0 && d <= 9)) {
      return reply.code(400).send({ error: `guess must be ${CODE_LENGTH} digits (0-9)` });
    }
    const feedback = scoreGuess(g.secret, guess);
    const withGuess = { ...g, history: [...g.history, { guess, ...feedback }] };
    const solved = feedback.exact === CODE_LENGTH;
    if (solved || attemptsLeft(withGuess) <= 0) {
      const { next, result } = settleAndAward(req.session.user, withGuess, solved, false);
      req.session.game = next;
      return finish(result);
    }
    req.session.game = withGuess;
    return { done: false, ...feedback, attemptsLeft: attemptsLeft(withGuess) };
  });

  // Power-up: reveal one digit of the code (up to MAX_REVEALS). Halves the points for this code.
  app.post('/api/hint', play, async (req, reply) => {
    const g = req.session.game;
    if (!g || g.secret == null || expired(g)) return reply.code(409).send({ error: 'no active code' });
    if (g.hints <= 0 || g.revealed.length >= MAX_REVEALS) return reply.code(409).send({ error: 'no reveal available' });
    const hidden = g.secret.map((_, i) => i).filter((i) => !g.revealed.some((r) => r.index === i));
    const index = hidden[Math.floor(Math.random() * hidden.length)];
    const revealed = [...g.revealed, { index, digit: g.secret[index] }];
    req.session.game = { ...g, hinted: true, hints: g.hints - 1, revealed };
    return { revealed, hints: g.hints - 1 };
  });

  // Power-up: swap the code for a new one, no life lost and the streak is kept.
  app.post('/api/skip', play, async (req, reply) => {
    const g = req.session.game;
    if (!g || g.secret == null || expired(g)) return reply.code(409).send({ error: 'no active code' });
    if (g.skips <= 0) return reply.code(409).send({ error: 'no skips left' });
    if (overCap(req, reply)) return reply;
    try {
      const n = await withCode({ ...g, skips: g.skips - 1 });
      counted(req);
      req.session.game = n;
      return view(n);
    } catch {
      return unavailable(reply);
    }
  });
}
