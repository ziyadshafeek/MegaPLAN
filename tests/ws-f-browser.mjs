/**
 * Browser acceptance for WS-F: real 2s WebM → contact sheet in headless Chrome.
 * SRT shift +1s is also verified in-page.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { createReadStream, existsSync } from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const tmp = path.join(root, 'tests', '.ws-f-tmp');
const fixture = path.join(tmp, 'fixture-2s.webm');
const chromeBin = process.env.CHROME_PATH || 'google-chrome';

// Browser acceptance needs a real Chrome; skip loudly where none is installed
// (npm test must not fail on machines without a browser). Set CHROME_PATH to run.
if (spawnSync(chromeBin, ['--version'], { stdio: 'ignore' }).error) {
  console.log('SKIP tests/ws-f-browser.mjs: Chrome not found (set CHROME_PATH to run this browser test)');
  process.exit(0);
}


assert.equal(typeof WebSocket, 'function', 'Node WebSocket required for CDP');

await rm(tmp, { recursive: true, force: true });
await mkdir(tmp, { recursive: true });

await new Promise((resolve, reject) => {
  const ff = spawn('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=10',
    '-t', '2', '-c:v', 'libvpx', '-b:v', '200k', '-an',
    fixture
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  ff.stderr.on('data', d => { err += d; });
  ff.on('exit', code => code === 0 ? resolve() : reject(Error('ffmpeg failed: ' + err.slice(-400))));
});
const webmBytes = await readFile(fixture);

const mime = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.webm': 'video/webm', '.json': 'application/json', '.mjs': 'text/javascript'
};

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/fixture.webm') {
    res.writeHead(200, { 'Content-Type': 'video/webm', 'Content-Length': webmBytes.length });
    return void res.end(webmBytes);
  }
  if (u.pathname === '/harness.html') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return void res.end(`<!doctype html><meta charset="utf-8"><title>WS-F</title>
<pre id="log">loading</pre>
<script type="module">
import { captureVideoFrames } from '/js/video-tools.js';
import { shiftSubtitles } from '/js/subtitle-tools.js';
window.__result = null;
try {
  const sample = '1\\n00:00:01,000 --> 00:00:02,000\\nHello world\\n';
  const shifted = shiftSubtitles(sample, { shiftMs: 1000 });
  if (!/00:00:02,000 --> 00:00:03,000/.test(shifted.text)) throw new Error('shift failed');
  const buf = await (await fetch('/fixture.webm')).arrayBuffer();
  const file = new File([buf], 'fixture-2s.webm', { type: 'video/webm' });
  const sheet = await captureVideoFrames(file, { count: 6, sheet: true });
  if (sheet.kind !== 'sheet' || sheet.frames < 2 || sheet.blob.size < 100) {
    throw new Error('bad sheet ' + JSON.stringify({ kind: sheet.kind, frames: sheet.frames, size: sheet.blob?.size }));
  }
  // Frames ZIP needs JSZip from CDN; if offline, sheet alone satisfies accept.
  let zip = null;
  try { zip = await captureVideoFrames(file, { count: 4, sheet: false }); } catch (e) { zip = { error: String(e.message || e) }; }
  window.__result = {
    ok: true,
    shift: shifted.cues[0].from,
    sheetFrames: sheet.frames,
    sheetBytes: sheet.blob.size,
    sheetName: sheet.name,
    zip
  };
} catch (e) {
  window.__result = { ok: false, error: String(e && e.message || e) };
}
document.getElementById('log').textContent = JSON.stringify(window.__result);
</script>`);
  }
  const filePath = path.join(root, 'public', u.pathname.replace(/^\/+/, ''));
  if (!filePath.startsWith(path.join(root, 'public')) || !existsSync(filePath)) {
    res.writeHead(404); return void res.end('missing');
  }
  res.writeHead(200, { 'Content-Type': mime[path.extname(filePath)] || 'application/octet-stream' });
  createReadStream(filePath).pipe(res);
});

await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const pageUrl = `http://127.0.0.1:${port}/harness.html`;

const debugPort = await new Promise((resolve, reject) => {
  const s = http.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  s.on('error', reject);
});
const userData = path.join(tmp, 'chrome-profile');
await mkdir(userData, { recursive: true });

const chromeProc = spawn(chromeBin, [
  `--remote-debugging-port=${debugPort}`,
  `--user-data-dir=${userData}`,
  '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
  '--autoplay-policy=no-user-gesture-required',
  'about:blank'
], { stdio: ['ignore', 'pipe', 'pipe'] });
let chromeErr = '';
chromeProc.stderr.on('data', d => { chromeErr += d; });

async function waitDebugger(ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
      if (r.ok) return r.json();
    } catch { /* retry */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('Chrome debugger not ready: ' + chromeErr.slice(-500));
}

const version = await waitDebugger();

class Cdp {
  constructor(url) {
    this.url = url;
    this.id = 0;
    this.pending = new Map();
  }
  async open() {
    this.ws = new WebSocket(this.url);
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', ev => rej(ev.error || Error('ws error')), { once: true });
    });
    this.ws.addEventListener('message', ev => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }
  close() { try { this.ws.close(); } catch { /* */ } }
}

const cdp = new Cdp(version.webSocketDebuggerUrl);
await cdp.open();
const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
const send = (method, params) => cdp.send(method, params, sessionId);

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: pageUrl });

const result = await (async () => {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const ev = await send('Runtime.evaluate', { expression: 'window.__result', returnByValue: true });
    const val = ev.result?.value;
    if (val && typeof val === 'object') return val;
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('timed out waiting for harness');
})();

cdp.close();
chromeProc.kill('SIGTERM');
server.close();

assert.equal(result.ok, true, result.error || 'browser harness failed');
assert.equal(result.shift, 2000);
assert.ok(result.sheetFrames >= 2, 'contact sheet needs multiple frames');
assert.ok(result.sheetBytes > 100);
assert.match(result.sheetName, /megaplan-contact-sheet/);
if (result.zip && !result.zip.error) {
  assert.equal(result.zip.kind, 'zip');
  assert.equal(result.zip.frames, 4);
}

await writeFile(path.join(tmp, 'chrome-out.json'), JSON.stringify(result, null, 2));
console.log('ws-f browser ok:', result);
