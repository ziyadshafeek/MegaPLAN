/**
 * WS-H / §3.1 image replacements: OG maker, CVD matrices, Image URL Saver.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://mega-plan.local/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Image = dom.window.Image;
globalThis.Blob = class extends dom.window.Blob {};
globalThis.URL = dom.window.URL;
try { Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true }); } catch { /* keep host navigator */ }
globalThis.AbortController = globalThis.AbortController || class {
  constructor() { this.signal = { aborted: false }; }
  abort() { this.signal.aborted = true; }
};

const mod = await import(pathToFileURL(new URL('../public/js/image-tools-extra.js', import.meta.url).pathname).href);

// ——— CVD matrices ———
assert.ok(mod.CVD_MATRICES.protanopia && mod.CVD_MATRICES.deuteranopia && mod.CVD_MATRICES.tritanopia);
const sample = {
  width: 2,
  height: 1,
  data: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255])
};
// Fake ImageData
class FakeImageData {
  constructor(data, w, h) { this.data = data; this.width = w; this.height = h; }
}
globalThis.ImageData = FakeImageData;
const img = new FakeImageData(new Uint8ClampedArray(sample.data), 2, 1);
const before = [...img.data];
mod.applyCvdToImageData(img, 'protanopia');
assert.ok(img.data[0] !== before[0] || img.data[1] !== before[1] || img.data[2] !== before[2],
  'protanopia should change red pixel');
const mono = new FakeImageData(new Uint8ClampedArray([200, 10, 10, 255]), 1, 1);
mod.applyCvdToImageData(mono, 'achromatopsia');
assert.equal(mono.data[0], mono.data[1]);
assert.equal(mono.data[1], mono.data[2]);

// ——— OG presets ———
assert.equal(mod.OG_PRESETS['og-1200x630'].w, 1200);
assert.equal(mod.OG_PRESETS['og-1200x630'].h, 630);
assert.equal(mod.OG_PRESETS['square-1080'].w, 1080);
const ogMeta = mod.drawOgImage({ title: 'Hello', subtitle: 'World', width: 1200, height: 630, canvas: null });
assert.equal(ogMeta.width, 1200);
assert.equal(ogMeta.height, 630);
console.log('ws-h-image-tools: OG geometry check (canvas draw verified in browser)');

// ——— Image URL Saver ———
await assert.rejects(() => mod.fetchPublicImage('http://127.0.0.1/x.png'), /localhost|loopback|blocked/i);
await assert.rejects(() => mod.fetchPublicImage('http://192.168.1.5/a.png'), /private/i);
await assert.rejects(() => mod.fetchPublicImage('ftp://example.com/a.png'), /http/i);
await assert.rejects(() => mod.fetchPublicImage('not a url'), /valid URL/i);

const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const ok = await mod.fetchPublicImage('https://cdn.example.com/pic.png', {
  fetchImpl: async () => ({
    ok: true,
    status: 200,
    headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'image/png' : null) },
    arrayBuffer: async () => fakePng.buffer
  })
});
assert.equal(ok.filename, 'megaplan-image.png');
assert.equal(ok.byteLength, fakePng.byteLength);

await assert.rejects(() => mod.fetchPublicImage('https://cdn.example.com/x.png', {
  fetchImpl: async () => { throw new TypeError('Failed to fetch'); }
}), /CORS|cross-origin/i);

// ——— register titles ———
const handlers = {};
mod.register(handlers);
for (const title of [
  'Open Graph Image Maker',
  'Placeholder Image Generator',
  'Color-vision simulation',
  'Color Blindness Simulator',
  'Image URL Saver',
  'Public Image Downloader'
]) {
  assert.equal(typeof handlers[title], 'function', `missing ${title}`);
}

const rootEl = document.createElement('div');
document.body.appendChild(rootEl);
handlers['Open Graph Image Maker'](rootEl, {
  title: 'Open Graph Image Maker',
  category: 'Design & Web',
  description: 'test'
});
assert.ok(rootEl.querySelector('#title'));
assert.ok(rootEl.querySelector('#preset'));
assert.match(rootEl.textContent, /1200/);

handlers['Color-vision simulation'](rootEl, {
  title: 'Color-vision simulation',
  category: 'Miscellaneous',
  description: 'test'
});
assert.ok(rootEl.querySelector('#cvd'));
assert.match(rootEl.textContent, /Protanopia|Deuteranopia/);

handlers['Image URL Saver'](rootEl, {
  title: 'Image URL Saver',
  category: 'Media / Downloads',
  description: 'test'
});
assert.ok(rootEl.querySelector('#url'));
assert.match(rootEl.textContent, /CORS/);

const src = fs.readFileSync(new URL('../public/js/image-tools-extra.js', import.meta.url), 'utf8');
assert.ok(src.includes('export function register'));
assert.ok(!/NVIDIA|DeepSeek|FreeToolForge|Hugging Face|TrOCR/i.test(src));

console.log(`ws-h-image-tools ok: CVD + OG presets + URL saver + ${Object.keys(handlers).length} handlers`);
