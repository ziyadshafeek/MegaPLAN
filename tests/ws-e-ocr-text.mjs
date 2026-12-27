/**
 * WS-E acceptance: OCR PDF on a text PDF returns page text (text-layer path),
 * multi-page text PDF builder, and register() module contract.
 */
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { textPagesToPdf, chooseOcrPageText, buildSlideOutline } from '../public/js/pdf-ops.js';
import { register as registerPdf, PDF_STUDIO_TITLES } from '../public/js/pdf-engine.js';
import { register as registerAgentic } from '../public/js/agentic-pdf.js';

const pageText = [
  '1. What is photosynthesis and why does it matter for plants on Earth today?',
  '2. Explain the water cycle in three short sentences with clear examples.'
];

const doc = await textPagesToPdf(PDFDocument, StandardFonts, rgb, [
  { label: 'Question paper', text: pageText.join('\n') },
  { label: 'More', text: 'Additional review notes for the midterm exam sit on page two with enough body copy to stay readable.' }
], 'WS-E fixture');

assert.ok(doc.getPageCount() >= 2, `multi-page text PDF required, got ${doc.getPageCount()}`);
const bytes = await doc.save({ useObjectStreams: false, addDefaultPage: false });
assert.ok(bytes.byteLength > 500);

for (const line of pageText) {
  const chosen = chooseOcrPageText(line, '');
  assert.equal(chosen.source, 'layer');
  assert.ok(chosen.text.includes(line.slice(0, 20)));
}

const outline = buildSlideOutline(pageText);
assert.equal(outline.length, 2);
assert.ok(outline[0].title.length > 0);

const handlers = {};
registerPdf(handlers);
registerAgentic(handlers);
assert.equal(typeof handlers['Merge PDFs'], 'function');
assert.equal(typeof handlers['OCR PDF'], 'function');
assert.equal(typeof handlers['Split PDF'], 'function');
assert.equal(typeof handlers['Agentic PDF Splitter'], 'function');
assert.equal(typeof handlers['Question Paper to Notes AI'], 'function');
assert.equal(typeof handlers['PDF Study Pack Maker'], 'function');
assert.equal(typeof handlers['Slide Outline from PDF'], 'function');
assert.ok(PDF_STUDIO_TITLES.includes('Split PDF'));
assert.ok(Object.keys(handlers).length >= PDF_STUDIO_TITLES.length + 3);

console.log(`ws-e ocr-text ok: ${doc.getPageCount()} page text PDF; register() wires ${Object.keys(handlers).length} titles`);
