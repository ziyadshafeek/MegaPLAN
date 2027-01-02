/**
 * WS-C — executor acceptance without a browser mount:
 * merge two real PDFs, word-count from real content, refuse catalogued tools.
 */
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import {
  runStep, mergePdfFiles, countWords, runPdfOpLocal, ASK_FOR_CONTENT
} from '../public/js/ai-executors.js';

async function tinyPdf(pages = 1) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([200, 200]);
  const bytes = await doc.save();
  return new File([bytes], `page-${pages}.pdf`, { type: 'application/pdf' });
}

const a = await tinyPdf(1);
const b = await tinyPdf(2);
const merged = await mergePdfFiles([a, b]);
assert.ok(merged.bytes?.byteLength > 100 || merged.bytes?.length > 100, 'merged PDF bytes missing');
assert.equal(merged.pages, 3, 'merged page count');
const check = await PDFDocument.load(merged.bytes);
assert.equal(check.getPageCount(), 3);

const op = await runPdfOpLocal({ op: 'merge', files: [a, b] });
assert.equal(op.files.length, 1);
assert.match(op.detail, /merged 2 PDFs/);

// Instruction alone must ask for content — never count the instruction words.
const ask = await runStep(
  { id: 'ask', executor: 'toolbus', tool: 'word-counter', title: 'Run Word Counter', params: {}, auto: true },
  {
    tools: [{ slug: 'word-counter', title: 'Word Counter', category: 'Text', status: 'live' }],
    files: [],
    prompt: 'count words in this',
    results: {}
  }
);
assert.equal(ask.ok, false);
assert.equal(ask.summary, ASK_FOR_CONTENT);

const wordStep = await runStep(
  { id: 's1', executor: 'toolbus', tool: 'word-counter', title: 'Run Word Counter', params: {}, auto: true },
  {
    tools: [{ slug: 'word-counter', title: 'Word Counter', category: 'Text', status: 'live' }],
    files: [],
    prompt: 'count words in "alpha beta gamma delta"',
    results: {}
  }
);
assert.equal(wordStep.ok, true);
assert.equal(wordStep.words, 4);
assert.match(String(wordStep.text), /Words:\s*4/);
assert.equal(countWords(''), 0);

const wordFromFile = await runStep(
  { id: 's1b', executor: 'toolbus', tool: 'word-counter', title: 'Run Word Counter', params: {}, auto: true },
  {
    tools: [{ slug: 'word-counter', title: 'Word Counter', category: 'Text', status: 'live' }],
    files: [new File(['one two three four five'], 'note.txt', { type: 'text/plain' })],
    prompt: 'count words in this',
    results: {}
  }
);
assert.equal(wordFromFile.ok, true);
assert.equal(wordFromFile.words, 5);

const refused = await runStep(
  {
    id: 's2',
    executor: 'toolbus',
    tool: 'youtube-video-downloader',
    title: 'YouTube Video Downloader',
    auto: true,
    params: {}
  },
  {
    tools: [{
      slug: 'youtube-video-downloader',
      title: 'YouTube Video Downloader',
      category: 'Video',
      status: 'catalogued'
    }],
    files: [],
    prompt: 'download youtube',
    results: {}
  }
);
assert.equal(refused.ok, false);
assert.ok(refused.refused || /no runner/i.test(refused.summary), 'catalogued tool must not succeed');

const fileRead = await runStep(
  {
    id: 's3',
    executor: 'file-read',
    title: 'Read notes',
    params: { fileIndex: 0 },
    auto: true
  },
  {
    files: [new File(['hello world from megaplan'], 'notes.txt', { type: 'text/plain' })],
    tools: [],
    prompt: 'count words',
    results: {}
  }
);
assert.equal(fileRead.ok, true);
assert.equal(fileRead.words, 4);

// --- Slice A regressions: AI-Mode-shaped params must reach executors ---
// toolbus via params:{slug} (what /api/ai-mode tells the AI to send)
const slugStep = await runStep(
  { id: 's4', executor: 'toolbus', title: 'Count', params: { slug: 'word-counter' }, auto: true },
  { tools: [{ slug: 'word-counter', title: 'Word Counter', category: 'Text', status: 'live' }],
    files: [], prompt: 'count words in "one two three"', results: {} }
);
assert.equal(slugStep.ok, true);
assert.equal(slugStep.words, 3);

