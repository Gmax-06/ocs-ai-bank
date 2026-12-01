#!/usr/bin/env node
// Write the ocs-ai-bank answerer wrapper into OCS Desktop's config.json.
//
//   node apply-config.mjs                 # patch OCS config (with backup)
//   node apply-config.mjs --print         # only print the wrapper JSON (paste it in OCS UI by hand)
//   node apply-config.mjs --type fetch    # use page fetch instead of GM_xmlhttpRequest
//   node apply-config.mjs --port 18321    # port the bank listens on
//   node apply-config.mjs --ocs-config <path>
//
// Notes:
//  - OCS Desktop reads its config at startup, so changes take effect after restarting it.
//  - While OCS is running it rewrites config.json from memory on exit, which is why
//    watch.mjs re-applies this file whenever OCS is closed.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// ---------- args ----------
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const valueOf = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const PORT = Number(valueOf('--port', '18321'));
const TYPE = valueOf('--type', 'GM_xmlhttpRequest');
const PRINT_ONLY = has('--print');
const DRY_RUN = has('--dry-run');

// ---------- where is OCS Desktop's config? ----------
function defaultOcsConfig() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'OCS Desktop', 'config.json');
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'OCS Desktop', 'config.json');
  }
  return path.join(home, '.config', 'OCS Desktop', 'config.json');
}

const OCS_CONFIG = valueOf('--ocs-config', defaultOcsConfig());

// ---------- the wrapper ----------
const wrapper = {
  name: 'AI 题库 (ocs-ai-bank)',
  homepage: `http://127.0.0.1:${PORT}`,
  url: `http://127.0.0.1:${PORT}/search`,
  method: 'post',
  type: TYPE,
  contentType: 'json',
  responseType: 'json',
  headers: { 'Content-Type': 'application/json' },
  data: {
    // When OCS has image optimisation on, it rewrites the stem with [图片1] placeholders
    // and passes the actual images in env.images; prefer the rewritten text.
    title: { handler: "return (env) => env.suggestion_title || env.title || ''" },
    options: { handler: "return (env) => env.suggestion_options || env.options || ''" },
    type: '${type}',
    images: { handler: 'return (env) => env.images || []' },
  },
  handler:
    'return (res) => (res && Array.isArray(res.results) ? res.results.map((r) => [r.question, r.answer, r.extra_data || {}]) : [])',
};

if (PRINT_ONLY) {
  console.log(JSON.stringify([wrapper], null, 2));
  process.exit(0);
}

// ---------- patch ----------
if (!fs.existsSync(OCS_CONFIG)) {
  console.error(`[apply-config] 找不到 OCS 配置文件：${OCS_CONFIG}`);
  console.error('  用 --ocs-config <path> 指定，或先在 OCS Desktop 里启动一次让它生成配置。');
  process.exit(1);
}

const raw = fs.readFileSync(OCS_CONFIG, 'utf8');
let cfg;
try {
  cfg = JSON.parse(raw.replace(/^\uFEFF/, ''));
} catch (e) {
  console.error(`[apply-config] 解析失败：${e.message}`);
  process.exit(1);
}

cfg.render = isObject(cfg.render) ? cfg.render : {};
cfg.render.setting = isObject(cfg.render.setting) ? cfg.render.setting : {};
cfg.render.setting.ocs = isObject(cfg.render.setting.ocs) ? cfg.render.setting.ocs : {};

const ocs = cfg.render.setting.ocs;
ocs.openSync = true;
ocs.store = isObject(ocs.store) ? ocs.store : {};

const KEY = 'common.settings.answererWrappers';
const existing = Array.isArray(ocs.store[KEY]) ? ocs.store[KEY] : [];
// drop our own previous entry (by name) and anything pointing at the same endpoint,
// so re-running never leaves two identical banks in the list
const others = existing.filter((w) => w && w.name !== wrapper.name && w.url !== wrapper.url);
ocs.store[KEY] = [wrapper, ...others];

const next = JSON.stringify(cfg, null, '\t');
if (next === raw) {
  console.log('[apply-config] 配置已是目标状态，无需修改');
  process.exit(0);
}

if (DRY_RUN) {
  console.log('[apply-config] --dry-run：将写入如下题库条目');
  console.log(JSON.stringify(ocs.store[KEY], null, 2));
  process.exit(0);
}

const bak = `${OCS_CONFIG}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
fs.writeFileSync(bak, raw, 'utf8');
fs.writeFileSync(OCS_CONFIG, next, 'utf8');

console.log(`[apply-config] 已写入 ${OCS_CONFIG}`);
console.log(`[apply-config] 题库：${wrapper.name} -> ${wrapper.url}（${wrapper.type}）`);
console.log(`[apply-config] 备份：${path.basename(bak)}`);
console.log('[apply-config] 重启 OCS Desktop 后生效。');

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}