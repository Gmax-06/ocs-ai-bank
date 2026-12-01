#!/usr/bin/env node
// Keeps the bank healthy and the OCS config patched.
//
//   node watch.mjs
//
// 1) every 60s: GET /health; if the bank died, spawn server.mjs again.
// 2) every 10s: if OCS Desktop is not running, re-apply the wrapper (idempotent).
//    OCS rewrites config.json from memory when it exits, which would otherwise
//    silently drop the wrapper.

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(ROOT, 'data');
const LOG_DIR = path.join(ROOT, 'logs');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(LOG_DIR, { recursive: true });

const PID_FILE = path.join(DATA_DIR, 'watch.pid');
const HEALTH_URL = `http://127.0.0.1:${process.env.BANK_PORT || 18321}/health`;

// ---------- single instance ----------
try {
  const old = Number(fs.readFileSync(PID_FILE, 'utf8'));
  if (old) { process.kill(old, 0); console.log(`[watch] already running (pid ${old})`); process.exit(0); }
} catch { /* not running */ }
fs.writeFileSync(PID_FILE, String(process.pid));

function log(msg) {
  fs.appendFileSync(path.join(LOG_DIR, 'watch.log'), `[${new Date().toISOString()}] ${msg}\n`);
}

function ocsRunning() {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq OCS Desktop.exe', '/FO', 'CSV', '/NH'], {
        encoding: 'utf8', windowsHide: true,
      });
      return out.includes('OCS Desktop.exe');
    }
    const out = execFileSync('pgrep', ['-fi', 'OCS Desktop'], { encoding: 'utf8' });
    return out.trim().length > 0;
  } catch {
    return false;
  }
}

async function healthOk() {
  try {
    const r = await fetch(HEALTH_URL, { signal: AbortSignal.timeout(3000) });
    return r.ok;
  } catch {
    return false;
  }
}

function applyConfig() {
  try {
    const out = execFileSync(process.execPath, [path.join(ROOT, 'apply-config.mjs')], { encoding: 'utf8', windowsHide: true });
    const line = out.trim().split(/\r?\n/).pop();
    log('apply-config: ' + line);
  } catch (e) {
    log('apply-config failed: ' + (e.stderr || e.message));
  }
}

let wasRunning = ocsRunning();
let lastApply = 0;
log(`watcher started; OCS running=${wasRunning}`);
applyConfig();
lastApply = Date.now();

async function ensureServer() {
  if (await healthOk()) return;
  log('题库服务无响应，尝试拉起');
  const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  await new Promise((r) => setTimeout(r, 3000));
  log('拉起结果: ' + ((await healthOk()) ? '已恢复' : '仍不可用'));
}

ensureServer();
let lastHealthLog = 0;
setInterval(() => {
  healthOk().then((ok) => {
    if (!ok && Date.now() - lastHealthLog > 30000) {
      lastHealthLog = Date.now();
      ensureServer();
    }
  });
}, 60000);

setInterval(() => {
  const now = ocsRunning();
  if (wasRunning && !now) log('OCS Desktop 已退出');
  wasRunning = now;
  if (!now && Date.now() - lastApply > 30000) {
    applyConfig();
    lastApply = Date.now();
  }
}, 10000);