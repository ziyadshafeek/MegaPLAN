/**
 * WS-F register() contract: every video/caption title lands a real mount, and
 * downloader replacements never call fetch for YouTube media.
 */
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { register as registerVideo, VIDEO_TOOLS } from '../public/js/video-tools.js';
import { register as registerSubtitles } from '../public/js/subtitle-tools.js';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://megaplan.test/' });
const { window } = dom;
for (const n of ['window', 'document', 'navigator', 'localStorage', 'sessionStorage', 'HTMLElement', 'Node', 'Element', 'Event', 'Blob', 'File', 'FileReader', 'DOMParser', 'Image', 'HTMLCanvasElement', 'HTMLVideoElement', 'HTMLAnchorElement']) {
  if (window[n] !== undefined) Object.defineProperty(globalThis, n, { configurable: true, value: window[n] });
}
window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => {} });
window.HTMLCanvasElement.prototype.toBlob = cb => cb(new window.Blob([new Uint8Array(8)]));
window.HTMLCanvasElement.prototype.captureStream = () => ({ getTracks: () => [], addTrack() {} });
window.MediaRecorder = class { static isTypeSupported() { return false; } };
Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: window.MediaRecorder });
Object.defineProperty(globalThis, 'URL', {
  configurable: true,
  value: Object.assign(function (...a) { return new window.URL(...a); }, {
    createObjectURL: () => 'blob:test',
    revokeObjectURL: () => {}
  })
});

const fetches = [];
globalThis.fetch = async (url, opts) => {
  fetches.push({ url: String(url), opts });
  throw new Error('network blocked in ws-f register tests');
};

const handlers = {};
registerVideo(handlers);
registerSubtitles(handlers);

const expected = [
  ...Object.keys(VIDEO_TOOLS),
  'Video Duration', 'Video Metadata Viewer',
  'Frame Rate Calculator', 'Video Bitrate Calculator',
  'Subtitle Extractor', 'Subtitle Formatter', 'Subtitle Timing Helper',
  'Transcript to SRT', 'SRT to VTT', 'VTT to SRT',
  'YouTube Subtitle Helper',
  'YouTube Caption Downloader', 'YouTube Video Downloader', 'YouTube Audio Extractor',
  'Slide Outline from PDF', 'SlideShare Downloader'
];

for (const title of expected) {
  assert.equal(typeof handlers[title], 'function', `missing register() for ${title}`);
}

const root = window.document.getElementById('root');
for (const title of expected) {
  root.replaceChildren();
  handlers[title](root, { title, category: 'Video', slug: 'x', description: 'test' });
  assert.ok(root.textContent.trim().length > 0 || root.querySelector('canvas'), `${title} left an empty mount`);
  assert.ok(root.querySelector('#run') || root.querySelector('button'), `${title} has no primary action`);
}

fetches.length = 0;
root.replaceChildren();
handlers['YouTube Video Downloader'](root, { title: 'YouTube Video Downloader', category: 'Video', description: 'test' });
root.querySelector('#ytUrl').value = 'https://www.youtube.com/watch?v=abcdefghijk';
root.querySelector('#tool-in').value = '';
await root.querySelector('#run').onclick();
assert.equal(fetches.length, 0, 'YouTube Video Downloader must not fetch');
assert.match(root.querySelector('#tool-out').textContent, /thumbnail|does not download/i);

fetches.length = 0;
root.replaceChildren();
handlers['YouTube Audio Extractor'](root, { title: 'YouTube Audio Extractor', category: 'Video', description: 'test' });
root.querySelector('#tool-in').value = 'https://youtu.be/abcdefghijk';
await root.querySelector('#run').onclick();
assert.equal(fetches.length, 0, 'YouTube Audio Extractor must not fetch');
assert.match(root.querySelector('#tool-out').textContent, /does not extract YouTube audio/i);

console.log(`ws-f register ok: ${expected.length} titles`);
