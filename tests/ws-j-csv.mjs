/**
 * WS-J: Price List CSV Cleaner — normalize without inventing prices.
 */
import assert from 'node:assert/strict';
import { cleanPriceListRows } from '../public/js/product-directory.js';
import { parseCsv, toCsv } from '../public/js/kit.js';

const sample = toCsv([
  ['Product Name', 'MRP (₹)', 'Link'],
  ['A4 Notebook', '₹199.00', 'https://example.com/notebook'],
  ['Gel Pen Set', '120', 'example.com/pens'],
  ['', '50', 'https://example.com/empty-title']
]);
const rows = parseCsv(sample);
const cleaned = cleanPriceListRows(rows);
assert.deepEqual(cleaned.headers, ['title', 'price', 'currency', 'url', 'notes']);
assert.equal(cleaned.rows.length, 2);
assert.equal(cleaned.rows[0][0], 'A4 Notebook');
assert.equal(cleaned.rows[0][1], '199');
assert.equal(cleaned.rows[0][2], 'INR');
assert.equal(cleaned.rows[0][3], 'https://example.com/notebook');
assert.equal(cleaned.rows[1][0], 'Gel Pen Set');
assert.equal(cleaned.rows[1][1], '120');
assert.equal(cleaned.rows[1][3], 'https://example.com/pens');

const empty = cleanPriceListRows([]);
assert.ok(empty.warnings.length);
assert.equal(empty.rows.length, 0);

console.log('ws-j-csv ok: price list normalize, no invented rows');
