/**
 * WS-C — instruction vs content, and ToolBus step chaining.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  extractPromptContent, resolveToolContent, runStep, ASK_FOR_CONTENT, countWords
} from '../public/js/ai-executors.js';
import { planRequest, buildIndex } from '../public/js/planner.js';

assert.equal(extractPromptContent('count words in this'), '');
assert.equal(extractPromptContent('count words in this hello world'), '');
assert.equal(extractPromptContent('count words in "hello world from megaplan"'), 'hello world from megaplan');
assert.equal(extractPromptContent('count words in this:\none two three'), 'one two three');
assert.equal(extractPromptContent('make this uppercase\n\nHello There Friend'), 'Hello There Friend');
assert.equal(extractPromptContent('uppercase:\nABC def'), 'ABC def');

const empty = await resolveToolContent(
  { requires: [], params: {} },
  { prompt: 'count words in this', files: [], results: {} }
);
assert.equal(empty.text, '');

const quoted = await resolveToolContent(
  { requires: [], params: {} },
  { prompt: 'count words in "alpha beta gamma"', files: [], results: {} }
);
assert.equal(quoted.text, 'alpha beta gamma');
assert.equal(quoted.source, 'prompt');

const fromFile = await resolveToolContent(
  { requires: [], params: {} },
  {
    prompt: 'count words in this',
    files: [new File(['red green blue'], 'colors.txt', { type: 'text/plain' })],
    results: {}
  }
);
assert.equal(fromFile.text, 'red green blue');
assert.equal(fromFile.source, 'file');

const fromPrior = await resolveToolContent(
  { requires: ['s1'], params: {} },
  {
    prompt: 'count words in this',
    files: [],
    results: { s1: { ok: true, text: 'ONE TWO THREE FOUR' } }
  }
);
assert.equal(fromPrior.text, 'ONE TWO THREE FOUR');
assert.equal(fromPrior.source, 'prior');

const ask = await runStep(
  { id: 'a', executor: 'toolbus', tool: 'word-counter', auto: true, params: {}, requires: [] },
  {
    tools: [{ slug: 'word-counter', title: 'Word Counter', category: 'Text', status: 'live' }],
    files: [],
    prompt: 'count words in this',
    results: {}
  }
);
assert.equal(ask.ok, false);
assert.equal(ask.needsContent, true);
assert.match(ask.summary, /No content|Attach a text file|quotes/i);
assert.equal(ask.summary, ASK_FOR_CONTENT);

const counted = await runStep(
  { id: 'b', executor: 'toolbus', tool: 'word-counter', auto: true, params: {}, requires: [] },
  {
    tools: [{ slug: 'word-counter', title: 'Word Counter', category: 'Text', status: 'live' }],
    files: [],
    prompt: 'count words in "one two three four five"',
    results: {}
  }
);
assert.equal(counted.ok, true);
assert.equal(counted.words, 5);

// Chain: uppercase → word count. Second step must use first step output.
const upper = await runStep(
  { id: 's1', executor: 'toolbus', tool: 'uppercase-converter', auto: true, params: {}, requires: [] },
  {
    tools: [
      { slug: 'uppercase-converter', title: 'Uppercase Converter', category: 'Text', status: 'live' },
      { slug: 'word-counter', title: 'Word Counter', category: 'Text', status: 'live' }
    ],
    files: [],
    prompt: 'make this uppercase then count words:\nhello world again',
    results: {}
  }
);
assert.equal(upper.ok, true);
assert.equal(upper.text, 'HELLO WORLD AGAIN');

const results = { s1: upper };
const counted2 = await runStep(
  { id: 's2', executor: 'toolbus', tool: 'word-counter', auto: true, params: {}, requires: ['s1'] },
  {
    tools: [
      { slug: 'uppercase-converter', title: 'Uppercase Converter', category: 'Text', status: 'live' },
      { slug: 'word-counter', title: 'Word Counter', category: 'Text', status: 'live' }
    ],
    files: [],
    prompt: 'make this uppercase then count words:\nhello world again',
    results
  }
);
assert.equal(counted2.ok, true);
assert.equal(counted2.words, 3);
assert.equal(counted2.contentSource, 'prior');

const tools = JSON.parse(fs.readFileSync(new URL('../data/tools.json', import.meta.url), 'utf8'));
const index = buildIndex(tools);
const chainPlan = planRequest({
  prompt: 'uppercase then count words:\nhello from megaplan desk',
  tools,
  index
});
const autos = chainPlan.steps.filter(s => s.auto && s.executor === 'toolbus');
assert.ok(autos.length >= 2, `expected uppercase then word-counter, got ${autos.map(s => s.tool).join(',')}`);
assert.equal(autos[0].tool, 'uppercase-converter');
assert.equal(autos[1].tool, 'word-counter');
assert.deepEqual(autos[1].requires, [autos[0].id]);

const chainResults = {};
for (const s of autos) {
  chainResults[s.id] = await runStep(s, {
    tools,
    files: [],
    prompt: 'uppercase then count words:\nhello from megaplan desk',
    results: chainResults
  });
}
assert.equal(chainResults[autos[0].id].text, 'HELLO FROM MEGAPLAN DESK');
assert.equal(chainResults[autos[1].id].ok, true);
assert.equal(chainResults[autos[1].id].words, 4);
assert.equal(chainResults[autos[1].id].contentSource, 'prior');

assert.equal(countWords('a b c'), 3);
console.log('ws-c-content ok');
