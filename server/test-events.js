// Written with help from an AI coding agent.
// Event bus tests: each subscriber does what the rules say, and one failing subscriber (or a dead browser connection)
// cannot break the code that published the event or the subscribers after it.
import assert from 'node:assert';
import { createStore } from './store.js';
import { createEvents } from './events.js';

function setup() {
  const store = createStore();
  store.users.set('ann', { username: 'Ann', name: 'Ann Lee', hash: 'x' });
  const ev = createEvents(store);
  const sent = [];
  // a fake browser connection; `write` can be replaced to simulate one that has gone away
  const browser = (write = (msg) => sent.push(msg)) => ev.subscribe({ raw: { on() {} } }, { hijack() {}, raw: { writeHead() {}, write } });
  return { store, ev, sent, browser };
}

// --- score: only a better score is kept, and the leaderboard is pushed to browsers ---
{
  const { store, ev, sent, browser } = setup();
  browser();
  ev.bus.emit('score', { user: 'ann', score: 50 });
  assert.equal(store.best.get('ann'), 50);
  assert.match(sent.at(-1), /^event: leaderboard/);
  sent.length = 0;
  ev.bus.emit('score', { user: 'ann', score: 40 });
  assert.equal(store.best.get('ann'), 50);
  assert.equal(sent.length, 0, 'a lower score changes nothing and announces nothing');
}

// --- answer: statistics update, and a new badge is announced ---
{
  const { store, ev, sent, browser } = setup();
  browser();
  ev.bus.emit('answer', { user: 'ann', correct: true, guesses: 2, streak: 1 });
  const s = store.stats.get('ann');
  assert.deepEqual([s.answered, s.correct], [1, 1]);
  assert.ok(s.badges.includes('first_banana') && s.badges.includes('sharp_mind'));
  assert.ok(sent.some((m) => m.includes('earned First Banana')), 'the badge reaches the activity feed');
  assert.ok(sent.every((m) => !m.includes('Lee')), 'other players see a short name (Ann L.), not the full real name');
}

// --- a subscriber that throws does not break the publisher or the subscribers after it ---
{
  const { store, ev } = setup();
  const ran = [];
  ev.bus.on('answer', () => { throw new Error('boom'); });
  ev.bus.on('answer', () => ran.push('after'));
  const log = console.error;
  console.error = () => {}; // the failure is logged for the operator; keep it out of the test output
  try {
    assert.doesNotThrow(() => ev.bus.emit('answer', { user: 'ann', correct: false, guesses: 1, streak: 0 }));
  } finally { console.error = log; }
  assert.deepEqual(ran, ['after']);
  assert.equal(store.stats.get('ann').answered, 1, 'the built-in statistics subscriber still did its job');
}

// --- a browser connection that has gone away does not stop the broadcast to the others ---
{
  const { ev, sent, browser } = setup();
  browser(() => { throw new Error('socket closed'); });
  browser();
  assert.doesNotThrow(() => ev.broadcast('activity', { text: 'x' }));
  assert.equal(sent.length, 1, 'the healthy browser still got the message');
  sent.length = 0;
  ev.broadcast('activity', { text: 'y' });
  assert.equal(sent.length, 1, 'and the dead connection was dropped, not retried');
}

// --- streams: a session's connections can be closed (logout), and no stream lives longer than the limit ---
{
  const { ev } = setup();
  const ended = [];
  const connect = (id) => ev.subscribe({ session: { sessionId: id }, raw: { on() {} } }, { hijack() {}, raw: { writeHead() {}, write() {}, end() { ended.push(id); } } });
  connect('a'); connect('b'); connect('a');
  ev.closeFor('a');
  assert.deepEqual(ended, ['a', 'a'], 'only that session\'s streams are closed');
}
{
  const ev = createEvents(createStore(), { streamMaxMs: 30 });
  let ended = false;
  ev.subscribe({ session: { sessionId: 'a' }, raw: { on() {} } }, { hijack() {}, raw: { writeHead() {}, write() {}, end() { ended = true; } } });
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(ended, true, 'a stream is closed at the age limit, so an expired session cannot keep receiving data');
}

console.log('events ok');
