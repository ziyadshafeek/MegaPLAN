/**
 * WS-C — planner acceptance: merge auto-runs, word count auto-runs,
 * downloaders never succeed, executors stay in sync with the planner list.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  planRequest, buildIndex, IMPLEMENTED_EXECUTORS, pdfOpFor, pdfOpHasInput, canRun
} from '../public/js/planner.js';
import { canExecute, EXECUTOR_NAMES, countWords } from '../public/js/ai-executors.js';

const tools = JSON.parse(fs.readFileSync(new URL('../data/tools.json', import.meta.url), 'utf8'));
const index = buildIndex(tools);

const merge = planRequest({
  prompt: 'merge these pdfs',
  files: [
    { name: 'a.pdf', type: 'application/pdf', size: 1200 },
    { name: 'b.pdf', type: 'application/pdf', size: 1400 }
  ],
  tools,
  index
});
assert.ok(merge.steps.some(s => s.executor === 'pdf-ops' && s.auto && s.params?.op === 'merge'),
  'merge these pdfs must auto-run pdf-ops merge');
assert.equal(merge.gaps.length, 0, 'merge is not a capability gap');

const words = planRequest({
  prompt: 'count words in this',
  files: [{ name: 'notes.txt', type: 'text/plain', size: 40 }],
  tools,
  index
});
assert.ok(words.steps.some(s => s.tool === 'word-counter' && s.auto && s.executor === 'toolbus'),
  'count words must auto-run Word Counter via toolbus');
assert.equal(countWords('one two three four'), 4);

const dl = planRequest({
  prompt: 'download this youtube video https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  tools,
  index
});
assert.ok(dl.gaps.length >= 1, 'youtube download must be a gap');
assert.ok(!dl.steps.some(s => s.auto && /download/i.test(s.title)),
  'downloaders must not auto-report success');
assert.ok(dl.steps.every(s => s.action === 'open' || !s.auto || s.executor === 'youtube-transcript'),
  'downloader request must not invent a successful media fetch step');

for (const name of IMPLEMENTED_EXECUTORS) {
  assert.ok(canExecute(name), `executor missing for planner capability: ${name}`);
  assert.ok(canRun(name));
}
for (const name of EXECUTOR_NAMES) {
  assert.ok(IMPLEMENTED_EXECUTORS.includes(name), `executor not listed in planner: ${name}`);
}

assert.equal(pdfOpFor({ slug: 'merge-pdfs' }), 'merge');
assert.ok(pdfOpHasInput('merge', [
  { name: 'a.pdf', type: 'application/pdf' },
  { name: 'b.pdf', type: 'application/pdf' }
]));
assert.ok(!pdfOpHasInput('merge', [{ name: 'a.pdf', type: 'application/pdf' }]));

console.log('ws-c-planner ok');
