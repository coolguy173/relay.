'use strict';

const { defineRoute, sendJson, httpError } = require('../../lib/http');
const { getAuth, publicUser } = require('../../lib/auth');

module.exports = defineRoute({
  methods: ['GET'],
  handler: async function session(req, res) {
    const auth = await getAuth(req);
    if (!auth) {
      throw httpError(401, 'Not logged in.', 'UNAUTHENTICATED');
    }
    sendJson(res, 200, { user: publicUser(auth.user) });
  }
});
