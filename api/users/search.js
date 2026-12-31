'use strict';

const { defineRoute, sendJson, httpError } = require('../../lib/http');
const { relay } = require('../../lib/database');
const { requireAuth } = require('../../lib/auth');
const { normalizeUsername, validateUsername } = require('../../lib/validation');
const { enforceRateLimit } = require('../../lib/rate-limit');

module.exports = defineRoute({
  methods: ['GET'],
  handler: async function searchUsers(req, res) {
    const auth = await requireAuth(req);
    await enforceRateLimit('search:user:' + auth.user.id, 60, 60);

    const rawQuery = req.query && (req.query.username !== undefined ? req.query.username : req.query.q);
    const rawUsername = Array.isArray(rawQuery) ? rawQuery[0] : rawQuery;
    const normalized = normalizeUsername(typeof rawUsername === 'string' ? rawUsername : '');

    if (!normalized || !/^[a-z0-9_]{3,20}$/.test(normalized)) {
      throw httpError(400, 'Enter a valid username (3-20 letters, numbers or underscores).', 'INVALID_USERNAME');
    }

    const { data: target, error } = await relay()
      .from('users')
      .select('id, username')
      .eq('username_normalized', normalized)
      .maybeSingle();

    if (error) {
      console.error('[relay] User search failed:', error.message);
      throw httpError(500, 'Could not search right now. Please try again.');
    }

    if (!target) {
      sendJson(res, 200, { user: null });
      return;
    }

    if (String(target.id) === auth.user.id) {
      sendJson(res, 200, { user: null, self: true });
      return;
    }

    const { data: block, error: blockError } = await relay()
      .from('blocks')
      .select('blocker_id')
      .eq('blocker_id', auth.user.id)
      .eq('blocked_id', target.id)
      .maybeSingle();

    if (blockError) {
      console.error('[relay] Search block lookup failed:', blockError.message);
      throw httpError(500, 'Could not search right now. Please try again.');
    }

    // Deliberately no id, password hash, timestamps, or "blocked by them" data.
    sendJson(res, 200, {
      user: {
        username: target.username,
        blockedByMe: !!block
      }
    });
  }
});
