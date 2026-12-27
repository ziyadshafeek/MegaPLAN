/**
 * WS-D note tools — extractive engines + Citation Formatter acceptance.
 */
import assert from 'node:assert/strict';
import {
  sentences, keyPoints, actionItems, extractCitations, extractEntities,
  detectHeadings, sectionise, makeFlashcards, makeQuiz, makeAbstract,
  cleanText, summariseLongText, words, formatCitation, register, NOTE_TITLES
} from '../public/js/note-tools.js';

const results = [];
function test(name, fn) {
  try { fn(); results.push([true, name]); }
  catch (err) { results.push([false, `${name}\n      ${err.message}`]); }
}

const MINUTES = `Chair opened the review at 9am.
We decided to move the launch to 12 March 2026.
Anitha will prepare the budget by 15/03.
The team must confirm the venue before then.
Ravi said the supplier confirmed delivery.
Coffee was good.`;

test('key points are copied sentences', () => {
  const text = 'Photosynthesis converts light energy into chemical energy stored in glucose. '
    + 'Chlorophyll absorbs light mainly in the blue and red parts of the spectrum. '
    + 'The light-dependent reactions occur in the thylakoid membrane. '
    + 'Unrelated: the office coffee machine is broken again.';
  const pts = keyPoints(text, 3);
  assert.ok(pts.length > 0);
  const all = sentences(text);
  for (const p of pts) assert.ok(all.includes(p.text));
  assert.equal(pts.find(p => /coffee machine/.test(p.text)), undefined);
});

test('action items find commitments', () => {
  const items = actionItems(MINUTES);
  assert.ok(items.some(i => /Anitha will prepare the budget/.test(i.text)));
  const owned = items.find(i => /Anitha will prepare/.test(i.text));
  assert.equal(owned.when, '15/03');
  assert.equal(owned.who, 'Anitha');
  assert.equal(items.filter(i => /Coffee was good/.test(i.text)).length, 0);
});

test('citation input 10.1000/xyz yields APA-like line', () => {
  const line = formatCitation('10.1000/xyz', 'APA');
  assert.match(line, /10\.1000\/xyz/);
  assert.match(line, /https:\/\/doi\.org\/10\.1000\/xyz/);
  assert.match(line, /\(n\.d\.\)/);
  assert.ok(line.includes('[Author not given]') || line.includes('Author'));
});

test('citations: DOI PMID ISBN arXiv URL author-year', () => {
  const text = 'As shown in https://doi.org/10.1000/xyz123 (Smith et al., 2024) and PMID: 12345678, '
    + 'see arXiv: 2103.00001, ISBN 978-3-16-148410-0, or https://example.org/report.';
  const c = extractCitations(text);
  const byType = t => c.filter(x => x.type === t).map(x => x.value);
  assert.ok(byType('DOI').includes('10.1000/xyz123'));
  assert.equal(byType('PMID')[0], '12345678');
  assert.equal(byType('arXiv')[0], '2103.00001');
  assert.ok(byType('URL').includes('https://example.org/report'));
});

test('flashcards use written Q/A', () => {
  const cards = makeFlashcards('Q: What is ATP?\nA: The energy currency of the cell.\n\nQ: Where is it made?\nA: In the mitochondria.', 10);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].q, 'What is ATP?');
});

test('quiz options come from the text', () => {
  const prose = 'Mercury orbits closest to the Sun. Venus is the hottest planet. '
    + 'Earth is the third planet from the Sun. Mars appears red because of iron oxide. '
    + 'Jupiter is the largest planet in the Solar System.';
  const quiz = makeQuiz(prose, 3);
  assert.ok(quiz.length > 0);
  for (const q of quiz) {
    if (!q.options) continue;
    assert.ok(q.options.includes(q.a));
    for (const o of q.options) assert.ok(prose.includes(o));
  }
});

test('abstract quotes source sentences', () => {
  const text = 'This study examined 400 patients over three years. Outcomes were measured at baseline and at 12 months. '
    + 'Participants were recruited from four hospitals. The intervention group improved significantly.';
  const a = makeAbstract(text, 4);
  const s = sentences(text);
  for (const piece of a.abstract.split(/(?<=[.!?])\s+(?=[A-Z])/)) {
    assert.ok(s.includes(piece.trim()));
  }
});

test('text cleaner tidies without rewriting', () => {
  assert.equal(cleanText('  Hello    world  \n\n\n\nSecond\tline\t\t \n  '), 'Hello world\n\nSecond line');
});

test('headings and sections', () => {
  const text = `# Introduction\nSome text here.\n\nOVERVIEW\nMore text.\n\n## Method\nSteps.`;
  assert.ok(detectHeadings(text).some(h => /Introduction/.test(h.text)));
  assert.equal(sectionise(text).length, 3);
});

test('entities typed', () => {
  const e = extractEntities('Dr. Anitha Ramesh met Kerala Health Sciences Ltd on 4 March 2026 '
    + 'to review a grant of Rs. 4.5 crore, with BP 120/80 mmHg and weight 70 kg recorded.');
  assert.ok(e.some(x => x.type === 'Person (titled)' && /Anitha/.test(x.value)));
  assert.ok(e.some(x => x.type === 'Measurement' && x.value === '120/80 mmHg'));
});

test('empty input invents nothing', () => {
  assert.deepEqual(actionItems(''), []);
  assert.deepEqual(extractCitations(''), []);
  assert.deepEqual(keyPoints('', 3), []);
  assert.equal(makeAbstract('').abstract, '');
  assert.equal(summariseLongText('').stats.sentences, 0);
  assert.equal(words('').length, 0);
});

test('register installs note titles', () => {
  const handlers = {};
  register(handlers);
  for (const title of NOTE_TITLES) assert.equal(typeof handlers[title], 'function', title);
  assert.equal(typeof handlers['Citation Formatter'], 'function');
});

const failed = results.filter(r => !r[0]);
for (const [ok, name] of results) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
console.log(`\n${results.length - failed.length}/${results.length} WS-D note tests passed`);
process.exit(failed.length ? 1 : 0);
