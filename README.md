# relay.

A minimal, username-based messaging site built for old hardware.

**Philosophy: the server can be modern; the client must be ancient.**

Relay is plain HTML, ES5 JavaScript and simple CSS on the front end. It talks to a small REST API on Vercel Functions, which stores data in Supabase PostgreSQL. The browser never loads a framework, a font, an image, a tracking script or a Supabase key.

![Login screen](docs/screenshots/login.png)

## What is included

- Username + password accounts. Usernames are unique without regard to case. No email or phone is needed.
- Exact, case-insensitive username search.
- One-to-one conversations with duplicate-pair protection.
- Sending, receiving, timestamps, a 30-message first page and "Load older messages".
- Unread counts with HTTP polling (about every 4 seconds in a chat, 5 seconds on the home screen).
- Polling pauses when the tab is hidden, when the device is offline, or when the user leaves the screen.
- Change password, log out, block/unblock and report.
- Account settings, blocked-user list and a compact report dialog.

Out of scope by design: groups, calls, media, stickers, GIFs, AI, stories, channels, feeds, push notifications and profile customisation.

| Home | Chat |
| --- | --- |
| ![Home screen](docs/screenshots/home.png) | ![Chat screen](docs/screenshots/chat.png) |

## Project structure

```text
public/
  index.html      single HTML shell for all screens
  style.css       one small stylesheet
  app.js          ES5 client (XHR + callbacks)
api/
  auth/           register, login, logout, session, password
  users/          search, block, report
  conversations/  list/open, [id]/messages, [id]/read
lib/
  database.js     server-only Supabase client (relay schema)
  auth.js         scrypt hashing, sessions, cookies, auth lookup
  validation.js   usernames, passwords, messages, reports, cursors
  rate-limit.js   database-backed fixed-window limiter
  http.js         JSON responses, CSRF header check, errors
supabase/
  schema.sql      tables, indexes, functions, RLS and grants
scripts/
  dev-server.js   local static + API server (Vercel-compatible handlers)
  check.js        ES5 parse, syntax, JSON, asset and legacy-hostile CSS checks
  measure.js      raw / gzip / Brotli client sizes
  smoke.js        end-to-end API smoke test
vercel.json       static output, function region, security and cache headers
.env.example      variable names only
```

There are 11 API route files. The only runtime dependency is `@supabase/supabase-js` (server-side). `acorn` is a dev dependency used by `npm run check` to enforce ES5 parsing.

## Quick start (local)

Requirements: Node.js 20 or newer, npm, and a Supabase project with `supabase/schema.sql` applied.

```bash
npm install
cp .env.example .env.local
# Fill in SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local
npm run dev
```

Open `http://localhost:3000`.

Local tests and measurements:

```bash
npm run check      # ES5 parse, server syntax, JSON, required files, CSS guardrails, raw size
npm run measure    # raw / gzip / Brotli size of index.html, style.css, app.js
npm run smoke      # requires `npm run dev` in another terminal; creates 4 temporary smoke* users
```

The smoke test prints the created usernames. Delete them in the Supabase SQL Editor when finished:

```sql
delete from relay.users where username_normalized like 'smoke%';
delete from relay.rate_limits;
delete from relay.login_failures;
```

`npm run smoke` takes 1–3 minutes because it deliberately fills one minute's send budget to prove rate limiting and pagination. It targets `http://127.0.0.1:3000` by default; set `RELAY_BASE_URL` to test another reachable deployment.

## Environment variables

| Name | Where | Purpose |
| --- | --- | --- |
| `SUPABASE_URL` | Local `.env.local`; Vercel project env | Project URL, for example `https://<ref>.supabase.co`. |
| `SUPABASE_SERVICE_ROLE_KEY` | Local `.env.local`; Vercel project env | Server-only service role key. Never put it in `public/`, HTML, client JS or a commit. |
| `PORT` | Optional, local only | Local dev server port (default `3000`). Vercel ignores it. |

