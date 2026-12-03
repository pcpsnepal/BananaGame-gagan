// Written with help from an AI coding agent.
// Event bus (publish/subscribe) plus the Server-Sent Events hub that pushes updates to browsers.
// Publishers (game logic) emit events; the subscribers below decide what to do. They do not know about each other.
import { EventEmitter } from 'node:events';
import { applyAnswer, applyGameOver, newStats, BADGES } from './profile.js';

// A subscriber that throws is logged and skipped: it can neither break the code that published the event
// (an answer being settled) nor stop the subscribers after it. Same for 'error', which keeps Node's default.
class SafeBus extends EventEmitter {
  emit(name, ...args) {
    if (name === 'error') return super.emit(name, ...args);
    const subscribers = this.rawListeners(name); // raw: a once() subscriber still removes itself
    for (const fn of subscribers) {
      try { fn.apply(this, args); } catch (err) { console.error(`'${String(name)}' subscriber failed:`, err); }
    }
    return subscribers.length > 0;
  }
}

export function createEvents(store, { streamMaxMs = Infinity } = {}) {
  const bus = new SafeBus();
  const clients = new Map(); // open SSE responses -> id of the session that opened them

  const broadcast = (event, data) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of [...clients.keys()]) { try { c.write(msg); } catch { clients.delete(c); } } // a connection that has gone away is dropped
  };

  bus.on('score', ({ user, score }) => {
    if (score <= (store.best.get(user) || 0)) return;
    store.best.set(user, score); // saved to the database by the store
    broadcast('leaderboard', store.top());
  });
  // Statistics and badges: update (the store saves to the database), and announce any badge that was just earned.
  const commit = (user, { stats, earned }) => {
    store.stats.set(user, stats);
    earned.forEach((badge) => bus.emit('badge', { user, badge }));
  };
  bus.on('answer', ({ user, ...a }) => commit(user, applyAnswer(store.stats.get(user) ?? newStats(), a)));
  bus.on('game:over', ({ user, score }) => commit(user, applyGameOver(store.stats.get(user) ?? newStats(), score)));
  bus.on('badge', ({ user, badge }) => broadcast('activity', { text: `🏅 ${store.publicNameOf(user)} earned ${BADGES[badge].name}` }));
  bus.on('game:over', ({ user, score, difficulty }) => broadcast('activity', { text: `${store.publicNameOf(user)} finished a ${difficulty} game with ${score} pts` }));
  bus.on('streak', ({ user, streak }) => broadcast('activity', { text: `🔥 ${store.publicNameOf(user)} is on a ${streak}-answer streak` }));

  // Attach one browser connection to the stream.
  const subscribe = (req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const raw = reply.raw;
    clients.set(raw, req.session?.sessionId);
    // A stream does not outlive the limit (the session timeout): the browser reconnects, and an expired session is refused then.
    const timer = streamMaxMs === Infinity ? null : setTimeout(() => { clients.delete(raw); raw.end(); }, streamMaxMs);
    timer?.unref();
    req.raw.on('close', () => { clients.delete(raw); clearTimeout(timer); });
  };

  // Close every stream a session opened (logout, new login, expiry): a dead session must stop receiving data.
  const closeFor = (sessionId) => {
    for (const [raw, id] of [...clients]) if (id === sessionId) { clients.delete(raw); raw.end(); }
  };

  return { bus, broadcast, subscribe, closeFor };
}
