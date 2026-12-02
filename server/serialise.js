// Written with help from an AI coding agent.
// One game request at a time per session. The game lives in req.session, and @fastify/session saves the copy a request
// loaded when it started. So two requests in flight together both read the old state and the last save wins: 30 guesses
// sent at once counted as one. Here each request waits for the previous one from the same session to finish (its
// response is sent, so its save is done), then reloads the session, so it always starts from the latest state.
// Use on routes that read and change req.session.game, as route options: { onRequest: lock, onSend: unlock }.
// Not for slow routes that only read (the puzzle pictures): they would keep the player waiting.
const tails = new Map(); // session id -> promise that settles when the last request in line is done
const held = Symbol('held');
const MAX_HOLD_MS = 30_000; // a stuck request must not lock the player out for ever

async function enter(id) {
  const before = tails.get(id) ?? Promise.resolve();
  let leave;
  const mine = new Promise((resolve) => { leave = resolve; });
  const tail = before.then(() => mine);
  tails.set(id, tail);
  await before;
  const timer = setTimeout(leave, MAX_HOLD_MS);
  timer.unref();
  return () => { clearTimeout(timer); leave(); if (tails.get(id) === tail) tails.delete(id); };
}

// Runs after the session plugin has loaded the session, before the route handler.
export async function lock(req) {
  if (!req.session?.user) return; // not logged in: nothing to protect, requireLogin answers 401
  req[held] = await enter(req.session.sessionId);
  await req.session.reload(); // what was loaded before the wait may be out of date
}

// Runs after the session plugin has saved the session (and also when the handler failed).
export async function unlock(req, reply, payload) {
  req[held]?.();
  return payload;
}