No Supabase anon/publishable key is needed in the browser, and none is shipped. All database access goes through `/api/*` on the server.

`.env.local` is ignored by Git. `.env.example` contains names and placeholders only. The working copy of `.env.local` in this workspace holds the live credentials and is not part of the source to publish.

## Supabase database

Relay uses a dedicated **`relay` schema** inside the connected Supabase project. The account's free plan was already at its limit of two active projects when Relay was built, so creating a third project was not possible. Existing tables and data in the project's `public` schema were not changed. To move Relay to another project, apply `supabase/schema.sql` there and update the two environment variables.

Apply [`supabase/schema.sql`](supabase/schema.sql) in the Supabase SQL Editor. It is safe for a fresh project and re-runnable for the objects it creates. It:

- creates tables `relay.users`, `relay.conversations`, `relay.messages`, `relay.sessions`, `relay.blocks`, `relay.reports`, `relay.login_failures` and `relay.rate_limits`;
- adds a case-insensitive unique key through `username_normalized` (lowercase username);
- orders each conversation's two user ids (`user_1_id < user_2_id`) and adds a unique pair constraint, so the same two people cannot get duplicate conversations;
- adds indexes for username lookup, conversation membership, message retrieval by `(conversation_id, id)` and `(conversation_id, created_at)`, unread messages, sessions, blocks, reports, login failures and rate-limit windows;
- adds server-only SQL functions: `relay_rate_hit`, `relay_list_conversations`, `relay_auth_user`, `relay_get_messages`, `relay_send_message`, `relay_open_conversation`, `relay_mark_read`;
- enables Row Level Security on all eight tables;
- revokes table, sequence and function access from `public`, `anon` and `authenticated`, and grants it only to `service_role`;
- exposes the `relay` schema to PostgREST by setting `pgrst.db_schemas = 'public, graphql_public, relay'` on `authenticator`. If your project already exposes other schemas, append `, relay` to that existing list instead of replacing it.

### Row Level Security

RLS is enabled on every table. There are no `anon` or `authenticated` policies, so a direct PostgREST request with a publishable/anon key cannot read or write Relay rows. The only permissive policies are for `service_role`, which is used exclusively by Vercel Functions. Every SQL function is `security definer`, checks membership using the authenticated user id passed by the server, and is executable only by `service_role`. The API never trusts a user id sent by the browser.

## API overview

