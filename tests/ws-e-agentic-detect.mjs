/**
 * WS-E acceptance: Agentic splitter detects `1.` `2.` questions without AI.
 */
import assert from 'node:assert/strict';
import {
  detectQuestions,
  detectChapters,
  batchItems,
  assignPageRanges
} from '../public/js/agentic-pdf.js';
import { buildStudyPack, chooseOcrPageText, looksLikeHeading } from '../public/js/pdf-ops.js';

const sample = `
Midterm exam

1. What is photosynthesis and why does it matter for plants?
2. Explain the water cycle in three short sentences.
3. List two renewable energy sources used in India.

Chapter 1 Introduction
Some intro text about biology.

Chapter 2 Methods
More methods content here.
`;

const questions = detectQuestions(sample);
assert.ok(questions.length >= 3, `expected ≥3 questions, got ${questions.length}`);
assert.equal(questions[0].number, '1');
assert.match(questions[0].text, /photosynthesis/i);
assert.equal(questions[1].number, '2');
assert.equal(questions[2].number, '3');

const bare = detectQuestions('1.\nFirst question continues here with enough detail.\n2.\nSecond question also continues on the next line.');
assert.ok(bare.length >= 2, 'bare 1. / 2. markers must be detected');
assert.equal(bare[0].number, '1');
assert.equal(bare[1].number, '2');

const chapters = detectChapters(sample);
assert.ok(chapters.length >= 2, 'chapter headings should be detected');

const ranged = assignPageRanges(questions, [
  '1. What is photosynthesis and why does it matter for plants?',
  '2. Explain the water cycle in three short sentences.',
  '3. List two renewable energy sources used in India.'
]);
assert.equal(ranged.length, 3);
assert.ok(ranged[0].endPage > ranged[0].startPage || ranged[0].endPage === ranged[0].startPage + 1);

const batches = batchItems(questions, 'batch5');
assert.equal(batches.length, 1);
assert.equal(batches[0].length, 3);

const pack = buildStudyPack([sample], { title: 'Bio pack' });
assert.ok(pack.questions.length >= 3);
assert.ok(pack.markdown.includes('## Questions'));
assert.ok(looksLikeHeading('CHAPTER OVERVIEW'));

const layer = chooseOcrPageText(
  'This is a full page of selectable PDF text about photosynthesis and plant biology for the midterm exam review.',
  'garbage'
);
assert.equal(layer.source, 'layer');
assert.match(layer.text, /photosynthesis/i);

const ocr = chooseOcrPageText('..', 'OCR recovered the page text about photosynthesis clearly.');
assert.equal(ocr.source, 'ocr');

console.log(`ws-e agentic detect ok: ${questions.length} questions, ${chapters.length} chapters, OCR prefer-layer ok`);
