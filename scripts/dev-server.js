'use strict';

// Local development server for Relay.
// It serves /public as static files and runs /api/**/*.js as Vercel-style
// (req, res) handlers, so the same code works locally and on Vercel.

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { URL } = require('url');
const { sendJson, MAX_BODY_BYTES } = require('../lib/http');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const API_DIR = path.join(ROOT, 'api');

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);

  lines.forEach(function (line) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.charAt(0) === '#') return;

    const index = trimmed.indexOf('=');
    if (index < 1) return;

    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if (
      (value.charAt(0) === '"' && value.charAt(value.length - 1) === '"') ||
      (value.charAt(0) === "'" && value.charAt(value.length - 1) === "'")
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  });
}

loadEnvFile(path.join(ROOT, '.env.local'));
loadEnvFile(path.join(ROOT, '.env'));

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
};

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectApiRoutes(dir, parts, routes) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });

  entries.forEach(function (entry) {
    if (entry.isDirectory()) {
      collectApiRoutes(path.join(dir, entry.name), parts.concat(entry.name), routes);
      return;
    }
    if (!entry.isFile() || !/\.js$/.test(entry.name)) return;

    const fileParts = parts.slice();
    const base = entry.name.replace(/\.js$/, '');
    if (base !== 'index') fileParts.push(base);

    const paramNames = [];
    const patternParts = fileParts.map(function (part) {
      const match = /^\[([A-Za-z0-9_]+)\]$/.exec(part);
      if (match) {
        paramNames.push(match[1]);
        return '([^/]+)';
      }
      return escapeRegex(part);
    });

    const pattern = '^/api/' + patternParts.join('/') + '$';
    routes.push({
      regex: new RegExp(pattern),
      paramNames: paramNames,
      file: path.join(dir, entry.name)
    });
  });
}

const apiRoutes = [];
if (fs.existsSync(API_DIR)) collectApiRoutes(API_DIR, [], apiRoutes);

function readBody(req) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let size = 0;
    let finished = false;

    req.on('data', function (chunk) {
      if (finished) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        finished = true;
        const error = new Error('Request body is too large.');
        error.code = 'TOO_LARGE';
        reject(error);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', function () {
      if (!finished) resolve(Buffer.concat(chunks));
    });

    req.on('error', function (error) {
      if (!finished) reject(error);
    });
  });
}

async function handleApi(req, res, url) {
  for (let i = 0; i < apiRoutes.length; i += 1) {
    const route = apiRoutes[i];
    const match = route.regex.exec(url.pathname);
    if (!match) continue;

    const query = Object.create(null);
    url.searchParams.forEach(function (value, key) {
      if (key in query) {
        query[key] = Array.isArray(query[key]) ? query[key].concat(value) : [query[key], value];
      } else {
        query[key] = value;
      }
    });

    for (let j = 0; j < route.paramNames.length; j += 1) {
      try {
        query[route.paramNames[j]] = decodeURIComponent(match[j + 1]);
      } catch (error) {
        sendJson(res, 400, { error: 'Invalid URL.' });
        return;
      }
    }

    req.query = query;

    const contentLength = Number(req.headers['content-length']);
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      req.resume();
      sendJson(res, 413, { error: 'Request body is too large.' });
      return;
    }

    try {
      const raw = await readBody(req);
      if (raw.length > 0) {
        const text = raw.toString('utf8');
        const contentType = String(req.headers['content-type'] || '').toLowerCase();
        if (contentType.indexOf('application/json') !== -1) {
          try {
            req.body = JSON.parse(text);
          } catch (error) {
            req.bodyParseError = true;
          }
        } else {
          req.body = text;
        }
      }
    } catch (error) {
      if (error.code === 'TOO_LARGE') {
        sendJson(res, 413, { error: 'Request body is too large.' });
        return;
      }
      console.error('[relay] Could not read request body:', error.message);
      sendJson(res, 400, { error: 'Could not read the request.' });
      return;
    }

    try {
      const handler = require(route.file);
      await handler(req, res);
    } catch (error) {
      console.error('[relay] Dev API error:', error && error.stack ? error.stack : error);
      if (!res.writableEnded) {
        sendJson(res, 500, { error: 'Something went wrong. Please try again.' });
      }
    }
    return;
  }

  sendJson(res, 404, { error: 'Not found.' });
}

function sendText(res, status, text) {
  if (res.writableEnded) return;
  const body = Buffer.from(text, 'utf8');
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Length', String(body.length));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(body);
}

async function handleStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    sendText(res, 405, 'Method not allowed.');
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (error) {
    sendText(res, 400, 'Bad request.');
    return;
  }

  if (pathname === '/') pathname = '/index.html';

  const filePath = path.resolve(PUBLIC_DIR, '.' + pathname);
  if (filePath !== PUBLIC_DIR && filePath.indexOf(PUBLIC_DIR + path.sep) !== 0) {
    sendText(res, 403, 'Forbidden.');
    return;
  }

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (error) {
    sendText(res, 404, 'Not found.');
    return;
  }

  if (!stat.isFile()) {
    sendText(res, 404, 'Not found.');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const type = MIME_TYPES[ext] || 'application/octet-stream';
  const etag = 'W/"' + stat.size.toString(16) + '-' + Math.floor(stat.mtimeMs).toString(16) + '"';

  Object.keys(SECURITY_HEADERS).forEach(function (name) {
    res.setHeader(name, SECURITY_HEADERS[name]);
  });
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', ext === '.html' ? 'public, max-age=0, must-revalidate' : 'public, max-age=3600');
  res.setHeader('ETag', etag);
  res.setHeader('Vary', 'Accept-Encoding');

  if (req.headers['if-none-match'] === etag) {
    res.statusCode = 304;
    res.end();
    return;
  }

  let body = fs.readFileSync(filePath);
  const acceptEncoding = String(req.headers['accept-encoding'] || '');

  if (body.length > 256 && /\bgzip\b/.test(acceptEncoding)) {
    body = await new Promise(function (resolve, reject) {
      zlib.gzip(body, function (error, compressed) {
        if (error) reject(error);
        else resolve(compressed);
      });
    });
    res.setHeader('Content-Encoding', 'gzip');
  }

  res.statusCode = 200;
  res.setHeader('Content-Length', String(body.length));
  if (req.method === 'HEAD') res.end();
  else res.end(body);
}

const server = http.createServer(function (req, res) {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (error) {
    sendText(res, 400, 'Bad request.');
    return;
  }

  const work = url.pathname.indexOf('/api/') === 0 || url.pathname === '/api'
    ? handleApi(req, res, url)
    : handleStatic(req, res, url);

  Promise.resolve(work).catch(function (error) {
    console.error('[relay] Dev server error:', error && error.stack ? error.stack : error);
    if (!res.writableEnded) sendText(res, 500, 'Something went wrong.');
  });
});

const PORT = Number(process.env.PORT) || 3000;

server.listen(PORT, '0.0.0.0', function () {
  console.log('[relay] Local server: http://localhost:' + PORT);
  console.log('[relay] Static: ' + PUBLIC_DIR);
  console.log('[relay] API routes: ' + apiRoutes.length);
  console.log('[relay] Supabase configured: ' + (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY ? 'yes' : 'no'));
});

server.on('error', function (error) {
  console.error('[relay] Server error:', error.message);
  process.exit(1);
});

function shutdown() {
  server.close(function () {
    process.exit(0);
  });
  setTimeout(function () { process.exit(0); }, 2000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
