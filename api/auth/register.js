'use strict';

const { defineRoute, readJsonBody, sendJson, httpError } = require('../../lib/http');
const { relay } = require('../../lib/database');
const { validateUsername, validateNewPassword } = require('../../lib/validation');
const { hashPassword, createSession, publicUser } = require('../../lib/auth');
const { enforceRateLimit, clientRateKey } = require('../../lib/rate-limit');

module.exports = defineRoute({
  methods: ['POST'],
  handler: async function register(req, res) {
    await enforceRateLimit('register:ip:' + clientRateKey(req), 20, 3600);

    const body = readJsonBody(req);

    const username = validateUsername(body.username);
    if (!username.ok) {
      throw httpError(400, username.error, 'INVALID_USERNAME');
    }

    const password = validateNewPassword(body.password);
    if (!password.ok) {
      throw httpError(400, password.error, 'INVALID_PASSWORD');
    }

    const passwordHash = await hashPassword(password.value);

    const { data: user, error } = await relay()
      .from('users')
      .insert({
        username: username.value,
        username_normalized: username.normalized,
        password_hash: passwordHash
      })
      .select('id, username')
      .single();

    if (error) {
      if (error.code === '23505') {
        throw httpError(409, 'That username is already taken. Try another.', 'USERNAME_TAKEN');
      }
      console.error('[relay] Registration failed:', error.message);
      throw httpError(500, 'Could not create your account. Please try again.');
    }

    await createSession(user.id, req, res);
    sendJson(res, 201, { user: publicUser(user) });
  }
});
