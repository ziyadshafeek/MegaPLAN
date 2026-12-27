/**
 * WS-H acceptance: multi-page invoice, card-sized business card, barcode width,
 * India helpers, and register() title coverage.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const pdfLib = await import('pdf-lib');
const bizPath = new URL('../public/js/business-docs.js', import.meta.url);

// Minimal browser globals for kit/business-docs side effects during import
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://mega-plan.local/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Image = dom.window.Image;
globalThis.Blob = dom.window.Blob;
globalThis.URL = dom.window.URL;
try { Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true }); } catch { /* keep host navigator */ }

const biz = await import(pathToFileURL(bizPath.pathname).href);

// ——— Invoice 30 lines → page 2 ———
const items = Array.from({ length: 30 }, (_, i) => ({
  desc: `Line item ${i + 1}`,
  qty: 1,
  rate: 10 + i,
  amount: 10 + i
}));
const invoice = await biz.buildCommercialPdf({
  kind: 'Invoice',
  company: 'Test Co',
  billTo: 'Customer',
  items,
  gstPercent: 18,
  pdfLib
});
assert.ok(invoice.pageCount >= 2, `expected ≥2 pages for 30-line invoice, got ${invoice.pageCount}`);
assert.ok(invoice.bytes.byteLength > 500, 'invoice PDF too small');
assert.ok(invoice.total > invoice.subtotal, 'GST should increase total');

// ——— Business card size ———
const card = await biz.buildBusinessCardPdf({
  name: 'Asha Nair',
  role: 'Lead',
  company: 'MegaPLAN',
  pdfLib
});
assert.equal(card.pageCount, 1);
assert.ok(card.width < 300 && card.height < 200, `card should be card-like, got ${card.width}×${card.height}`);
assert.ok(card.width > 200 && card.height > 100, 'card dimensions unexpected');

// ——— Other distinct docs ———
const quote = await biz.buildCommercialPdf({ kind: 'Quotation', items: items.slice(0, 3), pdfLib });
assert.equal(quote.pageCount, 1);
const label = await biz.buildShippingLabelPdf({ from: 'A', to: 'B', order: '1', pdfLib });
assert.ok(label.width === 288 && label.height === 432, 'shipping label should be 4×6 in pt');
const sop = await biz.buildSopPdf({ title: 'Refund', steps: ['One', 'Two', 'Three'], pdfLib });
assert.ok(sop.pageCount >= 1);
const payslip = await biz.buildPayslipPdf({
  employer: 'Co',
  employee: 'Pat',
  earnings: [{ label: 'Basic', amount: 40000 }],
  deductions: [{ label: 'PF', amount: 1800 }],
  pdfLib
});
assert.equal(payslip.net, 38200);

// ——— Barcode wider than 100px ———
const encoded = biz.encodeCode128('MEGAPLAN-1001');
assert.ok(encoded.widthModules > 30, 'code128 modules too few');
const drawn = biz.drawBarcodeCanvas('MEGAPLAN-1001', { moduleWidth: 2, height: 120, canvas: null });
assert.ok(drawn.width > 100, `barcode width should be >100, got ${drawn.width}`);
const ean = biz.encodeEan13('590123412345'); // 12 digits → check digit
assert.equal(ean.text.length, 13);
assert.equal(biz.ean13CheckDigit('5901234123457'.slice(0, 12)), ean.text.slice(-1));
console.log('ws-h-business-docs: barcode geometry width check (canvas PNG verified in browser)');

// ——— India helpers ———
const gst = biz.gstBreakdown(1000, 18, false);
assert.equal(gst.cgst, 90);
assert.equal(gst.sgst, 90);
assert.equal(gst.total, 1180);
const igst = biz.gstBreakdown(1000, 18, true);
assert.equal(igst.igst, 180);
const hra = biz.hraExempt({ basic: 40000, hraReceived: 20000, rent: 18000, metro: true });
assert.ok(hra.exempt > 0);
assert.match(hra.note, /not tax advice/i);
assert.equal(biz.gstinCheck('27AAPFU0939F1ZV').ok, true);
assert.equal(biz.gstinCheck('bad').ok, false);
assert.equal(biz.panCheck('ABCDE1234F').ok, true);

// ——— register() titles ———
const handlers = {};
biz.register(handlers);
const required = [
  'Invoice Maker', 'Quotation Maker', 'Receipt Maker', 'Purchase Order Maker',
  'Payslip Maker', 'Attendance Sheet', 'Business Card Maker', 'Shipping Label Maker',
  'SOP Maker', 'Barcode Generator', 'Barcode',
  'GST Calculator', 'GST Calculator India', 'HRA Calculator',
  'GSTIN Format Checker'
];
for (const title of required) {
  assert.equal(typeof handlers[title], 'function', `missing handler for ${title}`);
}

// Mount smoke (no throw)
const rootEl = document.createElement('div');
document.body.appendChild(rootEl);
handlers['Invoice Maker'](rootEl, { title: 'Invoice Maker', category: 'Business', description: 'test' });
assert.ok(rootEl.querySelector('#run'), 'invoice mount missing run');
assert.ok(rootEl.querySelector('.tool-pane'), 'missing tool-pane');
handlers['Business Card Maker'](rootEl, { title: 'Business Card Maker', category: 'Business', description: 'test' });
assert.match(rootEl.textContent, /3\.5/);
handlers['Barcode Generator'](rootEl, { title: 'Barcode Generator', category: 'Business', description: 'test' });
assert.ok(rootEl.querySelector('#payload'));

// Source hygiene
const src = fs.readFileSync(bizPath, 'utf8');
assert.ok(src.includes('export function register'));
assert.ok(!/NVIDIA|DeepSeek|FreeToolForge|Hugging Face|TrOCR/i.test(src));
assert.ok(fs.existsSync(new URL('../public/js/business-docs.js', import.meta.url)));

console.log(`ws-h-business-docs ok: invoice pages=${invoice.pageCount}, card=${card.width}×${card.height}, barcodeWidth=${drawn.width}, handlers=${Object.keys(handlers).length}`);
