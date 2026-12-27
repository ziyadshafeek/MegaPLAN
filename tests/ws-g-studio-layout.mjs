/**
 * WS-G: Audio Studio markup uses DESIGN.md classes and stays readable at narrow widths.
 * Structural check (source + simulated mount), not visual screenshot CI.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const studioSrc = fs.readFileSync(new URL('../public/js/audio-studio.js', import.meta.url), 'utf8');
assert.match(studioSrc, /class="tool-pane as-studio"/);
assert.match(studioSrc, /var\(--paper\)/);
assert.match(studioSrc, /var\(--tap\)/);
assert.match(studioSrc, /@media \(max-width: 390px\)/);
assert.match(studioSrc, /@media \(max-width: 840px\)/);
assert.doesNotMatch(studioSrc, /background:#1c1916/);
assert.doesNotMatch(studioSrc, /NVIDIA|DeepSeek|Hugging Face|FreeToolForge/i);

const toolsSrc = fs.readFileSync(new URL('../public/js/audio-tools.js', import.meta.url), 'utf8');
assert.match(toolsSrc, /export function register\(handlers\)/);
assert.match(toolsSrc, /OfflineAudioContext/);
assert.match(toolsSrc, /high-pass/i);
assert.doesNotMatch(toolsSrc, /NVIDIA|DeepSeek|Hugging Face|FreeToolForge/i);

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'https://mega-plan.test/',
  pretendToBeVisual: true
});
const { window } = dom;
for (const name of ['window', 'document', 'navigator', 'localStorage', 'sessionStorage', 'HTMLElement', 'Node']) {
  Object.defineProperty(globalThis, name, { configurable: true, value: window[name] });
}
window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => {} });
window.AudioContext = class {
  get sampleRate() { return 44100; }
  createBuffer(ch, len, rate) {
    const channels = Array.from({ length: ch }, () => new Float32Array(len));
    return {
      numberOfChannels: ch,
      length: len,
      sampleRate: rate,
      duration: len / rate,
      getChannelData: i => channels[i],
      copyToChannel: (src, i) => { channels[i].set(src); }
    };
  }
  createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
  createStereoPanner() { return { pan: { value: 0 }, connect() {} }; }
  createBufferSource() { return { buffer: null, connect() {}, start() {}, stop() {} }; }
  decodeAudioData(ab) {
    return Promise.resolve(this.createBuffer(1, 1024, 44100));
  }
  close() { return Promise.resolve(); }
  resume() { return Promise.resolve(); }
  get state() { return 'running'; }
  get currentTime() { return 0; }
};
window.webkitAudioContext = window.AudioContext;
window.OfflineAudioContext = class {
  constructor(ch, len, rate) { this.ch = ch; this.len = len; this.rate = rate; }
  createBufferSource() { return { buffer: null, connect() {}, start() {} }; }
  get destination() { return {}; }
  startRendering() {
    const channels = Array.from({ length: this.ch }, () => new Float32Array(this.len));
    return Promise.resolve({
      numberOfChannels: this.ch,
      length: this.len,
      sampleRate: this.rate,
      duration: this.len / this.rate,
      getChannelData: i => channels[i],
      copyToChannel: (src, i) => { channels[i].set(src.subarray(0, this.len)); }
    });
  }
};
globalThis.indexedDB = {
  open() {
    const req = {
      result: {
        objectStoreNames: { contains: () => true },
        createObjectStore() {},
        transaction() {
          return {
            objectStore() {
              return {
                put() {},
                get() { return { result: null, onsuccess: null, onerror: null }; }
              };
            },
            oncomplete: null,
            onerror: null
          };
        },
        close() {}
      },
      onupgradeneeded: null,
      onsuccess: null,
      onerror: null
    };
    queueMicrotask(() => { req.onsuccess?.(); });
    return req;
  }
};
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
const originalInterval = globalThis.setInterval;
globalThis.setInterval = () => 0;

const { mountAudioStudio } = await import('../public/js/audio-studio.js');
const { register, AUDIO_TOOL_TITLES } = await import('../public/js/audio-tools.js');

const root = window.document.getElementById('root');
mountAudioStudio(root, { title: 'Audio Studio', category: 'Audio', slug: 'audio-studio', description: 'test' });
assert.ok(root.querySelector('.as-studio'), 'studio root class');
assert.ok(root.querySelector('.tool-kicker'), 'tool-kicker present');
assert.ok(root.querySelector('.btn.primary'), 'primary button');
assert.ok(root.querySelector('[id$="-play"]'), 'play control');
assert.ok(root.querySelector('[id$="-mix-wav"]'), 'export wav');
assert.ok(root.querySelector('[id$="-mix-mp3"]'), 'export mp3');
const css = root.querySelector('style')?.textContent || '';
assert.match(css, /390px/);
assert.match(css, /var\(--tap\)/);

// Mount every WS-G tool title into a simulated DOM
const handlers = {};
register(handlers);
for (const title of AUDIO_TOOL_TITLES) {
  root.replaceChildren();
  handlers[title](root, { title, category: 'Audio', slug: 'x', description: 'Audio helper on this device.' });
  assert.ok(root.querySelector('.tool-pane'), `${title} mounts tool-pane`);
  assert.ok(root.querySelector('#run') || root.querySelector('.btn.primary'), `${title} has a primary action`);
  assert.doesNotMatch(root.textContent, /NVIDIA|DeepSeek|Hugging Face|FreeToolForge/);
}

globalThis.setInterval = originalInterval;
dom.window.close();
console.log('ws-g-studio-layout: Audio Studio + 31 audio tools mount with DESIGN classes');
