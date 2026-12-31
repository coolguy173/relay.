'use strict';

const { defineRoute, readJsonBody, sendJson, httpError } = require('../../../lib/http');
const { relay } = require('../../../lib/database');
const { requireAuth } = require('../../../lib/auth');
const { parseId } = require('../../../lib/validation');
const { enforceRateLimit } = require('../../../lib/rate-limit');

module.exports = defineRoute({
  methods: ['POST'],
  handler: async function markRead(req, res) {
    const auth = await requireAuth(req);

    await enforceRateLimit('messages:read:' + auth.user.id, 120, 60);

    const rawId = req.query && req.query.id;
    const conversationId = parseId(Array.isArray(rawId) ? rawId[0] : rawId);
    if (!conversationId) {
      throw httpError(400, 'Invalid conversation.', 'INVALID_CONVERSATION');
    }

    const body = readJsonBody(req);

    let upToId = null;
    if (body.upToId !== undefined && body.upToId !== null && body.upToId !== '') {
      upToId = parseId(body.upToId);
      if (!upToId) {
        throw httpError(400, 'Invalid read cursor.', 'INVALID_CURSOR');
      }
    }

    // One round trip: membership check and update of the other person's messages.
    const { data, error } = await relay().rpc('relay_mark_read', {
      p_user_id: auth.user.id,
      p_conversation_id: conversationId,
      p_up_to_id: upToId
    });

    if (error) {
      console.error('[relay] Mark read failed:', error.message);
      throw httpError(500, 'Could not update read status. Please try again.');
    }

    const found = Array.isArray(data) ? data[0] : data;
    if (found !== true) {
      throw httpError(404, 'Conversation not found.', 'NOT_FOUND');
    }

    sendJson(res, 200, { ok: true });
  }
});
