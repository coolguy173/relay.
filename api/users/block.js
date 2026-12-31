'use strict';

const { defineRoute, readJsonBody, sendJson, httpError } = require('../../lib/http');
const { relay } = require('../../lib/database');
const { requireAuth } = require('../../lib/auth');
const { validateUsername } = require('../../lib/validation');
const { enforceRateLimit } = require('../../lib/rate-limit');

async function findUser(rawUsername) {
  const username = validateUsername(rawUsername);
  if (!username.ok) {
    throw httpError(400, username.error, 'INVALID_USERNAME');
  }

  const { data: target, error } = await relay()
    .from('users')
    .select('id, username')
    .eq('username_normalized', username.normalized)
    .maybeSingle();

  if (error) {
    console.error('[relay] Block target lookup failed:', error.message);
    throw httpError(500, 'Could not update your block list. Please try again.');
  }

  if (!target) {
    throw httpError(404, 'User not found.', 'USER_NOT_FOUND');
  }

  return target;
}

module.exports = defineRoute({
  methods: ['GET', 'POST'],
  handler: async function blocks(req, res) {
    const auth = await requireAuth(req);

    if (req.method === 'GET') {
      await enforceRateLimit('block-list:user:' + auth.user.id, 60, 60);

      const { data: rows, error } = await relay()
        .from('blocks')
        .select('blocked_id, created_at')
        .eq('blocker_id', auth.user.id)
        .order('created_at', { ascending: false });

      if (error) {
        console.error('[relay] Block list lookup failed:', error.message);
        throw httpError(500, 'Could not load blocked users. Please try again.');
      }

      if (!rows || rows.length === 0) {
        sendJson(res, 200, { blocked: [] });
        return;
      }

      const ids = rows.map(function (row) { return String(row.blocked_id); });
      const usersResult = await relay()
        .from('users')
        .select('id, username')
        .in('id', ids);

      if (usersResult.error) {
        console.error('[relay] Blocked user lookup failed:', usersResult.error.message);
        throw httpError(500, 'Could not load blocked users. Please try again.');
      }

      const namesById = {};
      (usersResult.data || []).forEach(function (user) {
        namesById[String(user.id)] = user.username;
      });

      const blocked = [];
      rows.forEach(function (row) {
        const name = namesById[String(row.blocked_id)];
        if (name) blocked.push({ username: name });
      });

      sendJson(res, 200, { blocked: blocked });
      return;
    }

    // POST: block or unblock a user.
    await enforceRateLimit('block:user:' + auth.user.id, 30, 60);

    const body = readJsonBody(req);
    const action = body.action;

    if (action !== 'block' && action !== 'unblock') {
      throw httpError(400, 'Choose block or unblock.', 'INVALID_ACTION');
    }

    const target = await findUser(body.username);

    if (String(target.id) === auth.user.id) {
      throw httpError(400, 'You cannot block yourself.', 'SELF_BLOCK');
    }

    if (action === 'block') {
      const { error } = await relay()
        .from('blocks')
        .upsert(
          { blocker_id: auth.user.id, blocked_id: target.id },
          { onConflict: 'blocker_id,blocked_id', ignoreDuplicates: true }
        );

      if (error) {
        console.error('[relay] Block failed:', error.message);
        throw httpError(500, 'Could not block this user. Please try again.');
      }

      sendJson(res, 200, { blocked: true, username: target.username });
      return;
    }

    const { error } = await relay()
      .from('blocks')
      .delete()
      .eq('blocker_id', auth.user.id)
      .eq('blocked_id', target.id);

    if (error) {
      console.error('[relay] Unblock failed:', error.message);
      throw httpError(500, 'Could not unblock this user. Please try again.');
    }

    sendJson(res, 200, { blocked: false, username: target.username });
  }
});
