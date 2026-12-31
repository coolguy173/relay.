'use strict';

// End-to-end API smoke test against a running Relay server.
// Usage:
//   1. npm run dev
//   2. npm run smoke
// It creates four temporary accounts named smokea_*, smokeb_*, smokec_*, smoked_*.
// Override the target with RELAY_BASE_URL if needed.

const BASE = (process.env.RELAY_BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const PASSWORD = 'RelayTest!2026';
const NEW_PASSWORD = 'RelayTest!2027';

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log('PASS  ' + name);
  } else {
    failed += 1;
    console.log('FAIL  ' + name + (detail ? ' -> ' + detail : ''));
  }
}

function makeClient() {
  return { cookie: '' };
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

async function call(client, method, path, body, extraHeaders) {
  const headers = { Accept: 'application/json' };
  if (client.cookie) headers.Cookie = client.cookie;
  if (method !== 'GET' && method !== 'HEAD') headers['X-Requested-With'] = 'relay';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (extraHeaders) Object.keys(extraHeaders).forEach(function (name) { headers[name] = extraHeaders[name]; });

  const response = await fetch(BASE + path, {
    method: method,
    headers: headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });

  const setCookie = response.headers.get('set-cookie');
  if (setCookie) {
    const pair = setCookie.split(';')[0];
    if (pair.endsWith('=')) client.cookie = '';
    else client.cookie = pair;
  }

  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (error) { data = null; }

  return {
    status: response.status,
    data: data,
    headers: response.headers,
    bytes: Buffer.byteLength(text, 'utf8')
  };
}

async function main() {
  const suffix = Date.now().toString(36).slice(-5);
  const userA = 'smokea_' + suffix;
  const userB = 'smokeb_' + suffix;
  const userC = 'smokec_' + suffix;
  const userD = 'smoked_' + suffix;

  const A = makeClient();
  const B = makeClient();
  const C = makeClient();
  const sizes = {};

  // Static page, compression and headers.
  const home = await fetch(BASE + '/', { headers: { 'Accept-Encoding': 'gzip' } });
  const homeText = await home.text();
  check('home page is served', home.status === 200 && /<title>relay\.<\/title>/.test(homeText));
  check('home page is gzip compressed', home.headers.get('content-encoding') === 'gzip', home.headers.get('content-encoding'));
  check('home page sends CSP', /default-src 'self'/.test(home.headers.get('content-security-policy') || ''));

  // Registration validation.
  let res = await call(A, 'POST', '/api/auth/register', { username: userA, password: PASSWORD });
  check('register user A', res.status === 201 && res.data.user.username === userA, JSON.stringify(res.data));
  res = await call(B, 'POST', '/api/auth/register', { username: userB, password: PASSWORD });
  check('register user B', res.status === 201, JSON.stringify(res.data));
  res = await call(C, 'POST', '/api/auth/register', { username: userC, password: PASSWORD });
  check('register user C', res.status === 201, JSON.stringify(res.data));
  res = await call(makeClient(), 'POST', '/api/auth/register', { username: userD, password: PASSWORD });
  check('register user D', res.status === 201, JSON.stringify(res.data));

  res = await call(makeClient(), 'POST', '/api/auth/register', { username: userA.toUpperCase(), password: PASSWORD });
  check('duplicate username is rejected case-insensitively', res.status === 409 && res.data.code === 'USERNAME_TAKEN', JSON.stringify(res.data));
  res = await call(makeClient(), 'POST', '/api/auth/register', { username: 'x', password: PASSWORD });
  check('short username is rejected', res.status === 400 && res.data.code === 'INVALID_USERNAME', JSON.stringify(res.data));
  res = await call(makeClient(), 'POST', '/api/auth/register', { username: 'validname_' + suffix, password: 'short' });
  check('short password is rejected', res.status === 400 && res.data.code === 'INVALID_PASSWORD', JSON.stringify(res.data));
  res = await call(makeClient(), 'POST', '/api/auth/register', { username: 'admin', password: PASSWORD });
  check('reserved username is rejected', res.status === 400 && res.data.code === 'INVALID_USERNAME', JSON.stringify(res.data));

  // CSRF header.
  res = await fetch(BASE + '/api/auth/logout', { method: 'POST', headers: { Accept: 'application/json' } });
  check('mutation without X-Requested-With is blocked', res.status === 403, String(res.status));

  // Session + login.
  res = await call(A, 'GET', '/api/auth/session');
  check('session returns current user', res.status === 200 && res.data.user.username === userA && !('id' in res.data.user), JSON.stringify(res.data));

  const A2 = makeClient();
  res = await call(A2, 'POST', '/api/auth/login', { username: userA, password: 'wrong-password' });
  check('wrong password is rejected', res.status === 401 && res.data.code === 'INVALID_CREDENTIALS', JSON.stringify(res.data));
  res = await call(A2, 'POST', '/api/auth/login', { username: userA.toUpperCase(), password: PASSWORD });
  check('login is case-insensitive and sets a session', res.status === 200 && /relay_sid=/.test(A2.cookie), JSON.stringify(res.data));

  // Search.
  res = await call(A, 'GET', '/api/users/search?username=' + encodeURIComponent(userB.toUpperCase()));
  check('exact search is case-insensitive', res.status === 200 && res.data.user && res.data.user.username === userB, JSON.stringify(res.data));
  check('search does not expose ids or hashes', res.data.user && !('id' in res.data.user) && !('password_hash' in res.data.user));
  res = await call(A, 'GET', '/api/users/search?username=' + encodeURIComponent(userA));
  check('self search is flagged', res.status === 200 && res.data.self === true && res.data.user === null, JSON.stringify(res.data));
  res = await call(A, 'GET', '/api/users/search?username=' + encodeURIComponent("' OR 1=1--"));
  check('search rejects injection-shaped input', res.status === 400, JSON.stringify(res.data));

  // Conversation creation is unique.
  res = await call(A, 'POST', '/api/conversations', { username: userB });
  check('open conversation A -> B', res.status === 200 && res.data.conversation.username === userB, JSON.stringify(res.data));
  const convId = res.data.conversation.id;
  res = await call(B, 'POST', '/api/conversations', { username: userA });
  check('opening the same pair returns the same conversation', res.status === 200 && res.data.conversation.id === convId, JSON.stringify(res.data));
  res = await call(A, 'POST', '/api/conversations', { username: userA });
  check('self conversation is rejected', res.status === 400 && res.data.code === 'SELF_CONVERSATION', JSON.stringify(res.data));

  // Send, poll, unread, read.
  res = await call(A, 'POST', '/api/conversations/' + convId + '/messages', { body: 'hello bob' });
  check('A sends first message', res.status === 201 && res.data.message.mine === true && res.data.message.body === 'hello bob', JSON.stringify(res.data));
  const firstId = res.data.message.id;
  sizes.message = res.bytes;

  res = await call(A, 'GET', '/api/conversations/' + convId + '/messages?after=0&limit=100');
  check('after=0 cursor works after the first message in an empty chat', res.status === 200 && res.data.messages.length === 1 && res.data.messages[0].id === firstId, JSON.stringify(res.data));

  res = await call(B, 'GET', '/api/conversations');
  sizes.conversationList = res.bytes;
  const convForB = res.data.conversations && res.data.conversations[0];
  check('B sees one unread message', res.status === 200 && convForB && convForB.id === convId && convForB.unreadCount === 1 && convForB.lastMessage === 'hello bob', JSON.stringify(res.data));

  res = await call(B, 'GET', '/api/conversations/' + convId + '/messages?limit=30');
  check('B loads the message', res.status === 200 && res.data.messages.length === 1 && res.data.messages[0].mine === false && res.data.messages[0].body === 'hello bob', JSON.stringify(res.data));

  res = await call(B, 'POST', '/api/conversations/' + convId + '/read', { upToId: firstId });
  check('B marks the conversation read', res.status === 200 && res.data.ok === true, JSON.stringify(res.data));
  res = await call(B, 'GET', '/api/conversations');
  check('unread count clears after read', res.status === 200 && res.data.conversations[0].unreadCount === 0, JSON.stringify(res.data));

  res = await call(A, 'GET', '/api/conversations/' + convId + '/messages?after=' + firstId + '&limit=100');
  check('A incremental poll starts empty', res.status === 200 && res.data.messages.length === 0, JSON.stringify(res.data));

  res = await call(B, 'POST', '/api/conversations/' + convId + '/messages', { body: 'hey alice' });
  check('B replies', res.status === 201, JSON.stringify(res.data));
  res = await call(A, 'GET', '/api/conversations/' + convId + '/messages?after=' + firstId + '&limit=100');
  check('A incremental poll receives only the reply', res.status === 200 && res.data.messages.length === 1 && res.data.messages[0].body === 'hey alice' && res.data.messages[0].mine === false, JSON.stringify(res.data));

  // Conversation authorization.
  res = await call(C, 'GET', '/api/conversations/' + convId + '/messages');
  check('outsider cannot read messages', res.status === 404, JSON.stringify(res.data));
  res = await call(C, 'POST', '/api/conversations/' + convId + '/messages', { body: 'intruder' });
  check('outsider cannot send messages', res.status === 404, JSON.stringify(res.data));
  res = await call(C, 'POST', '/api/conversations/' + convId + '/read', { upToId: firstId });
  check('outsider cannot mark messages read', res.status === 404, JSON.stringify(res.data));

  // Message validation. Use B so A's send budget stays untouched for the
  // pagination and rate-limit checks below.
  res = await call(B, 'POST', '/api/conversations/' + convId + '/messages', { body: '   ' });
  check('empty message is rejected', res.status === 400 && res.data.code === 'INVALID_MESSAGE', JSON.stringify(res.data));
  res = await call(B, 'POST', '/api/conversations/' + convId + '/messages', { body: 'x'.repeat(2001) });
  check('overlong message is rejected', res.status === 400 && res.data.code === 'INVALID_MESSAGE', JSON.stringify(res.data));

  // Block + unblock.
  res = await call(A, 'GET', '/api/users/block');
  check('block list starts empty', res.status === 200 && res.data.blocked.length === 0, JSON.stringify(res.data));
  res = await call(A, 'POST', '/api/users/block', { username: userB, action: 'block' });
  check('A blocks B', res.status === 200 && res.data.blocked === true, JSON.stringify(res.data));
  res = await call(A, 'GET', '/api/users/block');
  check('block list shows B', res.status === 200 && res.data.blocked.length === 1 && res.data.blocked[0].username === userB, JSON.stringify(res.data));
  res = await call(A, 'GET', '/api/users/search?username=' + encodeURIComponent(userB));
  check('search shows blockedByMe', res.status === 200 && res.data.user.blockedByMe === true, JSON.stringify(res.data));
  res = await call(A, 'POST', '/api/conversations', { username: userB });
  check('blocker cannot open a new chat', res.status === 403 && res.data.code === 'BLOCKED_BY_YOU', JSON.stringify(res.data));
  res = await call(B, 'POST', '/api/conversations', { username: userA });
  check('blocked user cannot open a new chat', res.status === 403 && res.data.code === 'BLOCKED_BY_OTHER', JSON.stringify(res.data));
  res = await call(B, 'POST', '/api/conversations/' + convId + '/messages', { body: 'blocked?' });
  check('blocked user cannot send', res.status === 403 && res.data.code === 'BLOCKED_BY_OTHER', JSON.stringify(res.data));
  res = await call(A, 'POST', '/api/conversations/' + convId + '/messages', { body: 'i blocked you' });
  check('blocker cannot send either', res.status === 403 && res.data.code === 'BLOCKED_BY_YOU', JSON.stringify(res.data));
  res = await call(A, 'POST', '/api/users/block', { username: userB, action: 'unblock' });
  check('A unblocks B', res.status === 200 && res.data.blocked === false, JSON.stringify(res.data));
  res = await call(A, 'GET', '/api/users/block');
  check('block list is empty after unblock', res.status === 200 && res.data.blocked.length === 0, JSON.stringify(res.data));
  res = await call(B, 'POST', '/api/conversations/' + convId + '/messages', { body: 'welcome back' });
  check('B can send after unblock', res.status === 201, JSON.stringify(res.data));

  // Pagination and rate limit: start just after a fixed-window boundary so all
  // 30 sends and the 31st limit check land in the same one-minute window.
  // A then has 31 messages (1 earlier + 30 now), B has 2, so 33 total.
  const waitMs = (60 - new Date().getSeconds()) * 1000 + 500;
  console.log('      waiting ' + Math.ceil(waitMs / 1000) + 's for a clean rate-limit window...');
  await sleep(waitMs);

  let paginationOk = true;
  for (let i = 1; i <= 30; i += 1) {
    const sent = await call(A, 'POST', '/api/conversations/' + convId + '/messages', { body: 'page message ' + i });
    if (sent.status !== 201) {
      paginationOk = false;
      console.log('      pagination send ' + i + ' failed: ' + sent.status + ' ' + JSON.stringify(sent.data));
      break;
    }
  }
  check('30 more messages fit under the send rate limit', paginationOk);

  res = await call(A, 'GET', '/api/conversations/' + convId + '/messages?limit=30');
  sizes.messages30 = res.bytes;
  const latestPage = res.data.messages || [];
  const hasMoreLatest = res.data.hasMore;
  check('initial load returns 30 messages and hasMore', res.status === 200 && latestPage.length === 30 && hasMoreLatest === true, 'status=' + res.status + ' count=' + latestPage.length + ' hasMore=' + hasMoreLatest);
  check('messages are in chronological order', latestPage.length === 30 && Number(latestPage[0].id) < Number(latestPage[29].id));
  res = await call(A, 'GET', '/api/conversations/' + convId + '/messages?before=' + latestPage[0].id + '&limit=30');
  const olderPage = res.data.messages || [];
  check('older page returns the remaining messages', res.status === 200 && olderPage.length === 3 && res.data.hasMore === false, 'status=' + res.status + ' count=' + olderPage.length + ' hasMore=' + res.data.hasMore);
  check('older page is older than the first page', olderPage.length === 3 && Number(olderPage[olderPage.length - 1].id) < Number(latestPage[0].id));

  res = await call(A, 'POST', '/api/conversations/' + convId + '/messages', { body: 'one too many' });
  check('send rate limit triggers', res.status === 429 && res.data.code === 'RATE_LIMITED', JSON.stringify(res.data));

  // Reports.
  res = await call(A, 'POST', '/api/users/report', { username: userB, reason: 'spam', details: 'Smoke test report.' });
  check('report is accepted', res.status === 201 && res.data.ok === true, JSON.stringify(res.data));
  res = await call(A, 'POST', '/api/users/report', { username: userB, reason: 'not-a-reason' });
  check('invalid report reason is rejected', res.status === 400 && res.data.code === 'INVALID_REPORT', JSON.stringify(res.data));

  // Password change rotates the session.
  res = await call(A, 'POST', '/api/auth/password', { currentPassword: 'wrong-password', newPassword: NEW_PASSWORD });
  check('wrong current password is rejected', res.status === 400 && res.data.code === 'INVALID_CURRENT_PASSWORD', JSON.stringify(res.data));
  const oldCookie = A.cookie;
  res = await call(A, 'POST', '/api/auth/password', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
  check('password change succeeds', res.status === 200 && res.data.ok === true, JSON.stringify(res.data));
  check('password change sets a new cookie', A.cookie !== oldCookie && /relay_sid=/.test(A.cookie));

  const oldSessionClient = { cookie: oldCookie };
  res = await call(oldSessionClient, 'GET', '/api/auth/session');
  check('old session is revoked after password change', res.status === 401, String(res.status));
  res = await call(A, 'GET', '/api/auth/session');
  check('new session works after password change', res.status === 200 && res.data.user.username === userA, JSON.stringify(res.data));

  // Login attempt restriction: 8 failures for one username+IP, then lockout.
  const D = makeClient();
  let failuresStatusOk = true;
  for (let i = 1; i <= 8; i += 1) {
    const attempt = await call(D, 'POST', '/api/auth/login', { username: userD, password: 'wrong-password-' + i });
    if (attempt.status !== 401) {
      failuresStatusOk = false;
      console.log('      failure attempt ' + i + ' returned ' + attempt.status + ' ' + JSON.stringify(attempt.data));
    }
  }
  check('eight bad logins return generic 401s', failuresStatusOk);
  res = await call(D, 'POST', '/api/auth/login', { username: userD, password: PASSWORD });
  check('ninth login is locked even with the right password', res.status === 429 && res.data.code === 'LOGIN_LOCKED', JSON.stringify(res.data));

  // Logout.
  res = await call(C, 'POST', '/api/auth/logout');
  check('logout succeeds', res.status === 200 && res.data.ok === true, JSON.stringify(res.data));
  res = await call(C, 'GET', '/api/auth/session');
  check('session is gone after logout', res.status === 401, String(res.status));

  res = await call(A, 'POST', '/api/auth/logout');
  check('changed-password session logs out', res.status === 200, JSON.stringify(res.data));
  res = await call(A, 'GET', '/api/auth/session');
  check('logout clears new session too', res.status === 401, String(res.status));

  console.log('\nResponse sizes (uncompressed JSON; Vercel compresses these on the wire):');
  console.log('  GET  /api/conversations                 ' + sizes.conversationList + ' bytes');
  console.log('  GET  /api/conversations/ID/messages      ' + sizes.messages30 + ' bytes (30 messages)');
  console.log('  POST /api/conversations/ID/messages      ' + sizes.message + ' bytes (one message)');
  console.log('\nAccounts created for this run: ' + [userA, userB, userC, userD].join(', '));
  console.log('Result: ' + passed + ' passed, ' + failed + ' failed');

  if (failed > 0) process.exit(1);
}

main().catch(function (error) {
  console.error('Smoke test crashed:', error && error.stack ? error.stack : error);
  process.exit(1);
});
