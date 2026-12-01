// Check that the vision path works: send an image question to the bank.
//
//   node test/image.mjs ./question.png
//
// The model must be configured with "supportsImage": true.

import fs from 'node:fs';
import path from 'node:path';

const file = process.argv[2];
if (!file) {
  console.error('usage: node test/image.mjs <image.png>');
  process.exit(1);
}
const abs = path.resolve(file);
if (!fs.existsSync(abs)) {
  console.error('file not found: ' + abs);
  process.exit(1);
}

const buf = fs.readFileSync(abs);
const ext = path.extname(abs).slice(1).toLowerCase() || 'png';
const dataUrl = `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${buf.toString('base64')}`;

const PORT = Number(process.env.BANK_PORT || 18321);
const t0 = Date.now();
const res = await fetch(`http://127.0.0.1:${PORT}/search`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ title: '', options: '18\n81\n99\n72', type: 'single', images: [dataUrl] }),
  signal: AbortSignal.timeout(120000),
});
const json = await res.json();
console.log(JSON.stringify(json, null, 2));
console.log(`${Date.now() - t0}ms`);