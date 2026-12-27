/**
 * WS-I acceptance: pasted captions export SRT; register() exposes replacement titles.
 * Also asserts tools never request media download endpoints.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  register,
  parsePastedCaptions,
  toSrtLocal,
  toVttLocal,
  parsePastedUrlList,
  extractVideoId
} from '../public/js/youtube-tools.js';

const here = dirname(fileURLToPath(import.meta.url));
const uiSrc = readFileSync(join(here, '../public/js/youtube-tools.js'), 'utf8');
const transcriptSrc = readFileSync(join(here, '../lib/api/youtube-transcript.js'), 'utf8');
const playlistSrc = readFileSync(join(here, '../lib/api/youtube-playlist.js'), 'utf8');

for (const src of [uiSrc, transcriptSrc, playlistSrc]) {
  assert.doesNotMatch(src, /yt-dlp|youtube-dl|\/videoplayback\?|googlevideo\.com/i);
  assert.doesNotMatch(src, /download the video file|rip audio|bypass.*(drm|paywall)/i);
}

const handlers = {};
register(handlers);
const titles = Object.keys(handlers).sort();
assert.deepEqual(titles, [
  'YouTube Caption Downloader',
  'YouTube Chapter Generator',
  'YouTube Chapters from Captions',
  'YouTube Playlist Lister',
  'YouTube Transcript'
].sort());

for (const title of titles) {
  assert.equal(typeof handlers[title], 'function');
}

const pastedSrt = `1
00:00:01,000 --> 00:00:02,500
Hello MegaPLAN

2
00:00:03,000 --> 00:00:04,000
Paste fallback works
`;
const segments = parsePastedCaptions(pastedSrt);
assert.equal(segments.length, 2);
assert.equal(segments[0].text, 'Hello MegaPLAN');
const srt = toSrtLocal(segments);
assert.ok(srt.includes('00:00:01,000 --> 00:00:02,500'));
assert.ok(srt.includes('Hello MegaPLAN'));
assert.ok(toVttLocal(segments).startsWith('WEBVTT'));

const timedLines = parsePastedCaptions('0:12 Opening remarks\n1:05 Main point');
assert.equal(timedLines.length, 2);
assert.equal(timedLines[0].start, 12);

assert.equal(extractVideoId('https://www.youtube.com/watch?v=abcdefghijk'), 'abcdefghijk');
const urls = parsePastedUrlList('https://youtu.be/abcdefghijk\nhttps://www.youtube.com/watch?v=lmnopqrstuv');
assert.equal(urls.length, 2);

assert.match(uiSrc, /Paste captions/);
assert.match(uiSrc, /Paste URL list/);
assert.match(uiSrc, /megaplan-captions-/);
assert.match(uiSrc, /No video or audio download/i);

console.log('ws-i paste+register ok: SRT from pasted captions; replacement titles registered');
