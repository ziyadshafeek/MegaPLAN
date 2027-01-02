/**
 * WS-I acceptance: mocked timedtext returns segments; parsers + SRT export work offline.
 */
import assert from 'node:assert/strict';
import handler, {
  extractVideoId,
  parseJson3,
  parseXmlTranscript,
  parseSrt,
  parseVtt,
  segmentsFromCaptionPayload,
  toSrt,
  toVtt,
  extractAssignedJson
} from '../lib/api/youtube-transcript.js';

function call(method, body, query = {}) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      setHeader() {},
      end(text) {
        try { resolve({ status: this.statusCode, body: JSON.parse(text) }); }
        catch (e) { reject(e); }
      }
    };
    Promise.resolve(handler({ method, body, query, url: '/api/youtube-transcript' }, res)).catch(reject);
  });
}

const SAMPLE_JSON3 = JSON.stringify({
  events: [
    { tStartMs: 0, dDurationMs: 1500, segs: [{ utf8: 'Hello' }] },
    { tStartMs: 1600, dDurationMs: 2000, segs: [{ utf8: 'world' }, { utf8: ' from' }, { utf8: ' MegaPLAN' }] }
  ]
});

assert.equal(extractVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
assert.equal(extractVideoId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
assert.equal(extractVideoId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
assert.equal(extractVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
assert.equal(extractVideoId('not-a-real-youtube-link'), null);
assert.equal(extractVideoId('https://example.com/watch?v=short'), null);

const segs = parseJson3(SAMPLE_JSON3);
assert.equal(segs.length, 2);
assert.equal(segs[0].text, 'Hello');
assert.equal(segs[1].text, 'world from MegaPLAN');
assert.ok(toSrt(segs).includes('00:00:00,000 --> 00:00:01,500'));
assert.ok(toVtt(segs).startsWith('WEBVTT'));

const xmlSegs = parseXmlTranscript('<transcript><text start="1.5" dur="2.0">Hi &amp; bye</text></transcript>');
assert.equal(xmlSegs[0].text, 'Hi & bye');
assert.equal(xmlSegs[0].start, 1.5);

const srtSegs = parseSrt('1\n00:00:01,000 --> 00:00:02,000\nFirst line\n\n2\n00:00:02,500 --> 00:00:03,500\nSecond');
assert.equal(srtSegs.length, 2);
assert.equal(srtSegs[0].start, 1);

const vttSegs = parseVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nCue one\n\n00:00:02.000 --> 00:00:03.000\nCue two');
assert.equal(vttSegs.length, 2);

assert.equal(segmentsFromCaptionPayload(SAMPLE_JSON3).length, 2);

const oldFetch = globalThis.fetch;
try {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/timedtext') || u.includes('fmt=json3')) {
      return { ok: true, status: 200, text: async () => SAMPLE_JSON3 };
    }
    if (u.includes('youtube.com/watch')) {
      return {
        ok: true,
        status: 200,
        text: async () => `ytInitialPlayerResponse = ${JSON.stringify({
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [{
                baseUrl: `https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en`,
                languageCode: 'en',
                name: { simpleText: 'English' },
                vssId: '.en'
              }]
            }
          }
        })};`
      };
    }
    if (u.includes('youtubei/v1/player')) {
      return { ok: true, status: 200, json: async () => ({ captions: {} }), text: async () => '{}' };
    }
    if (u.includes('piped') || u.includes('invidious') || u.includes('yewtu') || u.includes('nadeko')) {
      return { ok: false, status: 503, text: async () => '', json: async () => ({}) };
    }
    return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
  };

  const out = await call('POST', { videoId: 'dQw4w9WgXcQ', lang: 'en', format: 'srt' });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal(out.body.ok, true);
  assert.ok(out.body.segments.length >= 2, 'mocked timedtext must return segments');
  assert.ok(out.body.srt.includes('Hello'));
  assert.ok(out.body.text.includes('Hello'));
  assert.equal(out.body.videoId, 'dQw4w9WgXcQ');

  const bad = await call('POST', { url: 'https://example.com' });
  assert.equal(bad.status, 400);
} finally {
  globalThis.fetch = oldFetch;
}

// Regression: pot-blocked watch timedtext answers 200 + empty body. The lookup
// must retry other formats and then innertube tracks instead of 404ing.
assert.deepEqual(
  extractAssignedJson('ytInitialPlayerResponse = {"a":"x});y","b":{"c":1}}; var z=1;', 'ytInitialPlayerResponse'),
  { a: 'x});y', b: { c: 1 } },
  'balanced extraction must not stop at }); inside a string'
);
try {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('youtube.com/watch')) {
      return { ok: true, status: 200, text: async () => `ytInitialPlayerResponse = ${JSON.stringify({
        captions: { playerCaptionsTracklistRenderer: { captionTracks: [{
          baseUrl: 'https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en&sig=watch',
          languageCode: 'en', name: { simpleText: 'English' }, vssId: '.en'
        }] } }
      })};` };
    }
    if (u.includes('youtubei/v1/player')) {
      return { ok: true, status: 200, text: async () => '{}', json: async () => ({
        captions: { playerCaptionsTracklistRenderer: { captionTracks: [{
          baseUrl: 'https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en&sig=innertube',
          languageCode: 'en', name: { simpleText: 'English' }, vssId: '.en'
        }] } }
      }) };
    }
    if (u.includes('sig=innertube')) return { ok: true, status: 200, text: async () => SAMPLE_JSON3 };
    if (u.includes('/api/timedtext')) return { ok: true, status: 200, text: async () => '' };
    return { ok: false, status: 503, text: async () => '', json: async () => ({}) };
  };
  const out = await call('POST', { videoId: 'dQw4w9WgXcQ', lang: 'en' });
  assert.equal(out.status, 200, 'empty watch track must fall through to innertube: ' + JSON.stringify(out.body));
  assert.ok(out.body.segments.length >= 2);
} finally {
  globalThis.fetch = oldFetch;
}


console.log('ws-i transcript ok: mocked timedtext returns segments; SRT/VTT parsers work');
