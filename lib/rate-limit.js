'use strict';

const crypto = require('crypto');
const { relay } = require('./database');
const { httpError, getClientIp } = require('./http');

// A short, non-reversible key for IP-based limits. API keys are never stored raw.
function clientRateKey(req) {
  return crypto.createHash('sha256').update(String(getClientIp(req))).digest('hex').slice(0, 24);
}

async function enforceRateLimit(key, limit, windowSeconds) {
  const { data, error } = await relay().rpc('relay_rate_hit', {
    p_key: key,
    p_limit: limit,
    p_window_seconds: windowSeconds
  });

  const row = Array.isArray(data) ? data[0] : data;

  if (error || !row) {
    console.error('[relay] Rate limit check failed:', error && error.message ? error.message : 'no data');
    throw httpError(500, 'Service is temporarily unavailable. Please try again.');
  }

  if (!row.allowed) {
    const retryAfter = Math.max(1, Number(row.retry_after) || windowSeconds);
    throw httpError(
      429,
      'Too many requests. Please wait a moment and try again.',
      'RATE_LIMITED',
      { 'Retry-After': String(retryAfter) }
    );
  }

  return row;
}

module.exports = {
  clientRateKey: clientRateKey,
  enforceRateLimit: enforceRateLimit
};
