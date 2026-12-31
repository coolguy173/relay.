'use strict';

const { defineRoute, sendJson } = require('../../lib/http');
const { destroySession } = require('../../lib/auth');

module.exports = defineRoute({
  methods: ['POST'],
  handler: async function logout(req, res) {
    await destroySession(req, res);
    sendJson(res, 200, { ok: true });
  }
});
