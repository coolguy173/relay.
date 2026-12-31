'use strict';

const { defineRoute, readJsonBody, sendJson, httpError } = require('../../lib/http');
const { relay } = require('../../lib/database');
const { requireAuth } = require('../../lib/auth');
const { validateUsername, validateReport } = require('../../lib/validation');
const { enforceRateLimit } = require('../../lib/rate-limit');

module.exports = defineRoute({
  methods: ['POST'],
  handler: async function reportUser(req, res) {
    const auth = await requireAuth(req);
    await enforceRateLimit('report:user:' + auth.user.id, 20, 3600);

    const body = readJsonBody(req);

    const username = validateUsername(body.username);
    if (!username.ok) {
      throw httpError(400, username.error, 'INVALID_USERNAME');
    }

    const report = validateReport(body.reason, body.details);
    if (!report.ok) {
      throw httpError(400, report.error, 'INVALID_REPORT');
    }

    const { data: target, error: targetError } = await relay()
      .from('users')
      .select('id')
      .eq('username_normalized', username.normalized)
      .maybeSingle();

    if (targetError) {
      console.error('[relay] Report target lookup failed:', targetError.message);
      throw httpError(500, 'Could not send your report. Please try again.');
    }

    if (!target) {
      throw httpError(404, 'User not found.', 'USER_NOT_FOUND');
    }

    if (String(target.id) === auth.user.id) {
      throw httpError(400, 'You cannot report yourself.', 'SELF_REPORT');
    }

    const { error } = await relay().from('reports').insert({
      reporter_id: auth.user.id,
      reported_id: target.id,
      reason: report.reason,
      details: report.details
    });

    if (error) {
      console.error('[relay] Report insert failed:', error.message);
      throw httpError(500, 'Could not send your report. Please try again.');
    }

    sendJson(res, 201, { ok: true, message: 'Report sent. Thank you.' });
  }
});
