'use strict';

const { defineRoute, readJsonBody, sendJson, httpError } = require('../../lib/http');
const { relay } = require('../../lib/database');
const { requireAuth } = require('../../lib/auth');
const { validateUsername } = require('../../lib/validation');
const { enforceRateLimit } = require('../../lib/rate-limit');

function firstRow(data) {
  return Array.isArray(data) ? data[0] : data;
}

module.exports = defineRoute({
  methods: ['GET', 'POST'],
  handler: async function conversations(req, res) {
    const auth = await requireAuth(req);

    if (req.method === 'GET') {
      await enforceRateLimit('conversations:list:' + auth.user.id, 120, 60);

      const { data, error } = await relay().rpc('relay_list_conversations', {
        p_user_id: auth.user.id
      });

      if (error) {
        console.error('[relay] Conversation list failed:', error.message);
        throw httpError(500, 'Could not load your conversations. Please try again.');
      }

      let unreadTotal = 0;
      const conversations = (data || []).map(function (row) {
        const unreadCount = Number(row.unread_count) || 0;
        unreadTotal += unreadCount;
        return {
          id: String(row.id),
          username: row.other_username,
          lastMessage: row.last_message || null,
          lastMessageAt: row.last_message_at || null,
          lastFromMe: !!row.last_from_me,
          unreadCount: unreadCount,
          blockedByMe: !!row.blocked_by_me,
          blockedByOther: !!row.blocked_by_other
        };
      });

      sendJson(res, 200, { conversations: conversations, unreadTotal: unreadTotal });
      return;
    }

    // POST: open an existing conversation, or create the pair once.
    await enforceRateLimit('conversations:create:' + auth.user.id, 30, 60);

    const body = readJsonBody(req);
    const username = validateUsername(body.username);
    if (!username.ok) {
      throw httpError(400, username.error, 'INVALID_USERNAME');
    }

    const { data, error } = await relay().rpc('relay_open_conversation', {
      p_user_id: auth.user.id,
      p_username_normalized: username.normalized
    });

    const row = firstRow(data);

    if (error || !row) {
      console.error('[relay] Conversation open failed:', (error && error.message) || 'no row returned');
      throw httpError(500, 'Could not open this conversation. Please try again.');
    }

    if (row.status === 'not_found') {
      throw httpError(404, 'User not found.', 'USER_NOT_FOUND');
    }
    if (row.status === 'self') {
      throw httpError(400, 'You cannot start a conversation with yourself.', 'SELF_CONVERSATION');
    }
    if (row.status === 'blocked_by_you') {
      throw httpError(403, 'You blocked this user. Unblock them in Settings to message them.', 'BLOCKED_BY_YOU');
    }
    if (row.status === 'blocked_by_other') {
      throw httpError(403, 'This user cannot receive messages right now.', 'BLOCKED_BY_OTHER');
    }
    if (row.status !== 'ok' || !row.conversation_id) {
      console.error('[relay] Conversation open returned unexpected status:', row.status);
      throw httpError(500, 'Could not open this conversation. Please try again.');
    }

    sendJson(res, 200, {
      conversation: {
        id: String(row.conversation_id),
        username: row.other_username,
        blockedByMe: false,
        blockedByOther: false
      }
    });
  }
});
