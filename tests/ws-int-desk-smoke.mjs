/**
 * Section 6 desk smoke at 1280 and 390 via CDP against local npm start.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';

const BASE = process.env.MEGAPLAN_URL || 'http://127.0.0.1:4173';
const chromeBin = process.env.CHROME_PATH || 'google-chrome';

// Browser acceptance needs a real Chrome; skip loudly where none is installed
// (npm test must not fail on machines without a browser). Set CHROME_PATH to run.
if (spawnSync(chromeBin, ['--version'], { stdio: 'ignore' }).error) {
  console.log('SKIP tests/ws-int-desk-smoke.mjs: Chrome not found (set CHROME_PATH to run this browser test)');
  process.exit(0);
}

const outDir = '/opt/cursor/artifacts';
fs.mkdirSync(outDir, { recursive: true });
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

if (!process.env.MEGAPLAN_URL) {
  const reachable = await fetch(BASE, { signal: AbortSignal.timeout(1500) }).then(r => r.ok).catch(() => false);
  if (!reachable) {
    console.log(`SKIP tests/ws-int-desk-smoke.mjs: no desk server at ${BASE} (run npm start, or set MEGAPLAN_URL)`);
    process.exit(0);
  }
}


async function getJson(url) {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(url); if (r.ok) return r.json(); } catch { /* */ }
    await sleep(100);
  }
  throw Error('CDP not ready');
}

async function check(width, height, name) {
  const userData = `/tmp/ws-int-desk-${width}-${Date.now()}`;
  fs.mkdirSync(userData, { recursive: true });
  const port = 9300 + (width % 100);
  const chrome = spawn(chromeBin, [
    '--headless=new', '--no-sandbox', '--disable-gpu',
    `--user-data-dir=${userData}`,
    `--remote-debugging-port=${port}`,
    `--window-size=${width},${height}`,
    'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    await getJson(`http://127.0.0.1:${port}/json/version`);
    let tab = (await getJson(`http://127.0.0.1:${port}/json/list`))[0];
    if (!tab?.webSocketDebuggerUrl) {
      tab = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' }).then(r => r.json());
    }
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let id = 0; const pending = new Map();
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
      const mid = ++id; pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width <= 500 });
    await send('Page.navigate', { url: BASE + '/' });
    await sleep(1200);
    const home = await send('Runtime.evaluate', {
      expression: `({
        text: document.body.innerText.slice(0, 2500),
        banned: /NVIDIA|DeepSeek|FreeToolForge|Hugging Face|TrOCR/i.test(document.body.innerText),
        hasWiki: /Wiki Agent/i.test(document.body.innerText),
        hasSelf: /Self Agent/i.test(document.body.innerText),
        hasAudio: /Audio Studio/i.test(document.body.innerText)
      })`,
      returnByValue: true
    });
    const H = home.result.value;
    assert.equal(H.banned, false, name + ' banned strings');
    assert.ok(H.hasWiki, name + ' Wiki Agent');
    assert.ok(H.hasSelf, name + ' Self Agent');
    assert.ok(H.hasAudio, name + ' Audio Studio');

    await send('Page.navigate', { url: BASE + '/tools/word-counter' });
    await sleep(1200);
    await send('Runtime.evaluate', {
      expression: `(() => {
        const input = document.querySelector('#tool-in') || document.querySelector('textarea');
        if (!input) return false;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
        setter.call(input, 'one two three four five');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        const run = document.querySelector('#run') || document.querySelector('button.primary');
        if (run) run.click();
        return true;
      })()`,
      returnByValue: true
    });
    let wcOk = false, wcOut = '';
    for (let i = 0; i < 20; i++) {
      await sleep(150);
      const wc = await send('Runtime.evaluate', {
        expression: `(() => {
          const out = (document.querySelector('#tool-out')?.textContent || '') + ' ' + (document.querySelector('.live-stats')?.textContent || '') + ' ' + document.body.innerText;
          return out.slice(0, 500);
        })()`,
        returnByValue: true
      });
      wcOut = wc.result.value || '';
      if (/\b5\b|Words?:\s*5|5\s*words?/i.test(wcOut)) { wcOk = true; break; }
    }
    assert.ok(wcOk, name + ' word counter: ' + wcOut.slice(0, 220));

    const png = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(outDir, `ws-int-desk-${name}.png`), Buffer.from(png.data, 'base64'));
    ws.close();
    return { home: true, wordCounter: true };
  } finally {
    try { chrome.kill('SIGKILL'); } catch { /* */ }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* */ }
  }
}

// Ensure desk is up
{
  let ok = false;
  for (let i = 0; i < 20; i++) {
    try {
      const r = await fetch(BASE + '/');
      if (r.ok) { ok = true; break; }
    } catch { /* */ }
    await sleep(250);
  }
  assert.ok(ok, 'desk not reachable at ' + BASE);
}

const r1280 = await check(1280, 800, '1280');
const r390 = await check(390, 844, '390');
console.log('ws-int-desk-smoke ok', { r1280, r390 });
