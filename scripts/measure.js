'use strict';

// Measures the transfer size of the static client files.
// Usage: npm run measure

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const FILES = ['public/index.html', 'public/style.css', 'public/app.js'];

function kb(bytes) {
  return (bytes / 1024).toFixed(2) + ' KB';
}

let rawTotal = 0;
let gzipTotal = 0;
let brotliTotal = 0;

console.log('Relay static client size');
console.log('');
console.log('File                 Raw        Gzip       Brotli');
console.log('-------------------------------------------------------');

FILES.forEach(function (relative) {
  const file = path.join(ROOT, relative);
  const body = fs.readFileSync(file);
  const gzip = zlib.gzipSync(body, { level: 9 });
  const brotli = zlib.brotliCompressSync(body, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11
    }
  });

  rawTotal += body.length;
  gzipTotal += gzip.length;
  brotliTotal += brotli.length;

  const name = relative.replace('public/', '');
  console.log(
    name.padEnd(20) + ' ' +
    kb(body.length).padEnd(10) + ' ' +
    kb(gzip.length).padEnd(10) + ' ' +
    kb(brotli.length)
  );
});

console.log('-------------------------------------------------------');
console.log(
  'TOTAL'.padEnd(20) + ' ' +
  kb(rawTotal).padEnd(10) + ' ' +
  kb(gzipTotal).padEnd(10) + ' ' +
  kb(brotliTotal)
);
console.log('');
console.log('Gzip is the fallback. Brotli is what modern browsers and Vercel use when supported.');
console.log('API responses are JSON with Cache-Control: no-store and are compressed by Vercel.');
