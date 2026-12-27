/**
 * WS-F subtitle acceptance: timing shift, format round-trips, register mounts.
 */
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  parseTimestamp, formatTimestamp, parseCues, formatCues, shiftSubtitles,
  repairSubtitles, subtitleText, youtubeId, slideOutlineFromPdfBytes, register
} from '../public/js/subtitle-tools.js';

const SAMPLE = `1
00:00:01,000 --> 00:00:02,000
Hello world

2
00:00:03,500 --> 00:00:05,000
Second line
`;

assert.equal(parseTimestamp('00:00:01,000'), 1000);
assert.equal(parseTimestamp('00:00:02.000'), 2000);
assert.equal(formatTimestamp(1000, true), '00:00:01,000');
assert.equal(formatTimestamp(2000, true), '00:00:02,000');

const shifted = shiftSubtitles(SAMPLE, { shiftMs: 1000 });
assert.equal(shifted.cues[0].from, 2000);
assert.equal(shifted.cues[0].to, 3000);
assert.match(shifted.text, /00:00:02,000 --> 00:00:03,000/);
assert.match(shifted.text, /Hello world/);
assert.equal(shifted.cues[1].from, 4500);

const repaired = repairSubtitles(SAMPLE, {
  shiftMs: 1000, minDurationMs: 0, minGapMs: 0, targetCps: 0, trimIdle: false,
  fixOverlaps: false, maxLineLength: 0, maxLines: 0
});
assert.match(repaired.text, /00:00:02,000 --> 00:00:03,000/);

assert.equal(subtitleText(SAMPLE), 'Hello world\nSecond line');

const vtt = repairSubtitles(SAMPLE, {
  vtt: true, minDurationMs: 0, minGapMs: 0, targetCps: 0, trimIdle: false,
  fixOverlaps: false, maxLineLength: 0, maxLines: 0
});
assert.match(vtt.text, /^WEBVTT/);
assert.match(vtt.text, /00:00:01\.000 --> 00:00:02\.000/);

const back = repairSubtitles(vtt.text, {
  vtt: false, minDurationMs: 0, minGapMs: 0, targetCps: 0, trimIdle: false,
  fixOverlaps: false, maxLineLength: 0, maxLines: 0
});
assert.match(back.text, /00:00:01,000 --> 00:00:02,000/);

assert.equal(youtubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
assert.equal(youtubeId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
assert.equal(youtubeId('not-a-url'), null);

const outline = await slideOutlineFromPdfBytes(new Uint8Array([1, 2, 3]), {
  getDocument: () => ({
    promise: Promise.resolve({
      numPages: 2,
      getPage: async (n) => ({
        getTextContent: async () => ({
          items: n === 1
            ? [{ str: 'Agenda' }, { str: ' ' }, { str: 'Q1 goals' }]
            : [{ str: 'Budget' }, { str: ' ' }, { str: 'summary' }]
        })
      })
    })
  })
});
assert.match(outline, /## Slide 1/);
assert.match(outline, /Agenda Q1 goals/);
assert.match(outline, /## Slide 2/);

/* Mount via register() — no engines.js wiring required. */
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://megaplan.test/' });
const { window } = dom;
for (const n of ['window', 'document', 'navigator', 'localStorage', 'sessionStorage', 'HTMLElement', 'Node', 'Element', 'Event', 'Blob', 'File', 'FileReader', 'DOMParser', 'Image']) {
  if (window[n] !== undefined) Object.defineProperty(globalThis, n, { configurable: true, value: window[n] });
}
globalThis.fetch = async () => { throw new Error('network blocked in ws-f subtitle tests'); };

const handlers = {};
register(handlers);
assert.ok(handlers['Subtitle Timing Helper'], 'timing helper registered');
assert.ok(handlers['YouTube Caption Downloader'], 'caption downloader registered');
assert.ok(handlers['YouTube Video Downloader'], 'old downloader title remapped');
assert.ok(handlers['Slide Outline from PDF'], 'slide outline registered');
assert.ok(handlers['SlideShare Downloader'], 'slideshare remapped');

const root = window.document.getElementById('root');
handlers['Subtitle Timing Helper'](root, { title: 'Subtitle Timing Helper', category: 'Video', description: 'Shift captions' });
root.querySelector('#tool-in').value = SAMPLE;
root.querySelector('#shift').value = '1';
root.querySelector('#scale').value = '1';
await root.querySelector('#run').onclick();
const out = root.querySelector('#tool-out').textContent;
assert.match(out, /00:00:02,000 --> 00:00:03,000/, 'UI shift +1s: ' + out);

root.replaceChildren();
handlers['YouTube Caption Downloader'](root, { title: 'YouTube Caption Downloader', category: 'Video', description: 'Captions only' });
root.querySelector('#ytUrl').value = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
root.querySelector('#tool-in').value = SAMPLE;
await root.querySelector('#run').onclick();
const captionOut = root.querySelector('#tool-out').textContent;
assert.match(captionOut, /img\.youtube\.com\/vi\/dQw4w9WgXcQ\/maxresdefault\.jpg/);
assert.match(captionOut, /00:00:01,000/);
assert.doesNotMatch(captionOut, /googlevideo|videoplayback|manifest|m3u8/i);

console.log('ws-f subtitles ok');