All responses are JSON. Error responses use `{ "error": "message", "code": "OPTIONAL_CODE" }`. Mutating requests must include `Content-Type: application/json` and `X-Requested-With: relay`; the client always sends both.

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/api/auth/register` | Create an account and start a session. |
| `POST` | `/api/auth/login` | Log in with username + password. |
| `POST` | `/api/auth/logout` | Delete the current session and clear the cookie. |
| `GET` | `/api/auth/session` | Return `{ user: { username } }` or 401. |
| `POST` | `/api/auth/password` | Verify current password, set a new one, revoke every old session, issue a fresh cookie. |
| `GET` | `/api/users/search?username=...` | Exact case-insensitive search; returns `{ user: { username, blockedByMe } }` or `{ user: null }`. |
| `GET` | `/api/users/block` | List blocked usernames. |
| `POST` | `/api/users/block` | `{ username, action: "block" \| "unblock" }`. |
| `POST` | `/api/users/report` | `{ username, reason, details? }`; reasons: `spam`, `harassment`, `impersonation`, `other`. |
| `GET` | `/api/conversations` | Recent conversations with last message, unread count and block state. |
| `POST` | `/api/conversations` | `{ username }`; open or create the unique pair. |
| `GET` | `/api/conversations/:id/messages` | Initial/latest page (`?limit=30`), older page (`?before=<id>&limit=30`) or incremental poll (`?after=<id>&limit=100`). `after=0` is valid. |
| `POST` | `/api/conversations/:id/messages` | `{ body }`; 1–2,000 characters, membership and block checks, insert. |
| `POST` | `/api/conversations/:id/read` | `{ upToId? }`; mark the other person's messages as read. |

Representative response shapes:

```json
{ "user": { "username": "alex" } }
{ "conversation": { "id": "5", "username": "alex", "blockedByMe": false, "blockedByOther": false } }
{ "messages": [{ "id": "67", "body": "hey", "createdAt": "2026-12-30T19:40:28.269435+00:00", "mine": false }], "hasMore": false, "blockedByMe": false, "blockedByOther": false }
{ "conversations": [{ "id": "5", "username": "alex", "lastMessage": "hey", "lastMessageAt": "2026-12-30T19:40:28.269435+00:00", "lastFromMe": false, "unreadCount": 1, "blockedByMe": false, "blockedByOther": false }], "unreadTotal": 1 }
```

## Security model

- **Passwords:** `crypto.scrypt` with a random 16-byte salt, `N=16384`, `r=8`, `p=1`, 64-byte derived key. Stored as `scrypt$N$r$p$salt$hash`. Plaintext passwords are never stored or logged. Unknown usernames still run a dummy scrypt verification so missing-account timing is similar to a wrong password.
- **Sessions:** 32 random bytes, base64url, sent in an `HttpOnly; SameSite=Lax` cookie named `relay_sid`; `Secure` is added on HTTPS. Only the SHA-256 hash of the token is stored. Sessions expire after 30 days. Password change revokes every session for the user, then creates one new session for the current browser. Logout deletes the session row and clears the cookie.
- **CSRF:** state-changing endpoints require `X-Requested-With: relay`, reject non-JSON bodies, and rely on `SameSite=Lax`. Cross-origin sites cannot add the custom header without a CORS preflight, and Relay sends no CORS allow headers.
- **Authorization:** `/api/conversations/:id/*` returns 404 to anyone who is not one of the two members. Messages, read receipts and conversation opening are checked inside SQL functions using the session's user id. The browser never supplies a user id.
- **XSS and injection:** the client writes message bodies and usernames with `textContent`, never `innerHTML`; the API returns JSON only; the page sends a strict Content Security Policy with no inline scripts/styles. Usernames are restricted to `[A-Za-z0-9_]{3,20}`, reserved names (`admin`, `relay`, `support`, `moderator`, etc.) are refused, and lookup uses a separate `username_normalized` column. Database access uses the Supabase query builder and typed function parameters, not string-built SQL.
- **Input validation:** username, password (8–128 characters), message (1–2,000 characters after trim), report reason/details (max 500), ids and cursors are validated on the server. Request bodies over 16 KB are rejected.
- **Rate limiting:** limits are stored in Postgres and enforced atomically by `relay.relay_rate_hit`, so they work across serverless instances:
  - register: 20 per hour per IP;
  - login: 30 per 5 minutes per IP, plus 8 failures per username+IP in 15 minutes and 30 failures per IP in 15 minutes;
  - username search: 60 per minute per user;
  - opening conversations: 30 per minute per user; listing: 120 per minute per user;
  - loading messages: 180 per minute per user; sending: 30 per minute per user; read receipts: 120 per minute per user;
  - password change: 5 per 15 minutes per user; blocking: 30 per minute per user; reports: 20 per hour per user.
  - Failed attempts also consume send budget. Limits are fixed-window, so a burst can straddle a boundary.
- **Blocking:** a block applies in both directions: neither person can send or open a new conversation while it exists. Existing history stays visible. The blocker sees "You blocked this user"; the other person sees a neutral "This user cannot receive messages right now."
- **Headers:** CSP, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer` on static responses; API responses add `Cache-Control: no-store`. HTTPS is provided by Vercel.

Not included: email verification, password reset by email, account deletion, CAPTCHA, admin moderation UI or encrypted messaging at rest beyond the database provider's disk encryption. Reports are stored for manual review in `relay.reports`. A production launch should add an operator process for reports and consider a second factor for high-value accounts.

## Deployment on Vercel

1. Push this project to a Git repository and import it in Vercel. No build command is needed; `vercel.json` sets `outputDirectory` to `public` and keeps `api/**/*.js` as Node serverless functions.
2. Add `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in **Project → Settings → Environment Variables** for Production, Preview and Development. Do not add a `NEXT_PUBLIC_` variable for the service key.
3. Ensure `supabase/schema.sql` has been applied to the target Supabase project.
4. Deploy. Vercel supplies HTTPS, automatic gzip/Brotli compression and function execution.

