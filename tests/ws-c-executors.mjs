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

console.log('ws-c-executors ok');
