#!/usr/bin/env node
// ocs-ai-bank — a local question bank for OCS (online-course-script)
//
// Protocol (OCS answererWrappers):
//   POST /search  { title, options, type, images? }
//   -> { results: [{ question, answer, extra_data }] }
//
// GET /health  -> { ok, stats, models }
//
// Zero dependencies. Node >= 18.17 (uses global fetch / AbortSignal.timeout).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const LOG_DIR = path.join(ROOT, 'logs');
const DATA_DIR = path.join(ROOT, 'data');
fs.mkdirSync(LOG_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

const CONFIG_PATH = path.join(ROOT, 'config.json');
const EXAMPLE_PATH = path.join(ROOT, 'config.example.json');

function loadConfig() {
  const file = fs.existsSync(CONFIG_PATH) ? CONFIG_PATH : null;
  if (!file) {
    console.error('[ocs-ai-bank] 找不到 config.json。');
    console.error('  先执行：cp config.example.json config.json，然后填入你的模型地址和 API Key。');
    console.error(`  示例：${EXAMPLE_PATH}`);
    process.exit(1);
  }
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  try {
    return JSON.parse(raw);
  } catch (e) {
    console.error(`[ocs-ai-bank] config.json 解析失败：${e.message}`);
    console.error('  常见原因：用记事本另存后带上了 UTF-8 BOM，或手改后多了逗号。');
    process.exit(1);
  }
}

const cfg = loadConfig();

// ---------- logging ----------
function log(line) {
  const stamp = new Date().toISOString();
  const day = stamp.slice(0, 10);
  const row = `[${stamp}] ${line}\n`;
  fs.appendFile(path.join(LOG_DIR, `bank-${day}.log`), row, () => {});
  if (cfg.debug) process.stdout.write(row);
}

// ---------- credentials ----------
function apiKeyOf(provider) {
  if (provider.apiKey) return provider.apiKey;
  if (provider.apiKeyEnv && process.env[provider.apiKeyEnv]) return process.env[provider.apiKeyEnv];
  return '';
}

// ---------- cache ----------
const cacheFile = path.join(DATA_DIR, 'cache.json');
let cache = {};
try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { cache = {}; }
let cacheDirty = false;
setInterval(() => {
  if (!cacheDirty) return;
  cacheDirty = false;
  try { fs.writeFileSync(cacheFile, JSON.stringify(cache)); } catch (e) { log('cache write failed: ' + e.message); }
}, 5000).unref();

// ---------- text normalisation ----------
const normalize = (s) => String(s || '')
  .replace(/[\u3000\s]+/g, '')
  .replace(/[，。！？；：""''、（）【】《》]/g, '')
  .replace(/[,.\-!?;:'"()[\]<>\s]/g, '')
  .toLowerCase();

function cacheKey(env) {
  const imgDigest = (env.images || [])
    .map((u) => crypto.createHash('sha1').update(u).digest('hex').slice(0, 16))
    .join(',');
  return crypto.createHash('sha1')
    .update([env.type, env.title, env.options, imgDigest].join('\u0001'))
    .digest('hex');
}

// ---------- concurrency limiter ----------
let running = 0;
const waiters = [];
async function acquire() {
  if (running < (cfg.concurrency || 2)) { running++; return; }
  await new Promise((res) => waiters.push(res));
  running++;
}
function release() {
  running--;
  const next = waiters.shift();
  if (next) next();
}

// ---------- model call ----------
async function chat(provider, messages, timeoutMs, override) {
  const key = apiKeyOf(provider);
  if (!key) throw new Error(`缺少 API Key（${provider.model}），请设置环境变量 ${provider.apiKeyEnv || 'API_KEY'}`);
  const res = await fetch(provider.baseURL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({
      model: provider.model,
      messages,
      temperature: override?.temperature ?? provider.temperature ?? 0.2,
      max_tokens: override?.maxTokens ?? provider.maxTokens ?? 1500,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  const json = JSON.parse(text);
  const msg = json?.choices?.[0]?.message ?? {};
  const content = msg.content ?? '';
  // Reasoning models occasionally return empty content (tokens spent on reasoning).
  return { content, reasoning: msg.reasoning_content || '' };
}

// ---------- prompt ----------
function buildPrompt(env) {
  const opts = String(env.options || '').split('\n').filter((l) => l.trim().length > 0);
  const withLetters = opts.map((o, i) => `${String.fromCharCode(65 + i)}. ${o.trim()}`).join('\n');
  const type = env.type || 'unknown';
  const typeHint = {
    single: '单选题：返回唯一正确选项的字母，例如 "B"。',
    multiple: '多选题：返回所有正确选项的字母，按字母顺序拼接，例如 "ACD"。',
    judgement: '判断题：只返回 "正确" 或 "错误"。',
    completion: '填空题：返回填空答案原文；如果有多个空，按顺序用 # 分隔，例如 "答案一#答案二"。',
    unknown: '未知题型：若有选项按选择题作答（返回字母），否则直接给出简洁答案。',
  }[type] || '按题意作答。';

  const images = Array.isArray(env.images) ? env.images : [];
  const system = [
    '你是中国高校网课平台的答题引擎，答对率优先，不要解释过程。',
    '只输出一个 JSON 对象，形如 {"answer":"...","confidence":0.0}，不要输出任何其他文字。',
    'confidence 是你对答案正确性的把握，0 到 1。',
  ].join('\n');

  const user = [
    `题型：${type}`,
    `题目：${env.title || ''}`,
    opts.length ? `选项：\n${withLetters}` : '选项：（无）',
    images.length
      ? `附件：题目/选项中带 ${images.length} 张图片（按 [图片1]、[图片2] 顺序对应），请结合图片中的文字、公式、图表作答。`
      : '',
    `要求：${typeHint}`,
  ].filter(Boolean).join('\n');

  const userContent = images.length
    ? [{ type: 'text', text: user }, ...images.map((url) => ({ type: 'image_url', image_url: { url } }))]
    : user;

  return [
    { role: 'system', content: system },
    { role: 'user', content: userContent },
  ];
}

function parseAnswer(content, env) {
  let answer = '';
  let confidence = 0.7;
  const jsonMatch = String(content).match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const j = JSON.parse(jsonMatch[0]);
      answer = String(j.answer ?? '').trim();
      if (typeof j.confidence === 'number') confidence = j.confidence;
    } catch { /* fall through */ }
  }
  if (!answer) {
    answer = String(content).trim().split('\n')[0].replace(/^答案[:：]\s*/, '').trim();
  }
  return { answer, confidence };
}

// ---------- answer coercion (letters / 正确 / 填空) ----------
function coerceAnswer(raw, env) {
  const opts = String(env.options || '').split('\n').filter((l) => l.trim().length > 0).map((s) => s.trim());
  const type = env.type || 'unknown';
  const answer = String(raw || '').trim().replace(/^答案[:：]\s*/, '');

  if (type === 'judgement') {
    const t = normalize(answer);
    if (/^(正确|对|是|√|true|t|yes|y)$/.test(t)) return '正确';
    if (/^(错误|错|否|×|x|false|f|no|n|不对)$/.test(t)) return '错误';
    return answer;
  }

  if (type === 'completion') {
    return answer.replace(/\s*\n\s*/g, '#').replace(/#+/g, '#').replace(/^#|#$/g, '');
  }

  const letters = (answer.toUpperCase().match(/[A-Z]/g) || []).filter((ch) => {
    const i = ch.charCodeAt(0) - 65;
    return opts.length ? i >= 0 && i < opts.length : false;
  });
  const uniq = [...new Set(letters)].sort();

  if (uniq.length) {
    if (type === 'single') return uniq[0];
    return uniq.join('');
  }

  if (opts.length) {
    const normAnswer = normalize(answer);
    const hits = opts
      .map((o, i) => ({ i, hit: normalize(o) === normAnswer || normAnswer.includes(normalize(o)) }))
      .filter((x) => x.hit)
      .map((x) => String.fromCharCode(65 + x.i));
    if (hits.length) return type === 'single' ? hits[0] : hits.join('');
  }

  return answer;
}

async function answer(env) {
  const messages = buildPrompt(env);
  const hasImages = Array.isArray(env.images) && env.images.length > 0;
  const providers = [cfg.primary, ...(cfg.fallbacks || [])]
    .filter(Boolean)
    .filter((p) => !hasImages || p.supportsImage);

  if (!providers.length) throw new Error('没有支持图片的模型可用（在 config.json 里给某个 provider 设 "supportsImage": true）');

  let lastErr;
  for (const p of providers) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const out = await chat(p, messages, p.timeoutMs || cfg.timeoutMs || 60000, attempt ? { maxTokens: 3000, temperature: 0 } : undefined);
        const rawText = String(out.content || '').trim() || String(out.reasoning || '').trim();
        const { answer: raw, confidence } = parseAnswer(rawText, env);
        const final = coerceAnswer(raw, env);
        if (!final) throw new Error('empty answer');
        return { answer: final, confidence, model: p.model, raw };
      } catch (e) {
        lastErr = e;
        log(`provider ${p.model} attempt ${attempt + 1} failed: ${e.message}`);
      }
    }
  }
  throw lastErr || new Error('no provider available');
}

// ---------- http ----------
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization',
  'Access-Control-Max-Age': '86400',
};

function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...CORS });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

