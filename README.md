# Banana Game

**Banana Mastermind**: a code-breaking game built on the **Banana API** (https://marcconrad.com/uob/banana/doc.php).
The secret 4-digit code is made of the solution digits of four Banana API puzzles, fetched by the server. The player solves the four puzzle pictures (each banana hides one digit), enters the code and gets pegs after each guess: a filled green peg = right digit in the right place, a hollow yellow peg = right digit in the wrong place.

Stack: **Fastify** (backend) · **React + Vite** (frontend) · **Tailwind CSS v4** (styling).

## Features

- **Three levels** (per code): Easy 10 guesses / 3 min (×1), Normal 8 guesses / 2 min (×2), Hard 6 guesses / 90 s (×3); the server enforces the time limit.
- **Scoring:** (100 + 10 per unused guess + seconds left) × level, +25% per code cracked in a row (max +100%). 3 lives: running out of guesses or time costs one.
- **Power-ups:** reveal a digit ×2 per game (halves that code's points; the digit is filled in and its puzzle is marked 🔍) and a free new code ×1. The four puzzle pictures are on screen while a code is played (one large picture at a time, with a tab per digit); when a code is over, they are shown again with their digits.
- **Live leaderboard and activity feed** pushed to every player (Server-Sent Events).
- **Accounts:** name, username, password + confirmation with validation and a strength meter; avatar, statistics and badges (First Banana, Sharp Mind, Hot Streak, Veteran).
- **Motivational quote** after each game (ZenQuotes, with local fallback), Banana API latency shown on screen.
- **Sound effects and animations** for correct / wrong / time running out (muteable).
- **Admin panel** (players, login history, CSV export) and a **public JSON API** for other apps.

## Run

Needs Node 18+ and internet access (Banana API and ZenQuotes are called live). Use two terminals.

```bash
# 1) API on :3001
cd server && npm install && npm start

# 2) Frontend on :5173 (proxies /api to :3001)
cd client && npm install && npm run dev
```

Open http://localhost:5173, create an account, pick a level and play. Type digits on the keyboard (or the on-screen keypad), Backspace to delete, Enter to guess.

**Make an admin** (there is deliberately no way to become admin from the website): register normally, stop the server, run
`cd server && npm run make-admin -- <username>`, then start it again. An "admin" link appears after the next login.

**Tests:** `cd server && npm test` (six test files, no network needed: external services are injected) and `cd client && npm test`.

**Configuration (environment variables)**

| Variable | Default | Purpose |
|---|---|---|
| `SESSION_SECRET` | dev value | Signs session cookies. Needs 32+ characters; with `NODE_ENV=production` the server refuses to start without it. |
| `NODE_ENV=production` | | Marks cookies `Secure` (needs HTTPS) |
| `ALLOWED_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Web-app origins allowed to make state-changing requests |
| `TRUST_PROXY` | off | Set to `true` behind a reverse proxy, so the login and sign-up limits use the real client address (`X-Forwarded-For`). Leave it off when the server is reached directly, or the header could be forged. |

Accounts, scores, stats and login history are stored in **SQLite** (`server/data.db`, gitignored), using Node's built-in `node:sqlite`, so there is no database server to install. Four tables: `users` (lowercase username as primary key, bcrypt hash, role limited to `player`/`admin` by a CHECK constraint), `best` and `stats` (each linked to `users` by a foreign key, so the database refuses a score for an account that does not exist), and `login_history`. The app keeps the same data in memory for fast reads; every change is written to the database first, so a change the database refuses never reaches memory, and a restart reads everything back. The login history keeps the last 200 attempts and drops failed ones first, so a flood of failures cannot erase a real login. An old `data.json` from the earlier JSON-file version is imported once, on the first start, into an empty database. Game sessions are in memory. Node 22 calls `node:sqlite` experimental, so the npm scripts hide that warning.

## Project structure

```
server/
  app.js            wires everything together (no logic)
  config.js         game constants            validation.js   registration rules
  store.js          SQLite: accounts, scores  profile.js       stats + badge rules (pure functions)
  events.js         server pub/sub + SSE      game.js         timing and scoring rules
  security.js       CSRF, origin check, headers, login limiter
  services/         banana.js (timeout, cache, circuit breaker) · quotes.js (ZenQuotes) · http.js
  routes/           auth.js · game.js · profile.js · admin.js · public.js
  make-admin.js     offline admin promotion
  test*.js          tests (core, resilience, security, profile)
client/src/
  App.jsx           screens (menu, game, profile, admin)    Landing.jsx   login / register
  events.js         client pub/sub (CustomEvent)            feedback.js   sound subscribers
  sound.js          Web Audio music + effects
```

## API

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/register` | no | `{name, username, password, confirm}`; per-field errors in `fields` |
| POST | `/api/login` | no | `{username, password}`; 429 after 5 failures |
| POST | `/api/logout` | yes | destroy session |
| GET | `/api/me` | no | current user, role, avatar, `csrfToken` |
| POST | `/api/game` | yes | `{difficulty}` starts a game |
| GET | `/api/round` | yes | current code (same one after reload, never containing the secret) or a new one |
| GET | `/api/puzzle/:index?v=<code id>` | yes | the PNG for one digit of the current code, downloaded by the server from the Banana host; the Banana link itself never reaches the browser; 404 for a wrong index or an old code id, 502 if the picture host is down |
| POST | `/api/guess` | yes | `{guess:[d,d,d,d]}` returns pegs `{exact, partial}`; when the code ends: result, points, `newBadges`, `quote` at game over. `{timeout:true}` reports the clock running out |
| POST | `/api/hint`, `/api/skip` | yes | power-ups: reveal a digit / new code |
| GET/POST | `/api/profile` | yes | stats, badges, avatar |
| GET | `/api/leaderboard` | yes | top 10 |
| GET | `/api/events` | yes | Server-Sent Events: `leaderboard`, `activity` |
| GET | `/api/admin/players`, `/api/admin/export.csv` | admin | players, login history, CSV |
| GET | `/api/v1/scores` | **public** | leaderboard for other apps (CORS open) |
| GET | `/api/v1/status` | **public** | Banana API circuit state, cache size, last latency |

All state-changing requests from a logged-in user need the `X-CSRF-Token` header.

## The four themes (notes for the video)

### 1. Version control and code organisation
- Server split by responsibility (config, store, events, game rules, services, routes); `app.js` only wires. The Banana API client knows nothing about HTTP routes, and the scoring rules know nothing about Fastify, so each part can be tested alone.
- Work was done on feature branches (`feature/countdown-timer`, `feature/landing-page`, `feature/registration-validation`, `feature/game-modes`, `refactor/server-modules`, `feature/api-resilience`, `feature/security`, `feature/event-feedback`, `feature/player-profile`), each with small commits and tests. See `git log --graph --oneline --all`.
- Alternatives to discuss: one big file (what `app.js` used to be: 212 lines), a framework such as NestJS/Laravel (more conventions and built-in security, more weight), a monorepo tool.

### 2. Event-driven programming
- **Browser events:** clicks, keyboard digits, form submit, `img onLoad`, timers (`setInterval` countdown, 5 s warning).
- **Client pub/sub** (`events.js`): `emit('puzzle:completed')` is published once when a code ends; the sound effects, the green/red board animation and the game-over handling each subscribe on their own. Also `guess:submitted`, `time:warning`, `powerup:used`, `badge:earned`, `session:expired`.
- **Server pub/sub** (`events.js`): the game rules emit `answer`, `score`, `streak`, `game:over`, `badge`; subscribers update statistics and badges, the leaderboard, and push to browsers over **Server-Sent Events**. The rules do not know who listens. A subscriber that throws is logged and skipped, so it cannot break the answer being settled or the subscribers after it; a browser connection that has gone away is dropped. Event streams are closed when their session logs out, logs in again or hits the absolute lifetime, and no stream lives longer than the 15-minute session timeout (the browser reconnects, and an expired session is refused then). `test-events.js` covers the bus.
- **Network failure handling:** fetch errors give a readable message; the event stream shows "reconnecting" and the browser retries by itself.
- Alternatives: polling (simple, wasteful), WebSockets (two-way, more setup than needed for one-way updates).

### 3. Interoperability
- **Consumes** the Banana API (JSON over HTTPS, plain `out=json`: about 100 bytes per call, four calls in parallel per code). The docs also offer `out=csv` (small, but less typed to validate) and `base64=yes` (puts the whole PNG, about 60 KB, into every call and into the digit cache); both were rejected. The player solves each puzzle from its picture, and the image link in the response is the catch: **the Banana filename ends in the solution digit** (`…n96.png` is the puzzle whose answer is 6; the last digit matched in 25 of 25 samples), so the browser must never see it. The server keeps the validated link (https and a Banana host only), downloads the PNG itself (`getImage` in `services/banana.js`: 5 s timeout, redirects refused, PNG only, 1 MB cap, small cache) and serves it from its own `/api/puzzle/:index` route under an opaque URL tied to the current code. Side effects: the browser never contacts the Banana host, so the player's IP address is not revealed to it, and a picture-host outage gives a clean 502 while the digits still work (the pegs remain). Cost: the server carries about 40 KB per picture. The game also consumes ZenQuotes (REST/JSON). Both services run on other people's systems in other stacks; the only contract is HTTP + JSON.
- **Pitfall found while adding the pictures:** `@fastify/session` saves the session on every response, so a slow request writes back the copy it loaded at the start. The picture route can take a second (it downloads), so a reveal or a guess made meanwhile was undone. The route now reads what it needs and drops its copy of the session; `test.js` has a regression test (slow download plus a reveal in between) that failed before the fix.
- **Parallel requests:** the same race let a script send many guesses at once and have them counted as one, beating the attempt limit. Routes that change the game now go through a per-session queue (`server/serialise.js`): one request at a time per session, and the session is reloaded before each one runs. It holds inside one server process; several servers would need a shared session store. `test.js` fires 10 reveals and 20 guesses together and expects exactly the allowed number.
- **Resilience:** request timeouts, response validation, a 40-digit cache used when the API fails (a code can be made of live and cached digits), a circuit breaker (3 failures, 30 s cooldown), a 60 s quote cache and local fallback quotes. Latency is measured and shown. `npm test` proves each behaviour with a fake `fetch`.
- **Provides** an API: `/api/v1/scores` and `/api/v1/status` return JSON for any other site or app, CORS enabled, versioned, and exposing only short display names ("Ann L.", first name and last initial, never the full real name) and scores. Players see each other the same way on the leaderboard and activity feed.
- REST + JSON vs SOAP + XML: JSON parses natively in JavaScript and the data is simple; SOAP adds formal contracts and tooling that this project does not need.

### 4. Virtual identity and security
- **Authentication:** bcrypt password hashes (never plain text), server-side sessions with an `httpOnly`, `SameSite=Lax` cookie (`Secure` in production), session ID regenerated at login (session fixation), 15-minute inactivity timeout plus an 8-hour absolute lifetime (`sessionMaxMs`, so an active or stolen session cannot live for ever), login lockout after 5 failures per username and address and after 20 failures per address across all usernames (password spraying), same response time for unknown users. Registration accepts text fields only (anything else is a 400, not a crash), re-checks the username after the slow bcrypt hash so two sign-ups at the same moment cannot overwrite each other, and allows 10 new accounts per address per hour. A player can start 60 codes per hour (`codesPerHour`), which a person never reaches but a solver script farming the leaderboard does.
- **Authorisation (RBAC):** `player` and `admin`; the role is read from the stored account on every request and `/api/admin/*` returns 403 for players (401 for anonymous). Admin can only be granted offline with `npm run make-admin`.
- **CSRF:** synchroniser token per session in `X-CSRF-Token`, plus an Origin allow-list; a forged cross-site request has the cookie but not the token.
- **Other controls:** server-side validation of every input, password-strength meter (advisory), login history, CSV export protected against spreadsheet formula injection, no hashes or usernames in any API response, nosniff / frame / referrer headers.
- Alternatives: JWT (stateless, harder to revoke), OAuth/OpenID Connect (no password to store, depends on a provider), 2FA (not implemented here: a second factor such as TOTP would be the next step). Known limits: sessions and the login limiter are in memory (single server only), there is no email verification or password reset.

## Not implemented

Two-factor authentication, a daily challenge, a database server (SQLite in one file instead; fine for one server process), HTTPS termination (use a reverse proxy).

## Code from others / acknowledgements

- Banana API: Marc Conrad, University of Bedfordshire (https://marcconrad.com/uob/banana/). Quotes: ZenQuotes (https://zenquotes.io/), credited in the UI as their terms ask.
- Libraries: Fastify, @fastify/cookie, @fastify/session, bcryptjs, React, Vite, Tailwind CSS (used per their docs).
- Code was written with help from an AI coding agent. Every source file says so in a comment on its first line.