// file-read with no fileIndex picks the attached text file
const fileDefault = await runStep(
  { id: 's5', executor: 'file-read', title: 'Read', params: {}, auto: true },
  { files: [new File(['alpha beta'], 'a.txt', { type: 'text/plain' })], tools: [], prompt: 'read it', results: {} }
);
assert.equal(fileDefault.ok, true);
assert.equal(fileDefault.words, 2);

// pdf-ops beyond merge/count: watermark + extract really produce PDFs
for (const [op, params] of [['watermark', { text: 'DRAFT' }], ['extract', { pages: '1' }], ['numbers', {}], ['compress', {}]]) {
  const r = await runStep(
    { id: 's6', executor: 'pdf-ops', title: op, params: { op, ...params }, auto: true },
    { files: [a], tools: [], prompt: op, results: {} }
  );
  assert.equal(r.ok, true, `pdf-ops ${op}: ${r.summary}`);
  assert.ok(r.artifact?.size > 100, `pdf-ops ${op} artifact`);
}

// prompts: no provider/model names in summary or pack keys
const promptStep = await runStep(
  { id: 's7', executor: 'prompts', title: 'Prompts', params: {}, auto: true },
  { files: [], tools: [], prompt: 'make prompts', results: { r1: { ok: true, text: 'Source material sentence one. Sentence two here.' } } }
);
assert.equal(promptStep.ok, true);
assert.doesNotMatch(promptStep.summary + Object.keys(promptStep.prompts).join(','), /gemini|notebooklm|nvidia|deepseek/i);

// research goes through /api/research; article {url} reads that page (mocked fetch)
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u === '/api/research') {
    return new Response(JSON.stringify({
      ok: true, query: 'x',
      results: [{ title: 'Solar energy', url: 'https://en.wikipedia.org/wiki/Solar_energy', snippet: 'Sunlight.', source: 'Wikipedia' }],
      text: 'Solar energy\n\nRadiant energy from the Sun.'
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (u === '/api/inspect') {
    return new Response(JSON.stringify({ ok: true, title: 'Page', text: 'Readable page body. '.repeat(10) }),
      { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (u === '/api/maps') {
    const body = JSON.parse(opts.body || '{}');
    if (body.action === 'geocode') {
      return new Response(JSON.stringify({ ok: true, results: [{ display_name: 'Kochi, Kerala, India', lat: '9.9679', lon: '76.2444' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (body.action === 'nearby') {
      return new Response(JSON.stringify({ ok: true, elements: [{ lat: 9.97, lon: 76.25, tags: { name: 'Solar Cafe', amenity: 'cafe' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
  }
  throw Error('unexpected fetch in test: ' + u);
};
try {
  const research = await runStep(
    { id: 's8', executor: 'research', title: 'Research', params: { topic: 'solar energy overview technology applications' }, auto: true },
    { files: [], tools: [], prompt: 'research solar', results: {} }
  );
  assert.equal(research.ok, true, research.summary);
  assert.match(research.text, /Radiant energy/);
  assert.equal(research.items[0].source, 'Wikipedia');

  const article = await runStep(
    { id: 's9', executor: 'article', title: 'Article', params: { url: 'https://example.com/story' }, auto: true },
    { files: [], tools: [], prompt: 'fetch article', results: {} }
  );
  assert.equal(article.ok, true, article.summary);
  assert.match(article.text, /Readable page body/);

  const place = await runStep(
    { id: 's10', executor: 'map-place', title: 'Place', params: { place: 'Kochi' }, auto: true },
    { files: [], tools: [], prompt: 'where is Kochi', results: {} }
  );
  assert.equal(place.ok, true, place.summary);
  assert.equal(place.place.lat, 9.9679);

  const nearby = await runStep(
    { id: 's11', executor: 'map-nearby', title: 'Nearby', params: { place: 'Kochi', query: 'cafe' }, auto: true },
    { files: [], tools: [], prompt: 'cafes near Kochi', results: {} }
  );
  assert.equal(nearby.ok, true, nearby.summary);
  assert.match(nearby.text, /Solar Cafe/);
} finally {
  globalThis.fetch = realFetch;
}

console.log('ws-c-executors ok');
