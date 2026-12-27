/**
 * WS-D OCR engine acceptance tests.
 * Parsers are pure; recogniser may be stubbed in Node.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  parseReceipt, parseInvoice, parseTable, parseForm, classifyDocument, documentToJson,
  maskId, recognizeImages, setRecognizerOverride, resetRecognizer, register, OCR_TITLES
} from '../public/js/ocr-engine.js';

const results = [];
function test(name, fn) {
  try { fn(); results.push([true, name]); }
  catch (err) { results.push([false, `${name}\n      ${err.message}`]); }
}
async function testAsync(name, fn) {
  try { await fn(); results.push([true, name]); }
  catch (err) { results.push([false, `${name}\n      ${err.message}`]); }
}

const RECEIPT = `BLUE BAZAAR CAFE
12 MG Road, Bengaluru
GSTIN 29ABCDE1234F1Z5
Date: 2026-03-14   Time: 13:42
Invoice No: INV-2291

2 x Masala Chai        60.00
1 x Paneer Butter Masala  240.00
3 x Filter Coffee       150.00
1 x Butter Croissant     90.00

Subtotal: 540.00
CGST (5%): 27.00
GST (5%): 27.00
Grand Total: 594.00
Paid by UPI
Thank you for visiting`;

test('receipt: merchant, date, items and totals come from the text', () => {
  const r = parseReceipt(RECEIPT);
  assert.match(r.merchant, /BLUE BAZAAR/i);
  assert.equal(r.date, '2026-03-14');
  assert.equal(r.time, '13:42');
  assert.equal(r.items.length, 4);
  const chai = r.items.find(i => /Chai/i.test(i.name));
  assert.equal(chai.qty, 2);
  assert.equal(chai.lineTotal, 60);
  assert.equal(chai.unitPrice, 30);
  assert.equal(r.subtotal, 540);
  assert.equal(r.total, 594);
});

test('receipt: TOTAL word in text yields a total field', () => {
  const r = parseReceipt('Corner Shop\nTOTAL 42.50');
  assert.equal(r.total, 42.5);
});

test('receipt: summary lines are never mistaken for items', () => {
  const r = parseReceipt(RECEIPT);
  for (const item of r.items) {
    assert.doesNotMatch(item.name, /subtotal|grand total|tax|gst|change|cash|thank/i);
  }
});

test('receipt: unreadable image yields nulls, not guesses', () => {
  const r = parseReceipt('l l I  \n  \n 1 1 ');
  assert.equal(r.date, null);
  assert.equal(r.total, null);
  assert.equal(r.items.length, 0);
});

const INVOICE = `TAX INVOICE
Invoice No: MP-2026-0042
Supplier: Kerala Meds Supplies Pvt Ltd
Bill To: City Hospital, Trivandrum
Ship To: City Hospital Ward 3
PO Number: PO-7781
Date: 01/04/2026
Due Date: 30/04/2026

Description              Qty   Rate     Amount
Amoxicillin 500mg        10    12.50    125.00
Paracetamol 650mg        20     4.25     85.00
Azithromycin 250mg        5    30.00    150.00

Net Amount: 360.00
GST 18%: 64.80
Total: 424.80`;

test('invoice: number, parties, dates and line items are extracted', () => {
  const i = parseInvoice(INVOICE);
  assert.equal(i.invoiceNumber, 'MP-2026-0042');
  assert.equal(i.purchaseOrder, 'PO-7781');
  assert.match(i.billTo, /City Hospital/i);
  assert.equal(i.dueDate, '30/04/2026');
  assert.equal(i.lineItems.length, 3);
  assert.equal(i.netAmount, 360);
  assert.equal(i.total, 424.8);
});

test('table: recognised grid becomes markdown', () => {
  const t = parseTable(`Name        Qty   Price
Paneer       2      240.00
Coriander    1       12.50`);
  assert.ok(t);
  assert.equal(t.header.length, 3);
  assert.match(t.markdown, /\| Name \| Qty \| Price \|/);
});

test('table: prose is not a table', () => {
  assert.equal(parseTable('This is a normal sentence about the weather today.'), null);
});

const FORM = `APPLICATION FORM
Name: Anitha Ramesh
Date of Birth: 1994-02-11
City: Thiruvananthapuram
Pincode: 695004
Email: anitha@example.com
Aadhaar: 4821 7390 5561
Institution: Regional Library`;

test('form: labelled fields including masked ID', () => {
  const f = parseForm(FORM);
  assert.equal(f.fields.name, 'Anitha Ramesh');
  assert.equal(f.fields.city, 'Thiruvananthapuram');
  assert.match(f.fields.idNumber, /5561$/);
  assert.doesNotMatch(f.fields.idNumber, /4821/);
});

test('maskId keeps only last 4', () => {
  assert.equal(maskId('482173905561'), '•••••5561');
  assert.equal(maskId('12'), '••••');
});

test('classifier: prescription recognised', () => {
  const c = classifyDocument(`Dr. R Menon MBBS\nRx\nTab. Metformin 500 mg  1-0-1  After food`);
  assert.equal(c.primary, 'Medical prescription or medicine slip');
});

test('documentToJson multi-page', () => {
  const doc = documentToJson([{ name: 'a.png', text: FORM }, { name: 'b.png', text: RECEIPT }]);
  assert.equal(doc.pages.length, 2);
  assert.equal(doc.form, null);
});

await testAsync('stub recogniser returns TOTAL for fixture PNG acceptance', async () => {
  resetRecognizer();
  setRecognizerOverride(async files => ({
    pages: files.map((f, i) => ({
      name: f.name || `f${i}`,
      text: 'STORE\nItem A 10.00\nTOTAL 42.00',
      confidence: 91
    })),
    meanConfidence: 91
  }));
  const fake = { name: 'total.png' };
  const res = await recognizeImages([fake]);
  assert.match(res.pages[0].text, /TOTAL/);
  assert.equal(parseReceipt(res.pages[0].text).total, 42);
  resetRecognizer();
});

test('register() installs image-capable OCR titles (not paste-only)', () => {
  const handlers = {};
  register(handlers);
  for (const title of OCR_TITLES) {
    assert.equal(typeof handlers[title], 'function', `${title} must register`);
  }
  for (const title of [
    'OCR Image to Text', 'Handwriting OCR', 'Receipt OCR', 'Invoice OCR',
    'Table OCR', 'Form OCR', 'ID Document OCR'
  ]) {
    assert.ok(handlers[title], title);
  }
});

test('OCR module is image-based, not paste-only assistant', () => {
  const src = fs.readFileSync(new URL('../public/js/ocr-engine.js', import.meta.url), 'utf8');
  assert.ok(src.includes('recognizeImages'));
  assert.ok(src.includes('export function register'));
  assert.ok(/accept:\s*['"]image\//.test(src) || src.includes("accept: opts.accept") || src.includes("accept: 'image/*'"));
  assert.doesNotMatch(src, /askAssistant/);
});

const failed = results.filter(r => !r[0]);
for (const [ok, name] of results) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
console.log(`\n${results.length - failed.length}/${results.length} WS-D OCR tests passed`);
process.exit(failed.length ? 1 : 0);
