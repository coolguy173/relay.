'use strict';

const crypto = require('crypto');
const { promisify } = require('util');
const scryptAsync = promisify(crypto.scrypt);
const { relay } = require('./database');
const { httpError, isSecureRequest } = require('./http');

const SESSION_COOKIE = 'relay_sid';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 };
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(password, salt, SCRYPT.keylen, {
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p,
    maxmem: SCRYPT.maxmem
  });

  return [
    'scrypt',
    String(SCRYPT.N),
    String(SCRYPT.r),
    String(SCRYPT.p),
    salt.toString('hex'),
    Buffer.from(derived).toString('hex')
  ].join('$');
}

async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;

  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (N !== SCRYPT.N || r !== SCRYPT.r || p !== SCRYPT.p) return false;

  let expected;
  try {
    expected = Buffer.from(parts[5], 'hex');
  } catch (error) {
    return false;
  }
  if (expected.length !== SCRYPT.keylen) return false;

  try {
    const derived = await scryptAsync(password, Buffer.from(parts[4], 'hex'), expected.length, {
      N: N,
      r: r,
      p: p,
      maxmem: SCRYPT.maxmem
    });
    return crypto.timingSafeEqual(expected, Buffer.from(derived));
  } catch (error) {
    return false;
  }
}

// Used for unknown usernames so a missing account costs about the same time
// as a wrong password.
let dummyHashPromise = null;
function getDummyHash() {
  if (!dummyHashPromise) {
    dummyHashPromise = hashPassword('relay-dummy-password-not-used');
  }
  return dummyHashPromise;
}

async function verifyDummy(password) {
  try {
    const stored = await getDummyHash();
    await verifyPassword(typeof password === 'string' ? password : '', stored);
  } catch (error) {
    // Deliberately ignore: the caller always returns the generic login error.
  }
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function hashIp(ip) {
  return crypto.createHash('sha256').update(String(ip)).digest('hex').slice(0, 32);
}

function parseCookies(req) {
  const header = req.headers && req.headers.cookie;
  const cookies = {};
  if (!header) return cookies;

  const parts = header.split(';');
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    const index = part.indexOf('=');
    if (index === -1) continue;

    const name = part.slice(0, index).trim();
    let value = part.slice(index + 1).trim();
    if (value.charAt(0) === '"' && value.charAt(value.length - 1) === '"') {
      value = value.slice(1, -1);
    }
    try {
      cookies[name] = decodeURIComponent(value);
    } catch (error) {
      cookies[name] = value;
    }
  }

  return cookies;
}

function sessionCookie(req, token, maxAgeSeconds) {
  let cookie = SESSION_COOKIE + '=' + encodeURIComponent(token) +
    '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAgeSeconds;
  if (isSecureRequest(req)) cookie += '; Secure';
  return cookie;
}

function setSessionCookie(req, res, token) {
  res.setHeader('Set-Cookie', sessionCookie(req, token, Math.floor(SESSION_TTL_MS / 1000)));
}

function clearSessionCookie(req, res) {
  let cookie = SESSION_COOKIE + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT';
  if (isSecureRequest(req)) cookie += '; Secure';
  res.setHeader('Set-Cookie', cookie);
}

async function createSession(userId, req, res) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();

  const { error } = await relay().from('sessions').insert({
    user_id: userId,
    token_hash: hashToken(token),
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
    last_seen_at: now.toISOString()
  });

  if (error) {
    console.error('[relay] Could not create session:', error.message);
    throw httpError(500, 'Could not start your session. Please try again.');
  }

  setSessionCookie(req, res, token);
  return token;
}

async function getAuth(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token || !TOKEN_RE.test(token)) return null;

  // One round trip: session check, expiry check, and user row.
  const { data, error } = await relay().rpc('relay_auth_user', {
    p_token_hash: hashToken(token)
  });

  if (error) {
    console.error('[relay] Session lookup failed:', error.message);
    throw httpError(500, 'Authentication is temporarily unavailable.');
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return null;

  return {
    user: {
      id: String(row.user_id),
      username: row.username,
      passwordHash: row.password_hash
    },
    sessionId: String(row.session_id)
  };
}

async function requireAuth(req) {
  const auth = await getAuth(req);
  if (!auth) {
    throw httpError(401, 'Please log in to continue.', 'UNAUTHENTICATED');
  }
  return auth;
}

async function destroySession(req, res) {
  const token = parseCookies(req)[SESSION_COOKIE];
  clearSessionCookie(req, res);

  if (!token || !TOKEN_RE.test(token)) return;

  const { error } = await relay().from('sessions').delete().eq('token_hash', hashToken(token));
  if (error) {
    console.error('[relay] Could not delete session:', error.message);
  }
}

async function revokeAllSessions(userId) {
  const { error } = await relay().from('sessions').delete().eq('user_id', userId);
  if (error) {
    console.error('[relay] Could not revoke sessions:', error.message);
    throw httpError(500, 'Could not update your sessions. Please try again.');
  }
}

// The only user shape that ever goes to the browser.
function publicUser(user) {
  return { username: user.username };
}

module.exports = {
  hashPassword: hashPassword,
  verifyPassword: verifyPassword,
  verifyDummy: verifyDummy,
  hashIp: hashIp,
  createSession: createSession,
  setSessionCookie: setSessionCookie,
  destroySession: destroySession,
  revokeAllSessions: revokeAllSessions,
  getAuth: getAuth,
  requireAuth: requireAuth,
  publicUser: publicUser
};