`vercel.json` also sets:

- function region `bom1` (Mumbai), chosen to sit next to the current Supabase project in `ap-south-1`. Change this if you move the database;
- function `maxDuration: 10`;
- `Cache-Control: public, max-age=3600` for `/style.css` and `/app.js`, and `public, max-age=0, must-revalidate` for `/`;
- CSP, `X-Content-Type-Options`, `X-Frame-Options` and `Referrer-Policy` headers.

Cache busting: `index.html` loads `/style.css?v=1` and `/app.js?v=1`. Bump that number whenever either file changes so browsers fetch the new copy before the one-hour cache expires.

CLI alternative after `npm i -g vercel` and `vercel login`:

```bash
vercel          # preview deployment
vercel --prod   # production deployment
```

This workspace has the Vercel configuration and local verification, but no live Vercel deployment was made.

## Performance

### Static client transfer size

Measured with `npm run measure` (Node's zlib; gzip level 9, Brotli quality 11):

| File | Raw | Gzip | Brotli |
| --- | ---: | ---: | ---: |
| `index.html` | 7.87 KB | 2.09 KB | 1.62 KB |
| `style.css` | 15.83 KB | 3.44 KB | 2.92 KB |
| `app.js` | 45.97 KB | 9.45 KB | 8.17 KB |
| **Total** | **69.67 KB** | **14.98 KB** | **12.70 KB** |

That is three requests for the whole app (one HTML, one CSS, one JS; favicon is a data URI). The compressed transfer is about 15 KB over gzip and 13 KB over Brotli, well below the 100 KB target. Vercel compresses static and API responses automatically when the client supports it; the local dev server gzips static files and returns 304 for matching ETags.

### API response sizes

Measured by `npm run smoke` against the local server (uncompressed JSON bytes; Vercel adds gzip/Brotli on the wire):

| Response | JSON size |
| --- | ---: |
| `GET /api/conversations` (one conversation) | 228 bytes |
| `GET /api/conversations/:id/messages?limit=30` (30 messages) | 2,971 bytes |
| `POST /api/conversations/:id/messages` (one message) | 102 bytes |

The client loads only 30 messages at first, compares the conversation-list JSON signature before touching the DOM, and appends only unseen message ids. Mark-read calls happen only after new incoming messages, not on every poll.

### Server round trips

The hot paths were reduced after measuring the first working build:

- auth = one RPC (`relay_auth_user`) instead of separate session + user queries;
- message poll/load = auth RPC + rate-limit RPC + `relay_get_messages` (membership, page, block state in one function);
- send = auth RPC + rate-limit RPC + `relay_send_message` (membership, both block checks, insert);
- open conversation = auth RPC + rate-limit RPC + `relay_open_conversation`.

On the build sandbox, where each trip to the Mumbai Supabase project took roughly 0.3–0.5 seconds, send latency dropped from about 2.7 seconds to about 0.9 seconds after this change. A poll still took about 1–1.6 seconds there. Those local numbers reflect sandbox → Mumbai latency, not Vercel latency; co-locating functions in `bom1` is intended to reduce the database round-trip cost in production.

### Front-end budget choices

- No frameworks, no build step, no external fonts, no images in the app and no analytics.
- No CSS variables, grid, gradients, animations or transitions. No CSS `@import`.
- ES5 syntax is enforced on `public/app.js` by `npm run check` using Acorn (`ecmaVersion: 5`). No `fetch`, `Promise`, arrow functions, template literals, `classList`, `dataset` or `closest`.
- Polling uses chained `setTimeout` only after the previous request finishes, so slow responses do not pile up requests. Backoff is 4/8/16/30 seconds after failures.
- The app uses a single HTML shell. Showing a screen toggles four sections; it does not reload the page or fetch a new document.

## Legacy browser compatibility

Design targets: iOS Safari on a 2012 iPad, desktop Safari from the same era, Firefox and Chrome from roughly 2008–2012, 1–2 GB RAM machines and slow links.

What is done for those targets:

- ES5-only client syntax; XHR with callbacks; ES5 array/object/string methods and `JSON`.
- Visible layout works without flexbox. Flexbox is used only as progressive enhancement for the search row, chat header, composer and blocked-user rows; the elements fall back to stacked/block layout in browsers that ignore it. Table layout is used for the top bars and conversation header.
- No `calc()`, `vh` units, CSS variables, grid, sticky positioning, transitions or animations. Chat height is set with a small JS function using `window.innerHeight`.
- Manual date formatting with a regex fallback for ISO timestamps, instead of `Intl` or `toLocaleTimeString`.
- Feature detection for `document.hidden` / `webkitHidden` and `navigator.onLine`. If visibility detection is unavailable, polling simply continues while the screen is open.
- Inputs use 16px font on screens up to 1024px wide to avoid iOS focus zoom.
- Touch and desktop both use normal buttons and form submits; Enter in the message field sends. No hover-only controls are required.
- Graceful errors: failed loads show a notice and retry with backoff; an expired session returns to the login screen with a message.

What is **not** verified:

- No physical 2012 iPad, iOS 5/6 Safari, old desktop Safari, Firefox 3.5 or Chrome from that era was available in this environment. Compatibility is a design and static-check result, not a claim of testing on those browsers.
- Modern Chromium was tested through the cloud preview at a desktop viewport (1024×659) and a mobile viewport (390×780), not legacy WebKit.
- Very old engines without `JSON`, `XMLHttpRequest` level 2, `textContent` or `addEventListener` are out of scope. IE8 and older are not supported.
- `position: fixed` overlays for the report dialog may scroll differently on iOS 5–6, though they remain usable.

## Testing performed

- `npm run check`: passes. It checks ES5 parsing of the client, `node --check` on all 20 server/dev JS files, JSON validity, required files and CSS guardrails. The static raw size is 69.67 KB.
- `npm run smoke`: **66 passed, 0 failed** on the final run. It covers registration validation, duplicate/reserved usernames, CSRF rejection, login failure + lockout, session lookup, search, unique conversations, send/poll/unread/read, the `after=0` first-message cursor, outsider access (404 for read/send/read-receipt), message length limits, blocking/unblocking in both directions, pagination (30 latest + older page), send rate limiting, reports, password change with session rotation, and logout.
- Browser flow in modern Chromium (cloud preview): register two users (desktop and 390px mobile viewport), search, open conversation, send with Enter, receive via polling, unread badge on the home screen, reply with the button, report dialog, block banner + disabled composer, blocked preview on home, settings blocked list, unblock, and re-enable composer. Console had no application errors; the only reported blocked script was a preview-proxy Cloudflare beacon, correctly stopped by Relay's CSP, plus an expected 401 from the initial session check.
- During browser testing, Relay's first-message case was found and fixed: polling after the first message in an empty chat used `after=0`, which the API wrongly rejected. `after=0` is now a valid cursor and has a smoke-test check.
- Not tested: real Vercel deployment, a physically slow network profile, physical legacy hardware, old Safari/Firefox/Chrome, and multi-instance serverless concurrency beyond the database-backed rate limit and unique constraints.

## Notes for operators

- Reports: inspect `relay.reports` joined to `relay.users` for reporter/reported usernames. There is no admin UI in the MVP.
- Rate limits and login failures are intentionally stored in the database so serverless instances share them. Cleanup of old windows/failures happens opportunistically.
- If you change `public/style.css` or `public/app.js`, bump `?v=1` in `public/index.html`.
- If you change database functions, update `supabase/schema.sql` as well as the live project so a fresh install stays reproducible.
