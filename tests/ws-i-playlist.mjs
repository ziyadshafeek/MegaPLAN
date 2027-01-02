/**
 * WS-I acceptance: playlist mock returns ≥1 video; pasted URL list exports CSV.
 */
import assert from 'node:assert/strict';
import handler, {
  extractPlaylistId,
  parsePastedUrlList,
  buildPlaylistExport,
  videosFromBrowsePayload
} from '../lib/api/youtube-playlist.js';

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
    Promise.resolve(handler({ method, body, query, url: '/api/youtube-playlist' }, res)).catch(reject);
  });
}

assert.equal(extractPlaylistId('https://www.youtube.com/playlist?list=PLrAXtmRdnEQy6nuLMOVuF4KHnY3Z6Y'), 'PLrAXtmRdnEQy6nuLMOVuF4KHnY3Z6Y');
assert.equal(extractPlaylistId('PLdemo1234567890'), 'PLdemo1234567890');
assert.equal(extractPlaylistId('nope'), null);

const pasted = parsePastedUrlList(`
https://www.youtube.com/watch?v=aaaaaaaaaaa Intro talk
https://youtu.be/bbbbbbbbbbb
ccccccccccc
# comment
videoId,title
`);
assert.ok(pasted.length >= 3);
assert.equal(pasted[0].videoId, 'aaaaaaaaaaa');
const exportBlock = buildPlaylistExport(pasted);
assert.ok(exportBlock.csv.includes('videoId,title,url,duration'));
assert.ok(exportBlock.urls.includes('aaaaaaaaaaa'));

// Current YouTube surfaces use lockupViewModel nested off the old fixed path.
const lockupVideos = videosFromBrowsePayload({
  contents: { sectionListRenderer: { contents: [{ itemSectionRenderer: { contents: [
    { lockupViewModel: { contentId: 'dQw4w9WgXcQ', contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
      metadata: { lockupMetadataViewModel: { title: { content: 'Lockup title' } } } } },
    { playlistVideoRenderer: { videoId: 'oHg5SJYRHA0', title: { simpleText: 'Classic title' } } },
    { lockupViewModel: { contentId: 'dQw4w9WgXcQ', contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
      metadata: { lockupMetadataViewModel: { title: { content: 'Duplicate' } } } } }
  ] } }] } }
}, 'PLmockplaylist01');
assert.deepEqual(lockupVideos.map(v => v.videoId), ['dQw4w9WgXcQ', 'oHg5SJYRHA0']);
assert.equal(lockupVideos[0].title, 'Lockup title');


const oldFetch = globalThis.fetch;
try {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/playlists/')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          name: 'Mock Playlist',
          uploader: 'Mock Channel',
          relatedStreams: [
            {
              url: '/watch?v=dQw4w9WgXcQ',
              title: 'Sample video one',
              thumbnail: 'https://img.youtube.com/vi/dQw4w9WgXcQ/mqdefault.jpg',
              duration: 212,
              uploaderName: 'Mock Channel'
            },
            {
              url: '/watch?v=oHg5SJYRHA0',
              title: 'Sample video two',
              thumbnail: 'https://img.youtube.com/vi/oHg5SJYRHA0/mqdefault.jpg',
              duration: 100,
              uploaderName: 'Mock Channel'
            }
          ]
        })
      };
    }
    return { ok: false, status: 503, json: async () => ({}), text: async () => '' };
  };

  const out = await call('POST', { url: 'https://www.youtube.com/playlist?list=PLmockplaylist01' });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal(out.body.ok, true);
  assert.ok(out.body.videos.length >= 1, 'playlist mock must return ≥1 video');
  assert.equal(out.body.videos[0].videoId, 'dQw4w9WgXcQ');
  assert.ok(out.body.export.csv.includes('Sample video one'));

  const pasteOut = await call('POST', {
    pastedList: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ\nhttps://youtu.be/oHg5SJYRHA0'
  });
  assert.equal(pasteOut.status, 200);
  assert.equal(pasteOut.body.source, 'paste');
  assert.ok(pasteOut.body.videos.length >= 2);
  assert.ok(pasteOut.body.export.csv.includes('dQw4w9WgXcQ'));
} finally {
  globalThis.fetch = oldFetch;
}

console.log('ws-i playlist ok: mock returns ≥1 video; paste list exports CSV');
