/**
 * Headless Chrome check for WS-G modules at 390px and 1280px via CDP.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const publicDir = path.join(root, 'public');
const chromeBin = process.env.CHROME_PATH || 'google-chrome';

// Browser acceptance needs a real Chrome; skip loudly where none is installed
// (npm test must not fail on machines without a browser). Set CHROME_PATH to run.
if (spawnSync(chromeBin, ['--version'], { stdio: 'ignore' }).error) {
  console.log('SKIP tests/ws-g-browser-check.mjs: Chrome not found (set CHROME_PATH to run this browser test)');
  process.exit(0);
}

const outDir = '/opt/cursor/artifacts';
fs.mkdirSync(outDir, { recursive: true });

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2'
};

function startHarnessServer(port = 8765) {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    let filePath;
    if (urlPath === '/ws-g-harness.html' || urlPath === '/') {
      filePath = path.join(__dirname, 'ws-g-browser-harness.html');
    } else {
      filePath = path.join(publicDir, urlPath.replace(/^\//, ''));
    }
    if (!filePath.startsWith(publicDir) && !filePath.startsWith(__dirname)) {
      res.writeHead(403); res.end('forbidden'); return;
    }
    fs.readFile(filePath, (err, buf) => {
      if (err) { res.writeHead(404); res.end('missing ' + urlPath); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
      res.end(buf);
    });
  });
  return new Promise((resolve, reject) => {
    server.listen(port, '127.0.0.1', () => resolve(server));
    server.on('error', reject);
  });
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => {
      let d = '';
      res.on('data', c => { d += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(d)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

async function withChrome(width, height, fn) {
  const userData = `/tmp/ws-g-cdp-${width}-${Date.now()}`;
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const port = 9222 + (width % 100);
  const child = spawn(chromeBin, [
    '--headless=new', '--no-sandbox', '--disable-gpu',
    `--user-data-dir=${userData}`,
    `--remote-debugging-port=${port}`,
    `--window-size=${width},${height}`,
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', d => { stderr += d; });
  try {
    let version = null;
    for (let i = 0; i < 40; i++) {
      try { version = await getJson(`http://127.0.0.1:${port}/json/version`); break; } catch { await sleep(150); }
    }
    if (!version) throw Error('Chrome CDP not ready: ' + stderr.slice(-300));
    return await fn(port, width, height);
  } finally {
    try { child.kill('SIGKILL'); } catch { /* already exited */ }
    await sleep(200);
    for (let i = 0; i < 5; i++) {
      try {
        fs.rmSync(userData, { recursive: true, force: true });
        break;
      } catch {
        await sleep(150);
      }
    }
  }
}

function cdpSession(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const ready = new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });
  ws.on('message', raw => {
    const msg = JSON.parse(raw.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  async function send(method, params = {}) {
    await ready;
    const mid = ++id;
    return new Promise((resolve, reject) => {
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  }
  return {
    send,
    close: () => ws.close()
  };
}

async function runAt(width, height, shotName) {
  return withChrome(width, height, async (port) => {
    // Prefer PUT /json/new — some chromes need GET /json/list + Target.createTarget
    let tab;
    try {
      tab = await new Promise((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1', port,
          path: '/json/new?about:blank',
          method: 'PUT'
        }, res => {
          let d = '';
          res.on('data', c => { d += c; });
          res.on('end', () => {
            try { resolve(JSON.parse(d)); } catch (e) { reject(e); }
          });
        });
        req.on('error', reject);
        req.end();
      });
    } catch {
      const list = await getJson(`http://127.0.0.1:${port}/json/list`);
      tab = list[0];
    }
    const session = cdpSession(tab.webSocketDebuggerUrl);
    await session.send('Page.enable');
    await session.send('Runtime.enable');
    await session.send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 1, mobile: width <= 500
    });
    await session.send('Page.navigate', { url: 'http://127.0.0.1:8765/ws-g-harness.html' });
    // Wait for harness completion
    let report = '', pass = false;
    for (let i = 0; i < 80; i++) {
      await sleep(250);
      const r = await session.send('Runtime.evaluate', {
        expression: `({
          status: document.body.dataset.wsG || '',
          report: document.getElementById('report')?.textContent || '',
          overflow: (() => {
            const s = document.querySelector('.as-studio');
            return s ? s.scrollWidth - s.clientWidth : 0;
          })()
        })`,
        returnByValue: true
      });
      const v = r.result?.value;
      if (v?.status === 'pass' || v?.status === 'fail') {
        report = v.report;
        pass = v.status === 'pass';
        break;
      }
    }
    const shot = path.join(outDir, shotName);
    const png = await session.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(shot, Buffer.from(png.data, 'base64'));
    fs.writeFileSync(path.join(outDir, `ws-g-report-${width}.txt`), report);
    session.close();
    return { pass, report, shot };
  });
}

const harnessServer = await startHarnessServer(8765);
try {
  const r390 = await runAt(390, 844, 'ws-g-audio-studio-390.png');
  const r1280 = await runAt(1280, 800, 'ws-g-audio-studio-1280.png');
  console.log('--- 390px ---\n' + r390.report);
  console.log('--- 1280px ---\n' + r1280.report);
  assert.ok(r390.pass, '390px failed:\n' + r390.report);
  assert.ok(r1280.pass, '1280px failed:\n' + r1280.report);
  assert.ok(fs.existsSync(r390.shot));
  assert.ok(fs.existsSync(r1280.shot));
  console.log('ws-g-browser-check: pass at 390 and 1280');
} finally {
  await new Promise(resolve => harnessServer.close(resolve));
}
