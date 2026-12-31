'use strict';

const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const RESERVED_USERNAMES = [
  'admin', 'administrator', 'root', 'system', 'support', 'moderator',
  'relay', 'official', 'staff', 'help', 'security'
];
const REPORT_REASONS = ['spam', 'harassment', 'impersonation', 'other'];

function trim(value) {
  return String(value).replace(/^\s+|\s+$/g, '');
}

// Used for login and lookup. Strips a leading @ and lowercases.
function normalizeUsername(value) {
  if (typeof value !== 'string') return '';
  return trim(value).replace(/^@+/, '').toLowerCase();
}

function validateUsername(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Enter a username.' };
  }
  const username = trim(raw);
  if (!username) {
    return { ok: false, error: 'Enter a username.' };
  }
  if (!USERNAME_RE.test(username)) {
    return { ok: false, error: 'Username must be 3-20 characters using letters, numbers and underscores.' };
  }
  const normalized = username.toLowerCase();
  if (RESERVED_USERNAMES.indexOf(normalized) !== -1) {
    return { ok: false, error: 'That username is reserved. Choose another.' };
  }
  return { ok: true, value: username, normalized: normalized };
}

function validateNewPassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    return { ok: false, error: 'Enter a password.' };
  }
  if (password.length < 8) {
    return { ok: false, error: 'Password must be at least 8 characters.' };
  }
  if (password.length > 128) {
    return { ok: false, error: 'Password must be 128 characters or fewer.' };
  }
  return { ok: true, value: password };
}

function validateMessageBody(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Write a message first.' };
  }
  const body = trim(raw);
  if (!body) {
    return { ok: false, error: 'Write a message first.' };
  }
  if (body.indexOf('\u0000') !== -1) {
    return { ok: false, error: 'That message contains unsupported characters.' };
  }
  if (body.length > 2000) {
    return { ok: false, error: 'Messages can be up to 2,000 characters.' };
  }
  return { ok: true, value: body };
}

function validateReport(reason, details) {
  if (typeof reason !== 'string' || REPORT_REASONS.indexOf(reason) === -1) {
    return { ok: false, error: 'Choose a reason for the report.' };
  }
  let cleanDetails = '';
  if (details !== undefined && details !== null) {
    if (typeof details !== 'string') {
      return { ok: false, error: 'Report details must be text.' };
    }
    cleanDetails = trim(details);
    if (cleanDetails.indexOf('\u0000') !== -1) {
      return { ok: false, error: 'Report details contain unsupported characters.' };
    }
    if (cleanDetails.length > 500) {
      return { ok: false, error: 'Report details must be 500 characters or fewer.' };
    }
  }
  return { ok: true, reason: reason, details: cleanDetails || null };
}

function parseId(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value);
  if (!/^[1-9][0-9]{0,17}$/.test(text)) return null;
  return text;
}

// Cursors may be 0: after=0 means "all messages", which the client uses when
// the first message in an empty conversation was just sent.
function parseCursor(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value);
  if (!/^[0-9]{1,18}$/.test(text)) return null;
  return text;
}

function parseLimit(value, fallback, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const text = String(value);
  if (!/^[0-9]{1,4}$/.test(text)) return null;
  const number = Number(text);
  if (number < 1) return null;
  return Math.min(number, max);
}

module.exports = {
  trim: trim,
  normalizeUsername: normalizeUsername,
  validateUsername: validateUsername,
  validateNewPassword: validateNewPassword,
  validateMessageBody: validateMessageBody,
  validateReport: validateReport,
  parseId: parseId,
  parseCursor: parseCursor,
  parseLimit: parseLimit,
  REPORT_REASONS: REPORT_REASONS
};
