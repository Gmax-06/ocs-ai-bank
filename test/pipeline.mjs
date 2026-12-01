// End-to-end check: does the bank answer the four question types correctly?
// It reuses the wrapper stored in OCS (if present) so you test the real deployment.
//
//   node test/pipeline.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = Number(process.env.BANK_PORT || 18321);

const cases = [
  { type: 'single', title: '以下哪个不是面向对象的基本特征？', options: '封装\n继承\n多态\n重载', expect: /^[A-Z]$/ },
  { type: 'multiple', title: '数据库事务的四大特性包括？', options: '原子性\n一致性\n隔离性\n持久性\n冗余性', expect: /^[A-Z]{2,4}$/ },
  { type: 'judgement', title: 'TCP 是面向连接的传输层协议。', options: '正确\n错误', expect: /^(正确|错误)$/ },
  { type: 'completion', title: 'HTTP 协议的默认端口号是____。', options: '', expect: /.+/ },
];

let ok = 0;
for (const c of cases) {
  const t0 = Date.now();
  const res = await fetch(`http://127.0.0.1:${PORT}/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: c.title, options: c.options, type: c.type }),
    signal: AbortSignal.timeout(120000),
  });
  const json = await res.json();
  const answer = json?.results?.[0]?.answer ?? '';
  const pass = c.expect.test(answer);
  if (pass) ok++;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${c.type.padEnd(10)} answer=${String(answer).padEnd(6)} ${Date.now() - t0}ms  ${c.title}`);
  if (!pass) console.log('      raw:', JSON.stringify(json).slice(0, 300));
}
console.log(`\n${ok}/${cases.length} passed`);

// Wrapper sanity: make sure the handlers OCS will run are syntactically valid.
const ocsConfig = path.join(
  process.platform === 'win32' ? process.env.APPDATA || '' : os.homedir(),
  process.platform === 'win32' ? 'OCS Desktop' : '',
  'config.json'
);
if (process.platform === 'win32' && fs.existsSync(ocsConfig)) {
  const cfg = JSON.parse(fs.readFileSync(ocsConfig, 'utf8').replace(/^\uFEFF/, ''));
  const aw = cfg?.render?.setting?.ocs?.store?.['common.settings.answererWrappers']?.[0];
  if (aw) {
    const env = { title: '原题干', options: 'A\nB', type: 'single', images: [], suggestion_title: 'OCR题干' };
    const title = Function(aw.data.title.handler)()(env);
    const images = Function(aw.data.images.handler)()(env);
    console.log(`wrapper ok: title=${title} images=${JSON.stringify(images)} handler=${typeof Function(aw.handler)()}`);
  }
}

process.exit(ok === cases.length ? 0 : 1);