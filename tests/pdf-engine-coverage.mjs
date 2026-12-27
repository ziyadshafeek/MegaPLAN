import fs from 'node:fs';
import assert from 'node:assert/strict';

const pdf = fs.readFileSync(new URL('../public/js/pdf-engine.js', import.meta.url), 'utf8');
const ops = fs.readFileSync(new URL('../public/js/pdf-ops.js', import.meta.url), 'utf8');
const rest = fs.readFileSync(new URL('../public/js/engines-rest.js', import.meta.url), 'utf8');
const agentic = fs.existsSync(new URL('../public/js/agentic-pdf.js', import.meta.url))
  ? fs.readFileSync(new URL('../public/js/agentic-pdf.js', import.meta.url), 'utf8')
  : '';
const allPdf = pdf + ops + rest + agentic;
const registry = JSON.parse(fs.readFileSync(new URL('../data/tools.json', import.meta.url)));
const titles = registry.filter(t => t.category === 'PDF').map(t => t.title);

assert.ok(titles.length >= 50, 'PDF registry shrank');
assert.ok(pdf.includes('export async function mountPdf'), 'mountPdf missing');
assert.ok(pdf.includes('export function register'), 'pdf-engine register() missing');
assert.ok(pdf.includes('id="thumbs"'), 'studio thumbs missing');
assert.ok(pdf.includes('preview-stage'), 'preview stage missing');
assert.ok(pdf.includes('form-fields'), 'fillable form UI missing');
assert.ok(pdf.includes('drawPlaced'), 'booklet imposition missing');
assert.ok(pdf.includes('pages per sheet') || pdf.includes('Pages per Sheet'), 'n-up missing');
assert.ok(pdf.includes('mountStudyPack'), 'PDF Study Pack Maker mount missing');
assert.ok(pdf.includes('mountSlideOutline'), 'Slide Outline from PDF mount missing');
assert.ok(pdf.includes('chooseOcrPageText'), 'OCR text-layer preference missing');
assert.ok(ops.includes('addSimplePageBookmarks'), 'bookmark outline helper missing');
assert.ok(ops.includes('wrapDocx'), 'PDF to Word wrap missing');
assert.ok(ops.includes('mergePdfBuffers'), 'merge helper missing');
assert.ok(ops.includes('splitPdfBuffers'), 'split helper missing');
assert.ok(ops.includes('buildStudyPack'), 'study pack helper missing');
assert.ok(ops.includes('textPagesToPdf'), 'multi-page text PDF helper missing');
assert.ok(pdf.includes('downloadText'), 'text download path missing');
assert.ok(pdf.includes('tesseract.js'), 'OCR PDF should read pages in-browser');
assert.ok(!/freetoolforge-ocr/i.test(pdf), 'old OCR service URL leaked');
assert.ok(agentic.includes('export function register'), 'agentic register() missing');
assert.ok(agentic.includes('export function detectQuestions'), 'detectQuestions must be exported');
assert.ok(/writing assistant down|Writing assistant down/i.test(agentic) || agentic.includes('writing assistant'), 'honest AI-down path missing');
assert.ok(!/NVIDIA|DeepSeek|Hugging Face|TrOCR|FreeToolForge/i.test(agentic), 'provider/old brand leaked into agentic UI');

for (const title of titles) {
  assert.ok(
    allPdf.includes(title) || pdf.includes(title) || ops.includes(title),
    `PDF engine missing ${title}`
  );
}

console.log(`pdf engine coverage ok: ${titles.length} PDF registry tools; studio + n-up + booklet + fill + OCR + register present`);
