'use strict';

const { defineRoute, readJsonBody, sendJson, httpError, getClientIp } = require('../../lib/http');
const { relay } = require('../../lib/database');
const { normalizeUsername } = require('../../lib/validation');
const {
  verifyPassword, verifyDummy, hashIp, createSession, publicUser
} = require('../../lib/auth');
const { enforceRateLimit, clientRateKey } = require('../../lib/rate-limit');

const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const PAIR_LIMIT = 8;
const IP_LIMIT = 30;
const FAILURE_RETENTION_MS = 24 * 60 * 60 * 1000;

async function countRecentFailures(usernameNormalized, ipHash) {
  const since = new Date(Date.now() - FAILURE_WINDOW_MS).toISOString();

  const [pairResult, ipResult] = await Promise.all([
    relay()
      .from('login_failures')
      .select('id', { count: 'exact', head: true })
      .eq('username_normalized', usernameNormalized)
      .eq('ip_hash', ipHash)
      .gte('attempted_at', since),
    relay()
      .from('login_failures')
      .select('id', { count: 'exact', head: true })
      .eq('ip_hash', ipHash)
      .gte('attempted_at', since)
  ]);

  if (pairResult.error || ipResult.error) {
    console.error(
      '[relay] Login failure lookup failed:',
      (pairResult.error && pairResult.error.message) || (ipResult.error && ipResult.error.message)
    );
    throw httpError(500, 'Could not log you in right now. Please try again.');
  }

  return {
    pair: pairResult.count || 0,
    ip: ipResult.count || 0
  };
}

async function recordFailure(usernameNormalized, ipHash) {
  const { error } = await relay().from('login_failures').insert({
    username_normalized: usernameNormalized,
    ip_hash: ipHash
  });

  if (error) {
    console.error('[relay] Could not record login failure:', error.message);
  }

  const cutoff = new Date(Date.now() - FAILURE_RETENTION_MS).toISOString();
  const cleanup = await relay().from('login_failures').delete().lt('attempted_at', cutoff);
  if (cleanup.error) {
    console.error('[relay] Could not clean login failures:', cleanup.error.message);
  }
}

module.exports = defineRoute({
  methods: ['POST'],
  handler: async function login(req, res) {
    await enforceRateLimit('login:ip:' + clientRateKey(req), 30, 300);

    const body = readJsonBody(req);
    const rawUsername = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!rawUsername || !password) {
      throw httpError(400, 'Enter your username and password.', 'MISSING_CREDENTIALS');
    }

    const normalized = normalizeUsername(rawUsername).slice(0, 80);
    const ipHash = hashIp(getClientIp(req));

    const failures = await countRecentFailures(normalized, ipHash);
    if (failures.pair >= PAIR_LIMIT || failures.ip >= IP_LIMIT) {
      throw httpError(
        429,
        'Too many login attempts. Try again in about 15 minutes.',
        'LOGIN_LOCKED',
        { 'Retry-After': '900' }
      );
    }

    // Do not run scrypt on absurdly long inputs. Treat them as a normal failure.
    if (rawUsername.length > 40 || password.length > 128) {
      await recordFailure(normalized, ipHash);
      throw httpError(401, 'Incorrect username or password.', 'INVALID_CREDENTIALS');
    }

    const { data: user, error } = await relay()
      .from('users')
      .select('id, username, password_hash')
      .eq('username_normalized', normalized)
      .maybeSingle();

    if (error) {
      console.error('[relay] Login lookup failed:', error.message);
      throw httpError(500, 'Could not log you in right now. Please try again.');
    }

    let valid = false;
    if (user) {
      valid = await verifyPassword(password, user.password_hash);
    } else {
      await verifyDummy(password);
    }

    if (!valid || !user) {
      await recordFailure(normalized, ipHash);
      throw httpError(401, 'Incorrect username or password.', 'INVALID_CREDENTIALS');
    }

    const cleared = await relay()
      .from('login_failures')
      .delete()
      .eq('username_normalized', normalized)
      .eq('ip_hash', ipHash);
    if (cleared.error) {
      console.error('[relay] Could not clear login failures:', cleared.error.message);
    }

    await createSession(user.id, req, res);
    sendJson(res, 200, { user: publicUser(user) });
  }
});
