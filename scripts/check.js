'use strict';

// Lightweight static checks for Relay.
// Usage: npm run check

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const acorn = require('acorn');

const ROOT = path.resolve(__dirname, '..');
let failures = 0;

function fail(message) {
  failures += 1;
  console.error('FAIL: ' + message);
}

function pass(message) {
  console.log('ok:   ' + message);
}

function walk(dir, files) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach(function (entry) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (entry.isFile() && /\.js$/.test(entry.name)) files.push(full);
  });
  return files;
}

// 1. The browser client must parse as strict ES5.
try {
  const source = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  acorn.parse(source, { ecmaVersion: 5, allowReserved: false });
  pass('public/app.js is valid ES5');
} catch (error) {
  fail('public/app.js is not valid ES5: ' + error.message);
}

// 2. Server files must have valid syntax for the current Node runtime.
const serverFiles = []
  .concat(walk(path.join(ROOT, 'api'), []))
  .concat(walk(path.join(ROOT, 'lib'), []))
  .concat(walk(path.join(ROOT, 'scripts'), []));

let serverOk = true;
serverFiles.forEach(function (file) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    serverOk = false;
    fail('Syntax check failed: ' + path.relative(ROOT, file) + '\n' + String(error.stderr || error.message));
  }
});
if (serverOk) pass(serverFiles.length + ' server/dev JS files pass node --check');

// 3. JSON files.
['package.json', 'vercel.json'].forEach(function (file) {
  try {
    JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
    pass(file + ' is valid JSON');
  } catch (error) {
    fail(file + ' is not valid JSON: ' + error.message);
  }
});

// 4. Required files.
[
  'public/index.html',
  'public/style.css',
  'public/app.js',
  'supabase/schema.sql',
  'README.md',
  '.env.example',
  'vercel.json'
].forEach(function (file) {
  if (fs.existsSync(path.join(ROOT, file))) pass(file + ' exists');
  else fail(file + ' is missing');
});

// 5. Client weight and legacy-hostile features.
const css = fs.readFileSync(path.join(ROOT, 'public/style.css'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');

const cssBans = [
  [/var\(--/, 'CSS custom properties (var())'],
  [/display\s*:\s*grid/, 'CSS grid'],
  [/linear-gradient|radial-gradient|conic-gradient/, 'CSS gradients'],
  [/@keyframes|\banimation\s*:|\btransition\s*:/, 'CSS animations/transitions'],
  [/@import/, 'CSS @import'],
  [/url\(\s*['"]?https?:/i, 'remote CSS URL']
];

cssBans.forEach(function (rule) {
  if (rule[0].test(css)) fail('style.css uses ' + rule[1]);
});
pass('style.css avoids CSS variables, grid, gradients, animations, @import and remote URLs');

if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) fail('index.html contains an inline script');
else pass('index.html has no inline script');

if (/<style[\s>]/i.test(html)) fail('index.html contains an inline style block');
else pass('index.html has no inline style block');

if (/https?:\/\//i.test(html)) fail('index.html references an external URL');
else pass('index.html has no external URLs');

const clientFiles = ['index.html', 'style.css', 'app.js'].map(function (name) {
  return fs.statSync(path.join(ROOT, 'public', name)).size;
});
const clientTotal = clientFiles.reduce(function (sum, size) { return sum + size; }, 0);
pass('static client raw size is ' + (clientTotal / 1024).toFixed(2) + ' KB');

if (failures > 0) {
  console.error('\n' + failures + ' check(s) failed.');
  process.exit(1);
}

console.log('\nAll static checks passed.');
