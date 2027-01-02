/**
 * WS-INT: exercise real Video Trimmer / Extract Audio / Video to GIF paths
 * in headless Chrome (not only fake recorder unit stubs).
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const tmp = path.join(root, 'tests', '.ws-int-video-tmp');
const chromeBin = process.env.CHROME_PATH || 'google-chrome';

// Browser acceptance needs a real Chrome; skip loudly where none is installed
// (npm test must not fail on machines without a browser). Set CHROME_PATH to run.
if (spawnSync(chromeBin, ['--version'], { stdio: 'ignore' }).error) {
  console.log('SKIP tests/ws-int-video-real.mjs: Chrome not found (set CHROME_PATH to run this browser test)');
  process.exit(0);
}

const outDir = '/opt/cursor/artifacts';
fs.mkdirSync(outDir, { recursive: true });

await rm(tmp, { recursive: true, force: true });
await mkdir(tmp, { recursive: true });

const fixture = path.join(tmp, 'clip-2s.webm');
await new Promise((resolve, reject) => {
  const ff = spawn('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=10',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-t', '2', '-c:v', 'libvpx', '-b:v', '200k', '-c:a', 'libopus',
    fixture
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  ff.stderr.on('data', d => { err += d; });
  ff.on('exit', code => code === 0 ? resolve() : reject(Error('ffmpeg: ' + err.slice(-400))));
});
const webm = await readFile(fixture);

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.webm': 'video/webm', '.json': 'application/json'
};

const harness = `<!doctype html><html><body>
<pre id="out">running</pre>
<script type="module">
import { register as registerVideo } from '/js/video-tools.js';
import { register as registerSubtitles } from '/js/subtitle-tools.js';
const h = {};
registerSubtitles(h);
registerVideo(h);
const needed = ['Video Trimmer','Extract Audio','Video to GIF'];
const missing = needed.filter(t => typeof h[t] !== 'function');
const lines = [];
if (missing.length) lines.push('FAIL missing '+missing.join(','));
else lines.push('OK handlers');

const blob = await (await fetch('/fixture.webm')).blob();
const file = new File([blob], 'clip-2s.webm', { type: 'video/webm' });

async function runHandler(title, extraHtml = '') {
  const root = document.createElement('div');
  document.body.appendChild(root);
  h[title](root, { title, slug: title, category: 'Video', description: '' });
  const input = root.querySelector('input[type=file]');
  if (!input) throw Error(title + ' missing file input');
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  const run = root.querySelector('#run') || root.querySelector('button.primary') || root.querySelector('button');
  if (!run) throw Error(title + ' missing run');
  const downloads = [];
  const orig = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (b) => { downloads.push({ type: b.type || '', size: b.size || 0, blob: b }); return orig(b); };
  run.click();
  for (let i = 0; i < 100; i++) {
    await new Promise(r => setTimeout(r, 200));
    const out = root.querySelector('#tool-out')?.textContent || '';
    if (/Done|GIF:|trimmed|Extracted|saved|WAV|webm|mp4/i.test(out) && downloads.length) {
      // Prefer the largest blob that is not the original fixture echo (source createObjectURL).
      const ranked = downloads.slice().sort((a, b) => b.size - a.size);
      const pick = ranked.find(d => /image\\/gif|audio\\/|video\\//.test(d.type)) || ranked[0];
      return { out, downloads: downloads.length, size: pick?.size || 0, type: pick?.type || '' };
    }
  }
  const pick = downloads.slice().sort((a, b) => b.size - a.size)[0];
  return { out: root.querySelector('#tool-out')?.textContent || 'timeout', downloads: downloads.length, size: pick?.size || 0, type: pick?.type || '' };
}

try {
  const trim = await runHandler('Video Trimmer');
  lines.push(/video\\//.test(trim.type) && trim.size > 1000 ? 'OK trim type='+trim.type+' size='+trim.size : 'FAIL trim '+trim.type+' '+trim.out.slice(0,120));
  const audio = await runHandler('Extract Audio');
  lines.push(/audio\\/|wav/i.test(audio.type) && audio.size > 1000 ? 'OK extract-audio type='+audio.type+' size='+audio.size : 'FAIL extract-audio '+audio.type+' '+audio.out.slice(0,120));
  const gif = await runHandler('Video to GIF');
  lines.push(/image\\/gif/i.test(gif.type) && gif.size > 100 ? 'OK gif type='+gif.type+' size='+gif.size : 'FAIL gif type='+gif.type+' out='+gif.out.slice(0,160));
} catch (e) {
  lines.push('FAIL '+e.message);
}
document.getElementById('out').textContent = lines.join('\\n');
document.body.dataset.done = lines.some(l => l.startsWith('FAIL')) ? 'fail' : 'pass';
</script></body></html>`;

await writeFile(path.join(tmp, 'harness.html'), harness);

const server = http.createServer((req, res) => {
  const u = (req.url || '/').split('?')[0];
  if (u === '/fixture.webm') {
    res.writeHead(200, { 'Content-Type': 'video/webm' });
    return void res.end(webm);
  }
  if (u === '/' || u === '/harness.html') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return void res.end(harness);
  }
  const fp = path.join(root, 'public', u.replace(/^\//, ''));
  fs.readFile(fp, (err, buf) => {
    if (err) { res.writeHead(404); return void res.end('missing'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
    res.end(buf);
  });
});

await new Promise(r => server.listen(8791, '127.0.0.1', r));

const userData = path.join(tmp, 'chrome');
const chrome = spawn(chromeBin, [
  '--headless=new', '--no-sandbox', '--disable-gpu',
  `--user-data-dir=${userData}`,
  '--remote-debugging-port=8792',
  'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe'] });

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
async function getJson(url) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return res.json();
    } catch { /* retry */ }
    await sleep(100);
  }
  throw Error('CDP not ready');
}

try {
  const version = await getJson('http://127.0.0.1:8792/json/version');
  const list = await getJson('http://127.0.0.1:8792/json/list');
  let tab = list[0];
  if (!tab?.webSocketDebuggerUrl) {
    tab = await fetch('http://127.0.0.1:8792/json/new?about:blank', { method: 'PUT' }).then(r => r.json());
  }
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(Error(msg.error.message || 'cdp'));
      else resolve(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id;
    pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: 'http://127.0.0.1:8791/harness.html' });
  let report = '', status = '';
  for (let i = 0; i < 120; i++) {
    await sleep(250);
    const r = await send('Runtime.evaluate', {
      expression: `({ status: document.body.dataset.done || '', report: document.getElementById('out')?.textContent || '' })`,
      returnByValue: true
    });
    const v = r.result?.value;
    if (v?.status === 'pass' || v?.status === 'fail') {
      report = v.report;
      status = v.status;
      break;
    }
  }
  const png = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(outDir, 'ws-int-video-real.png'), Buffer.from(png.data, 'base64'));
  await writeFile(path.join(outDir, 'ws-int-video-real.txt'), report);
  ws.close();
  console.log(report);
  assert.equal(status, 'pass', report);
  console.log('ws-int-video-real ok');
} finally {
  try { chrome.kill('SIGKILL'); } catch { /* */ }
  await new Promise(r => server.close(r));
}
