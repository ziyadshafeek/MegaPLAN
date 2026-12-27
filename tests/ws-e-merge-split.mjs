/**
 * WS-E acceptance: Merge two 1-page PDFs → 2 pages; Split produces a ZIP.
 */
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import JSZip from 'jszip';
import { mergePdfBuffers, splitPdfBuffers } from '../public/js/pdf-ops.js';

async function onePagePdf(label) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595.28, 841.89]);
  page.drawText(label, { x: 72, y: 720, size: 18, font });
  return doc.save({ useObjectStreams: false, addDefaultPage: false });
}

const a = await onePagePdf('Page A');
const b = await onePagePdf('Page B');
assert.equal((await PDFDocument.load(a)).getPageCount(), 1);
assert.equal((await PDFDocument.load(b)).getPageCount(), 1);

const merged = await mergePdfBuffers(PDFDocument, [a, b]);
assert.equal(merged.getPageCount(), 2, 'merge of two 1-page PDFs must yield 2 pages');
const mergedBytes = await merged.save({ useObjectStreams: false, addDefaultPage: false });

const parts = await splitPdfBuffers(PDFDocument, mergedBytes, { pagesPerPart: 1, prefix: 'part' });
assert.equal(parts.length, 2, 'split by 1 page must create 2 parts');
assert.equal(parts[0].pageCount, 1);
assert.equal(parts[1].pageCount, 1);

const zip = new JSZip();
for (const p of parts) zip.file(p.name, p.bytes);
const zipBytes = await zip.generateAsync({ type: 'uint8array' });
assert.ok(zipBytes.byteLength > 100, 'ZIP should contain PDF bytes');
const loaded = await JSZip.loadAsync(zipBytes);
const names = Object.keys(loaded.files).filter(n => !loaded.files[n].dir);
assert.equal(names.length, 2);
assert.ok(names.every(n => n.endsWith('.pdf')));

console.log('ws-e merge/split ok: 1+1→2 pages; split ZIP has 2 PDFs');
