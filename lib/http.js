'use strict';

const MAX_BODY_BYTES = 16 * 1024;

function httpError(status, message, code, headers) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  if (headers) error.headers = headers;
  return error;
}

function setBaseHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
}

function sendJson(res, status, payload, extraHeaders) {
  if (res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.statusCode = status;
  setBaseHeaders(res);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(body.length));
  res.setHeader('Cache-Control', 'no-store');
  if (extraHeaders) {
    Object.keys(extraHeaders).forEach(function (name) {
      res.setHeader(name, extraHeaders[name]);
    });
  }
  res.end(body);
}

function defineRoute(options) {
  const methods = options.methods.map(function (method) {
    return String(method).toUpperCase();
  });
  const handler = options.handler;
  const csrf = options.csrf !== false;

  return async function route(req, res) {
    setBaseHeaders(res);
    const method = String(req.method || 'GET').toUpperCase();

    try {
      if (method === 'OPTIONS') {
        res.statusCode = 204;
        res.setHeader('Allow', methods.join(', '));
        res.end();
        return;
      }

      if (methods.indexOf(method) === -1) {
        sendJson(res, 405, { error: 'Method not allowed.' }, { Allow: methods.join(', ') });
        return;
      }

      // Cross-site HTML forms cannot set this header. Combined with JSON-only
      // request bodies and SameSite cookies, this blocks CSRF on mutations.
      if (method !== 'GET' && method !== 'HEAD' && csrf) {
        const requestedWith = String(req.headers['x-requested-with'] || '').toLowerCase();
        if (requestedWith !== 'relay') {
          sendJson(res, 403, { error: 'Request blocked.' });
          return;
        }
      }

      await handler(req, res);
    } catch (error) {
      if (res.writableEnded) return;

      if (error && error.status) {
        const payload = { error: error.message };
        if (error.code) payload.code = error.code;
        sendJson(res, error.status, payload, error.headers);
        return;
      }

      console.error('[relay] Unhandled API error:', error && error.message ? error.message : error);
      sendJson(res, 500, { error: 'Something went wrong. Please try again.' });
    }
  };
}

function readJsonBody(req) {
  const lengthHeader = req.headers && req.headers['content-length'];
  if (lengthHeader && Number(lengthHeader) > MAX_BODY_BYTES) {
    throw httpError(413, 'Request body is too large.');
  }

  if (req.bodyParseError) {
    throw httpError(400, 'Request body must be valid JSON.');
  }

  let body = req.body;

  if (Buffer.isBuffer(body)) {
    body = body.toString('utf8');
  }

  if (typeof body === 'string') {
    if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) {
      throw httpError(413, 'Request body is too large.');
    }
    if (!body.trim()) {
      throw httpError(400, 'Request body is required.');
    }
    try {
      body = JSON.parse(body);
    } catch (error) {
      throw httpError(400, 'Request body must be valid JSON.');
    }
  }

  if (body === undefined || body === null) {
    throw httpError(400, 'Request body is required.');
  }

  if (typeof body !== 'object' || Array.isArray(body)) {
    throw httpError(400, 'Request body must be a JSON object.');
  }

  return body;
}

function getClientIp(req) {
  const headers = req.headers || {};
  const forwarded = headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim().slice(0, 100);
  }
  const realIp = headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.length > 0) {
    return realIp.trim().slice(0, 100);
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function isSecureRequest(req) {
  const headers = req.headers || {};
  const proto = String(headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  if (req.socket && req.socket.encrypted) return true;
  return process.env.VERCEL === '1';
}

module.exports = {
  MAX_BODY_BYTES: MAX_BODY_BYTES,
  httpError: httpError,
  sendJson: sendJson,
  defineRoute: defineRoute,
  readJsonBody: readJsonBody,
  getClientIp: getClientIp,
  isSecureRequest: isSecureRequest
};
