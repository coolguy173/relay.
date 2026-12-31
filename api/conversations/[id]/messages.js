'use strict';

const { defineRoute, readJsonBody, sendJson, httpError } = require('../../../lib/http');
const { relay } = require('../../../lib/database');
const { requireAuth } = require('../../../lib/auth');
const { parseId, parseCursor, parseLimit, validateMessageBody } = require('../../../lib/validation');
const { enforceRateLimit } = require('../../../lib/rate-limit');

function queryValue(req, name) {
  const value = req.query ? req.query[name] : undefined;
  return Array.isArray(value) ? value[0] : value;
}

function firstRow(data) {
  return Array.isArray(data) ? data[0] : data;
}

function mapMessage(row, userId) {
  return {
    id: String(row.id),
    body: row.message_body,
    createdAt: row.created_at,
    mine: String(row.sender_id) === String(userId)
  };
}

module.exports = defineRoute({
  methods: ['GET', 'POST'],
  handler: async function messages(req, res) {
    const auth = await requireAuth(req);

    const conversationId = parseId(queryValue(req, 'id'));
    if (!conversationId) {
      throw httpError(400, 'Invalid conversation.', 'INVALID_CONVERSATION');
    }

    if (req.method === 'GET') {
      await enforceRateLimit('messages:get:' + auth.user.id, 180, 60);

      const rawAfter = queryValue(req, 'after');
      const rawBefore = queryValue(req, 'before');
      const hasAfter = rawAfter !== undefined && rawAfter !== '';
      const hasBefore = rawBefore !== undefined && rawBefore !== '';

      const after = hasAfter ? parseCursor(rawAfter) : null;
      const before = hasBefore ? parseId(rawBefore) : null;

      if (hasAfter && !after) {
        throw httpError(400, 'Invalid after cursor.', 'INVALID_CURSOR');
      }
      if (hasBefore && !before) {
        throw httpError(400, 'Invalid before cursor.', 'INVALID_CURSOR');
      }
      if (after && before) {
        throw httpError(400, 'Use either after or before, not both.', 'INVALID_CURSOR');
      }

      const limit = parseLimit(queryValue(req, 'limit'), 30, 100);
      if (limit === null) {
        throw httpError(400, 'Invalid limit.', 'INVALID_LIMIT');
      }

      // One round trip: membership check, paginated messages, block state.
      const { data, error } = await relay().rpc('relay_get_messages', {
        p_user_id: auth.user.id,
        p_conversation_id: conversationId,
        p_after: after,
        p_before: before,
        p_limit: limit
      });

      const row = firstRow(data);

      if (error) {
        console.error('[relay] Message load failed:', error.message);
        throw httpError(500, 'Could not load messages. Please try again.');
      }
      if (!row) {
        throw httpError(404, 'Conversation not found.', 'NOT_FOUND');
      }

      const rows = Array.isArray(row.messages) ? row.messages : [];

      sendJson(res, 200, {
        messages: rows.map(function (message) { return mapMessage(message, auth.user.id); }),
        hasMore: !!row.has_more,
        blockedByMe: !!row.blocked_by_me,
        blockedByOther: !!row.blocked_by_other
      });
      return;
    }

    // POST: send a message.
    await enforceRateLimit('messages:send:' + auth.user.id, 30, 60);

    const body = readJsonBody(req);
    const message = validateMessageBody(body.body);
    if (!message.ok) {
      throw httpError(400, message.error, 'INVALID_MESSAGE');
    }

    // One round trip: membership check, block checks, and insert.
    const { data, error } = await relay().rpc('relay_send_message', {
      p_user_id: auth.user.id,
      p_conversation_id: conversationId,
      p_body: message.value
    });

    const row = firstRow(data);

    if (error || !row) {
      console.error('[relay] Message send failed:', (error && error.message) || 'no row returned');
      throw httpError(500, 'Could not send your message. Please try again.');
    }

    if (row.status === 'not_found') {
      throw httpError(404, 'Conversation not found.', 'NOT_FOUND');
    }
    if (row.status === 'blocked_by_you') {
      throw httpError(403, 'You blocked this user. Unblock them to send messages.', 'BLOCKED_BY_YOU');
    }
    if (row.status === 'blocked_by_other') {
      throw httpError(403, 'This user cannot receive messages right now.', 'BLOCKED_BY_OTHER');
    }
    if (row.status !== 'sent') {
      console.error('[relay] Message send returned unexpected status:', row.status);
      throw httpError(500, 'Could not send your message. Please try again.');
    }

    sendJson(res, 201, {
      message: {
        id: String(row.message_id),
        body: row.message_body,
        createdAt: row.created_at,
        mine: true
      }
    });
  }
});
