import assert from 'node:assert/strict';
import fs from 'node:fs';
import { nodeFileTrace } from '@vercel/nft';
import JSZip from 'jszip';
import router from '../api/index.js';

const root = new URL('..', import.meta.url);
const vercel = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));

assert.equal(vercel.cleanUrls, true, 'cleanUrls must stay on');
const spa = (vercel.rewrites || []).filter(rule => !String(rule.source).includes('/api'));
assert.ok(spa.length >= 5, 'SPA rewrite rules missing');
for (const rule of spa) {
  assert.equal(rule.destination, '/index', `SPA destination must be /index (not /index.html): ${rule.source}`);
  assert.notEqual(rule.destination, '/index.html', 'cleanUrls + /index.html 404s on Vercel');
}
// Missing static assets must 404, not soft-200 the SPA HTML (opaque module MIME errors).
const catchAll = spa.at(-1);
const catchAllRe = new RegExp('^' + catchAll.source + '$');
assert.ok(catchAllRe.test('/tools/ai-mode'), 'SPA tool route must rewrite to /index');
assert.ok(catchAllRe.test('/wiki/Some_Page'), 'SPA wiki route must rewrite to /index');
assert.ok(!catchAllRe.test('/js/does-not-exist.js'), 'missing JS asset must not rewrite to /index');
assert.ok(!catchAllRe.test('/data/does-not-exist.json'), 'missing JSON asset must not rewrite to /index');
assert.ok(!catchAllRe.test('/api/trains'), 'API routes must not rewrite to /index');

const fn = vercel.functions?.['api/index.js'];
assert.ok(fn, 'api/index.js function config required');
assert.match(String(fn.includeFiles || ''), /pptxgenjs/, 'includeFiles must keep pptxgenjs in /var/task');
assert.match(String(fn.includeFiles || ''), /jszip/, 'includeFiles must keep jszip with pptxgenjs');

const desk = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
assert.match(desk, /MegaPLAN/, 'SPA fallback must serve the desk HTML');

const { fileList } = await nodeFileTrace(['api/index.js'], { base: root.pathname });
const bundled = new Set(fileList);
assert.ok([...bundled].some(path => path.includes('node_modules/pptxgenjs')), 'nft trace must list pptxgenjs');
assert.ok(bundled.has('lib/api/presentation.js'));
assert.ok(bundled.has('lib/presentation-deck.js'));

function mockRes() {
  return {
    statusCode: 0,
    headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(body) { this.body = body; },
  };
}

const original = globalThis.fetch;
globalThis.fetch = async url => {
  if (String(url).includes('wikipedia.org')) {
    return new Response(JSON.stringify({
      query: { search: [{ title: 'Solar power', pageid: 123, snippet: 'Sunlight becomes electricity.' }] },
    }), { status: 200 });
  }
  return new Response(JSON.stringify({ results: [] }), { status: 200 });
};
try {
  const list = mockRes();
  await router({ method: 'GET', url: '/api', headers: {}, socket: { remoteAddress: 'ws-a-list' } }, list);
  assert.equal(list.statusCode, 200);
  const listed = JSON.parse(list.body);
  assert.ok(listed.routes.includes('presentation'));
  assert.equal(listed.message, 'MegaPLAN API');
  assert.equal(listed.fully_automatic, undefined);

  const ppt = mockRes();
  await router({
    method: 'POST',
    url: '/api/presentation',
    headers: {},
    socket: { remoteAddress: 'ws-a-ppt' },
    body: { topic: 'solar energy', notes: 'Sunlight becomes electricity. Panels convert photons.' },
  }, ppt);
  assert.equal(ppt.statusCode, 200, String(ppt.body?.toString?.() || ppt.body || ''));
  assert.match(ppt.headers['content-type'], /presentationml/);
  assert.ok(Buffer.isBuffer(ppt.body) || ppt.body instanceof Uint8Array, 'POST must return PPTX bytes');
  assert.ok(ppt.body.length > 1000);
  const zip = await JSZip.loadAsync(ppt.body);
  assert.ok(zip.file('ppt/presentation.xml'));
} finally {
  globalThis.fetch = original;
}

console.log('WS-A: SPA /index rewrites, pptxgenjs includeFiles/nft, and /api/presentation PPTX ok');
