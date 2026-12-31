'use strict';

const { defineRoute, readJsonBody, sendJson, httpError } = require('../../lib/http');
const { relay } = require('../../lib/database');
const { validateNewPassword } = require('../../lib/validation');
const {
  requireAuth, verifyPassword, hashPassword, revokeAllSessions, createSession
} = require('../../lib/auth');
const { enforceRateLimit } = require('../../lib/rate-limit');

module.exports = defineRoute({
  methods: ['POST'],
  handler: async function changePassword(req, res) {
    const auth = await requireAuth(req);

    await enforceRateLimit('password:user:' + auth.user.id, 5, 900);

    const body = readJsonBody(req);
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';

    if (!currentPassword) {
      throw httpError(400, 'Enter your current password.', 'MISSING_CURRENT_PASSWORD');
    }

    const nextPassword = validateNewPassword(body.newPassword);
    if (!nextPassword.ok) {
      throw httpError(400, nextPassword.error, 'INVALID_PASSWORD');
    }

    if (currentPassword === nextPassword.value) {
      throw httpError(400, 'Choose a password that is different from your current one.', 'SAME_PASSWORD');
    }

    const currentOk = await verifyPassword(currentPassword, auth.user.passwordHash);
    if (!currentOk) {
      throw httpError(400, 'Current password is incorrect.', 'INVALID_CURRENT_PASSWORD');
    }

    const newHash = await hashPassword(nextPassword.value);

    const { data: updated, error } = await relay()
      .from('users')
      .update({ password_hash: newHash })
      .eq('id', auth.user.id)
      .select('id')
      .maybeSingle();

    if (error || !updated) {
      console.error('[relay] Password update failed:', (error && error.message) || 'no row updated');
      throw httpError(500, 'Could not update your password. Please try again.');
    }

    // Sign out every existing session, then give this browser a fresh one.
    await revokeAllSessions(auth.user.id);
    await createSession(auth.user.id, req, res);

    sendJson(res, 200, {
      ok: true,
      message: 'Password updated. Other devices were signed out.'
    });
  }
});
