/**
 * WS-D study tools — Decision Table + Study Pack + question helpers.
 */
import assert from 'node:assert/strict';
import {
  parseDecisionTable, renderDecisionTable, buildStudyPack, renderStudyPackText,
  formatQuestionPaper, makeAnswerSheet, makeOutline, register, STUDY_TITLES
} from '../public/js/study-tools.js';

const results = [];
function test(name, fn) {
  try { fn(); results.push([true, name]); }
  catch (err) { results.push([false, `${name}\n      ${err.message}`]); }
}

const MATRIX = `Cost:3
Quality:5
Delivery:2

Vendor A | 8 | 6 | 9
Vendor B | 5 | 9 | 4
Vendor C | 7 | 7 | 7`;

test('decision table weighted scores and ranking', () => {
  const { criteria, options } = parseDecisionTable(MATRIX);
  assert.equal(criteria.length, 3);
  assert.equal(criteria[0].name, 'Cost');
  assert.equal(criteria[0].weight, 3);
  assert.equal(options.length, 3);
  // A: 8*3 + 6*5 + 9*2 = 24+30+18 = 72
  // B: 5*3 + 9*5 + 4*2 = 15+45+8 = 68
  // C: 7*3 + 7*5 + 7*2 = 21+35+14 = 70
  assert.equal(options[0].name, 'Vendor A');
  assert.equal(options[0].total, 72);
  assert.equal(options[1].name, 'Vendor C');
  assert.equal(options[2].name, 'Vendor B');
});

test('decision table markdown render', () => {
  const out = renderDecisionTable(MATRIX);
  assert.match(out, /Vendor A/);
  assert.match(out, /Weighted total/);
  assert.match(out, /Top: Vendor A/);
});

test('decision table rejects incomplete scores', () => {
  assert.throws(() => parseDecisionTable('Cost:1\nQuality:2\n\nAlpha | 5'), /needs 2|score/i);
});

test('study pack has outline and questions', () => {
  const text = `# Photosynthesis
Plants convert light into chemical energy. Chlorophyll absorbs blue and red light. The Calvin cycle fixes carbon dioxide into sugar.

# Respiration
Cells release energy from glucose with oxygen. Mitochondria produce ATP. Anaerobic paths yield less ATP.

Q: What pigment absorbs light?
A: Chlorophyll.
`;
  const pack = buildStudyPack(text);
  assert.ok(pack.outline.length >= 2);
  assert.ok(pack.keyPoints.length >= 1);
  assert.ok(pack.questions.length >= 1);
  const rendered = renderStudyPackText(pack);
  assert.match(rendered, /Outline/);
  assert.match(rendered, /Questions/);
  assert.match(rendered, /MegaPLAN Study Pack/);
});

test('question paper formatter numbers items', () => {
  const out = formatQuestionPaper('1. What is osmosis?\n2. Define diffusion.\nSection B\n3. Compare both.');
  assert.match(out, /Q1\./);
  assert.match(out, /Q2\./);
  assert.match(out, /Answer space/);
});

test('answer sheet adds blanks', () => {
  const out = makeAnswerSheet('Define mitosis\nDefine meiosis');
  assert.match(out, /1\. Define mitosis/);
  assert.match(out, /Answer:/);
  assert.match(out, /_/);
});

test('outline from headings', () => {
  const out = makeOutline('# Intro\nText.\n# Method\nMore.');
  assert.match(out, /Intro/);
  assert.match(out, /Method/);
});

test('register installs study titles', () => {
  const handlers = {};
  register(handlers);
  for (const title of STUDY_TITLES) assert.equal(typeof handlers[title], 'function', title);
  assert.equal(typeof handlers['Decision Table Maker'], 'function');
  assert.equal(typeof handlers['PDF Study Pack Maker'], 'function');
});

const failed = results.filter(r => !r[0]);
for (const [ok, name] of results) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
console.log(`\n${results.length - failed.length}/${results.length} WS-D study tests passed`);
process.exit(failed.length ? 1 : 0);