const stats = { total: 0, cached: 0, failed: 0, started: Date.now() };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }

  if (url.pathname === '/health') {
    return send(res, 200, {
      ok: true,
      stats,
      models: [cfg.primary?.model, ...(cfg.fallbacks || []).map((f) => f.model)].filter(Boolean),
    });
  }

  if (url.pathname !== '/search') return send(res, 404, { error: 'not found' });
  if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });

  let body = '';
  for await (const chunk of req) body += chunk;
  let env;
  try { env = JSON.parse(body || '{}'); } catch { return send(res, 400, { error: 'bad json' }); }

  env.type = String(env.type || 'unknown');
  env.title = String(env.title || '');
  env.options = String(env.options || '');
  env.images = (Array.isArray(env.images) ? env.images : [])
    .filter((u) => typeof u === 'string' && /^data:image\//.test(u))
    .slice(0, 6);

  if (!env.title && !env.images.length) return send(res, 200, { results: [] });

  const key = cacheKey(env);
  if (cache[key]) {
    stats.total++; stats.cached++;
    log(`HIT  ${env.type} | ${env.title.slice(0, 60)} => ${cache[key].answer}`);
    return send(res, 200, { results: [cache[key]], cached: true });
  }

  stats.total++;
  const t0 = Date.now();
  await acquire();
  try {
    const out = await answer(env);
    const result = {
      question: env.title,
      answer: out.answer,
      extra_data: {
        confidence: out.confidence,
        model: out.model,
        raw: out.raw,
        latency_ms: Date.now() - t0,
        source: 'ocs-ai-bank',
      },
    };
    cache[key] = result;
    cacheDirty = true;
    log(`ASK  ${env.type} | ${env.title.slice(0, 60)} => ${out.answer} (${out.confidence}, ${out.model}, ${Date.now() - t0}ms)`);
    send(res, 200, { results: [result] });
  } catch (e) {
    stats.failed++;
    log(`FAIL ${env.type} | ${env.title.slice(0, 60)} => ${e.message}`);
    send(res, 200, { results: [], error: e.message });
  } finally {
    release();
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    log(`端口 ${cfg.port} 已被占用，可能已有一个实例在跑，退出`);
    process.exit(0);
  }
  log('server error: ' + e.message);
  process.exit(1);
});

const host = cfg.host || '127.0.0.1';
server.listen(cfg.port, host, () => {
  log(`server listening on http://${host}:${cfg.port}`);
  console.log(`[ocs-ai-bank] listening on http://${host}:${cfg.port}  model=${cfg.primary?.model}`);
});