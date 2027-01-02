/**
 * WS-INT: Wiki Agent mobile layout + auto Local outline on hosted failure.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const publicDir = path.join(root, 'public');
const chromeBin = process.env.CHROME_PATH || 'google-chrome';

// Browser acceptance needs a real Chrome; skip loudly where none is installed
// (npm test must not fail on machines without a browser). Set CHROME_PATH to run.
if (spawnSync(chromeBin, ['--version'], { stdio: 'ignore' }).error) {
  console.log('SKIP tests/ws-int-agent-mobile.mjs: Chrome not found (set CHROME_PATH to run this browser test)');
  process.exit(0);
}

const outDir = '/opt/cursor/artifacts';
fs.mkdirSync(outDir, { recursive: true });

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json'
};

const server = http.createServer((req, res) => {
  const u = decodeURIComponent((req.url || '/').split('?')[0]);
  if (u.startsWith('/api/agent-health')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return void res.end(JSON.stringify({ ok: true, aiConfigured: true, providerConfigured: true }));
  }
  if (u.startsWith('/api/agent-plan')) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    return void res.end(JSON.stringify({
      error: 'Hosted writing is temporarily unavailable.',
      unavailable: true
    }));
  }
  if (u.startsWith('/data/')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return void res.end('[]');
  }
  let fp = path.join(publicDir, u === '/' || u === '/agent' || u === '/agent/' ? 'agent/index.html' : u.replace(/^\//, ''));
  if (u.startsWith('/agent/') && u !== '/agent/' && !path.extname(u)) {
    fp = path.join(publicDir, 'agent/index.html');
  }
  fs.readFile(fp, (err, buf) => {
    if (err) { res.writeHead(404); return void res.end('missing ' + u); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
    res.end(buf);
  });
});
await new Promise(r => server.listen(8793, '127.0.0.1', r));

const userData = `/tmp/ws-int-agent-mobile-${Date.now()}`;
fs.mkdirSync(userData, { recursive: true });
const chrome = spawn(chromeBin, [
  '--headless=new', '--no-sandbox', '--disable-gpu',
  `--user-data-dir=${userData}`,
  '--remote-debugging-port=8794',
  '--window-size=390,844',
  'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe'] });

async function getJson(url) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return res.json();
    } catch { /* */ }
    await sleep(100);
  }
  throw Error('CDP not ready');
}

try {
  await getJson('http://127.0.0.1:8794/json/version');
  let tab = (await getJson('http://127.0.0.1:8794/json/list'))[0];
  if (!tab?.webSocketDebuggerUrl) {
    tab = await fetch('http://127.0.0.1:8794/json/new?about:blank', { method: 'PUT' }).then(r => r.json());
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
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true
  });
  await send('Page.navigate', { url: 'http://127.0.0.1:8793/agent/' });
  await sleep(800);

  const layout = await send('Runtime.evaluate', {
    expression: `(() => {
      const prompt = document.querySelector('#prompt');
      const header = document.querySelector('.codex-chat header');
      const ledeMobile = document.querySelector('.lede-mobile');
      const ledeDesktop = document.querySelector('.lede-desktop');
      const styleMobile = ledeMobile ? getComputedStyle(ledeMobile).display : 'none';
      const styleDesktop = ledeDesktop ? getComputedStyle(ledeDesktop).display : 'none';
      const pr = prompt?.getBoundingClientRect();
      const hr = header?.getBoundingClientRect();
      return {
        promptW: pr?.width || 0,
        promptH: pr?.height || 0,
        promptLeft: pr?.left || 0,
        headerPad: hr ? getComputedStyle(header).paddingLeft : '',
        mobileLede: ledeMobile?.textContent || '',
        desktopLede: ledeDesktop?.textContent || '',
        mobileDisplay: styleMobile,
        desktopDisplay: styleDesktop,
        banned: /NVIDIA|DeepSeek|FreeToolForge|Hugging Face|TrOCR/i.test(document.body.innerText)
      };
    })()`,
    returnByValue: true
  });
  const L = layout.result.value;
  assert.ok(L.promptW >= 300, 'prompt should be nearly full width at 390px, got ' + L.promptW);
  assert.ok(L.promptH >= 120, 'prompt should be tall enough, got ' + L.promptH);
  assert.ok(L.promptLeft >= 12, 'prompt should not sit flush left, left=' + L.promptLeft);
  assert.equal(L.mobileDisplay, 'block');
  assert.equal(L.desktopDisplay, 'none');
  assert.match(L.mobileLede, /below/i);
  assert.doesNotMatch(L.mobileLede, /on the right/i);
  assert.equal(L.banned, false);

  await send('Runtime.evaluate', {
    expression: `(() => {
      document.querySelector('#prompt').value = 'Tip calculator for restaurants with price and percent';
      document.querySelector('#composer').requestSubmit();
      return true;
    })()`,
    returnByValue: true
  });

  let preview = '';
  for (let i = 0; i < 40; i++) {
    await sleep(150);
    const r = await send('Runtime.evaluate', {
      expression: `({
        banner: document.querySelector('#status-banner')?.textContent || '',
        url: document.querySelector('#cb-url')?.textContent || '',
        body: document.body.innerText.slice(0, 1200)
      })`,
      returnByValue: true
    });
    const v = r.result.value;
    if (/Local outline ready|Opening a Local outline/i.test(v.body) || /local-draft/i.test(v.url)) {
      preview = JSON.stringify(v);
      assert.match(v.banner || v.body, /unavailable|Local outline|Self Agent/i);
      assert.match(v.body, /Local outline ready|Opening a Local outline/i);
      break;
    }
  }
  assert.ok(preview, 'auto Local outline did not run after hosted 502');

  const png = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(outDir, 'ws-int-wiki-agent-390.png'), Buffer.from(png.data, 'base64'));
  ws.close();
  console.log('ws-int-agent-mobile ok', {
    promptW: L.promptW, promptH: L.promptH, promptLeft: L.promptLeft, mobileLede: L.mobileLede.slice(0, 80)
  });
} finally {
  try { chrome.kill('SIGKILL'); } catch { /* */ }
  await new Promise(r => server.close(r));
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* */ }
}
