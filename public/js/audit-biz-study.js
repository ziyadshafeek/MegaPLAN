/**
 * MegaPLAN audit fixes for Business, OCR & AI, Education, India, Finance.
 * WS-INT wires register(handlers) last so these mounts win over stubs.
 * Customer copy never names models or providers. Tax/finance: educational only.
 */

import * as kit from './kit.js';
import {
  esc, downloadBlob, downloadText, mountShell, setOut, setProgress,
  textForm, calcForm, fileForm, wireDrop, wireLiveStats, toast, nums, loadPdfLib,
  askAssistant
} from './kit.js';
import { formatCitation, makeQuiz, makeFlashcards, cleanText } from './note-tools.js';
import {
  recognizeImages, parseTable, classifyDocument, ocrReadout,
  parseReceipt, parseInvoice, parseForm, documentToJson
} from './ocr-engine.js';
import {
  buildStudyPack as buildStudyPackFromText,
  renderStudyPackText,
  studyPackToPdf
} from './study-tools.js';


/* ========== Business document mounts ========== */

/**
 * MegaPLAN Business audit fixes.
 * Drop-in register(handlers) for public/js/audit-biz-study.js.
 *
 * Overwrites generic docPdf leftovers and weak text/calc stubs.
 * Wire AFTER registerBusiness in engines-rest.js REGISTER_CHAIN so these win.
 *
 * Customer copy: MegaPLAN brand, honest limits, educational finance notes.
 * No provider or model names.
 */

const A4 = [595.28, 841.89];
const LABEL = [288, 144]; // 4" × 2" product label
const MARGIN = 48;

function bizMoney(n) {
  const v = Number(n) || 0;
  return v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function lines(text) {
  return String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}

function splitPipes(row) {
  return String(row).split('|').map(x => x.trim());
}

function need(value, message) {
  if (!String(value || '').trim()) throw Error(message);
  return String(value).trim();
}

async function pdfDoc() {
  const lib = await loadPdfLib();
  const doc = await lib.PDFDocument.create();
  const font = await doc.embedFont(lib.StandardFonts.Helvetica);
  const bold = await doc.embedFont(lib.StandardFonts.HelveticaBold);
  const ink = lib.rgb(0.1, 0.12, 0.11);
  const muted = lib.rgb(0.37, 0.4, 0.37);
  const line = lib.rgb(0.7, 0.72, 0.7);
  return { lib, doc, font, bold, ink, muted, line };
}

function wrapText(text, font, size, maxWidth) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const out = [];
  let line = '';
  for (const w of words) {
    const trial = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(trial, size) <= maxWidth) line = trial;
    else {
      if (line) out.push(line);
      line = w;
    }
  }
  if (line) out.push(line);
  return out.length ? out : [''];
}

function drawFooter(page, font, muted, pageIndex) {
  page.drawText(`MegaPLAN · page ${pageIndex} · stays on this device`, {
    x: MARGIN, y: 28, size: 8, font, color: muted
  });
}

async function savePdf(doc, name) {
  const bytes = await doc.save();
  downloadBlob(new Blob([bytes], { type: 'application/pdf' }), name);
  return { bytes, pageCount: doc.getPageCount() };
}

/* ——— parsers ——— */

function parseQtyRows(text, { cols = 2, labels = ['Description', 'Qty'] } = {}) {
  const rows = [];
  for (const row of lines(text)) {
    if (row.startsWith('#')) continue;
    const parts = splitPipes(row);
    if (parts.length < cols) throw Error(`Use ${labels.join(' | ')}: ${row}`);
    rows.push(parts);
  }
  if (!rows.length) throw Error('Add at least one line.');
  return rows;
}

function parseTimesheet(text) {
  const rows = [];
  let total = 0;
  for (const row of lines(text)) {
    const [date, project, hours, notes] = splitPipes(row);
    const h = Number(hours);
    if (!date || !project || !Number.isFinite(h) || h < 0) {
      throw Error(`Use Date | Project | Hours | Notes: ${row}`);
    }
    total += h;
    rows.push({ date, project, hours: h, notes: notes || '' });
  }
  if (!rows.length) throw Error('Add at least one timesheet row.');
  return { rows, total };
}

function parseExpenses(text) {
  const rows = [];
  let total = 0;
  for (const row of lines(text)) {
    const [date, category, desc, amount] = splitPipes(row);
    const amt = Number(amount);
    if (!date || !category || !desc || !Number.isFinite(amt) || amt < 0) {
      throw Error(`Use Date | Category | Description | Amount: ${row}`);
    }
    total += amt;
    rows.push({ date, category, desc, amount: amt });
  }
  if (!rows.length) throw Error('Add at least one expense.');
  return { rows, total };
}

function parsePettyCash(text, opening = 0) {
  const rows = [];
  let balance = Number(opening) || 0;
  for (const row of lines(text)) {
    const [date, desc, inn, out] = splitPipes(row);
    const credit = Number(inn || 0);
    const debit = Number(out || 0);
    if (!date || !desc || !Number.isFinite(credit) || !Number.isFinite(debit) || credit < 0 || debit < 0) {
      throw Error(`Use Date | Description | In | Out: ${row}`);
    }
    balance += credit - debit;
    rows.push({ date, desc, inn: credit, out: debit, balance });
  }
  if (!rows.length) throw Error('Add at least one petty-cash row.');
  return { rows, opening: Number(opening) || 0, closing: balance };
}

function parseInventory(text) {
  const rows = [];
  for (const row of lines(text)) {
    const [sku, item, qty, unit, reorder] = splitPipes(row);
    const q = Number(qty);
    const r = Number(reorder || 0);
    if (!sku || !item || !Number.isFinite(q) || q < 0) {
      throw Error(`Use SKU | Item | Qty | Unit | Reorder: ${row}`);
    }
    rows.push({ sku, item, qty: q, unit: unit || 'pcs', reorder: Number.isFinite(r) ? r : 0, low: q <= (Number.isFinite(r) ? r : 0) });
  }
  if (!rows.length) throw Error('Add at least one inventory row.');
  return rows;
}

function slugSkuPart(s, max = 8) {
  return String(s || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '')
    .slice(0, max);
}

function buildSku({ prefix = 'MP', name = '', variant = '', seq = 1 } = {}) {
  const p = slugSkuPart(prefix, 6) || 'MP';
  const n = slugSkuPart(name, 8);
  if (!n) throw Error('Enter a product name.');
  const v = slugSkuPart(variant, 6);
  const num = String(Math.max(1, Number(seq) || 1)).padStart(3, '0');
  return [p, n, v, num].filter(Boolean).join('-');
}

function buildInvoiceNumbers({ prefix = 'INV', start = 1, count = 1, dated = true } = {}) {
  const p = String(prefix || 'INV').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '') || 'INV';
  const n0 = Math.max(1, Math.floor(Number(start) || 1));
  const c = Math.min(200, Math.max(1, Math.floor(Number(count) || 1)));
  const stamp = dated ? today().replace(/-/g, '') : '';
  const out = [];
  for (let i = 0; i < c; i++) {
    const seq = String(n0 + i).padStart(4, '0');
    out.push(stamp ? `${p}-${stamp}-${seq}` : `${p}-${seq}`);
  }
  return out;
}

function buildSignature({ name, role, company, phone, email, web, extra }) {
  const n = need(name, 'Enter a name.');
  const plain = [n, role, company, phone, email, web, extra].map(s => String(s || '').trim()).filter(Boolean).join('\n');
  const html = [
    `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1a1f1c;line-height:1.4">`,
    `<strong>${esc(n)}</strong>`,
    role ? `<div>${esc(role)}</div>` : '',
    company ? `<div>${esc(company)}</div>` : '',
    phone ? `<div>${esc(phone)}</div>` : '',
    email ? `<div><a href="mailto:${esc(email)}">${esc(email)}</a></div>` : '',
    web ? `<div><a href="${esc(web)}">${esc(web)}</a></div>` : '',
    extra ? `<div>${esc(extra)}</div>` : '',
    `</div>`
  ].filter(Boolean).join('');
  return { plain, html };
}

function buildVcard({ name, role, company, phone, email, web }) {
  const n = need(name, 'Enter a name.');
  const parts = n.split(/\s+/);
  const last = parts.length > 1 ? parts.pop() : '';
  const first = parts.join(' ') || n;
  return [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `N:${last};${first};;;`,
    `FN:${n}`,
    company ? `ORG:${company}` : '',
    role ? `TITLE:${role}` : '',
    phone ? `TEL;TYPE=CELL:${phone}` : '',
    email ? `EMAIL:${email}` : '',
    web ? `URL:${web}` : '',
    'END:VCARD'
  ].filter(Boolean).join('\n');
}

function buildUtmUrl(raw, { source, medium, campaign, term, content } = {}) {
  let input = String(raw || '').trim();
  if (!input) throw Error('Enter a destination URL.');
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(input)) input = 'https://' + input;
  let url;
  try { url = new URL(input); }
  catch { throw Error('Enter a valid URL, for example https://example.com/page'); }
  if (!/^https?:$/.test(url.protocol)) throw Error('Use an http or https URL.');
  const pairs = [
    ['utm_source', source],
    ['utm_medium', medium],
    ['utm_campaign', campaign],
    ['utm_term', term],
    ['utm_content', content]
  ];
  if (!String(source || '').trim() || !String(medium || '').trim() || !String(campaign || '').trim()) {
    throw Error('Fill source, medium, and campaign.');
  }
  for (const [k, v] of pairs) {
    const val = String(v || '').trim();
    if (val) url.searchParams.set(k, val);
    else url.searchParams.delete(k);
  }
  return url.toString();
}

function breakEvenDashboard({ fixed, price, variable, sold }) {
  const f = Number(fixed);
  const p = Number(price);
  const v = Number(variable);
  const s = Number(sold);
  if (![f, p, v].every(Number.isFinite) || f < 0 || p < 0 || v < 0) {
    throw Error('Enter fixed costs, selling price, and variable cost per unit.');
  }
  const contrib = p - v;
  if (contrib <= 0) throw Error('Selling price must be higher than variable cost per unit.');
  const units = Math.ceil(f / contrib);
  const revenue = units * p;
  const margin = p ? (contrib / p) * 100 : 0;
  const soldN = Number.isFinite(s) && s > 0 ? s : 0;
  const safetyUnits = soldN ? soldN - units : null;
  const safetyPct = soldN ? ((soldN - units) / soldN) * 100 : null;
  return {
    contrib, units, revenue, margin, soldN, safetyUnits, safetyPct,
    text: [
      `Contribution / unit: ${bizMoney(contrib)}`,
      `Contribution margin: ${margin.toFixed(1)}%`,
      `Break-even units: ${units}`,
      `Break-even revenue: ${bizMoney(revenue)}`,
      soldN ? `Units sold: ${soldN}` : 'Units sold: —',
      safetyUnits == null ? 'Margin of safety: enter units sold to compute.' : `Margin of safety: ${safetyUnits} units (${safetyPct.toFixed(1)}%)`,
      'Educational only — not advice.'
    ].join('\n')
  };
}

async function qrDataUrl(text) {
  const QR = (await import('https://cdn.jsdelivr.net/npm/qrcode@1.5.3/+esm')).default;
  return QR.toDataURL(text, { width: 320, margin: 1 });
}

/* ——— PDF builders ——— */

async function tablePdf({
  heading, metaLeft = [], metaRight = [], columns, rows, totals = [], note, filename
}) {
  const { doc, font, bold, ink, muted, line } = await pdfDoc();
  let pageIndex = 1;
  let page = doc.addPage(A4);
  let y = A4[1] - 48;
  const newPage = () => {
    drawFooter(page, font, muted, pageIndex);
    pageIndex += 1;
    page = doc.addPage(A4);
    y = A4[1] - 48;
  };
  page.drawText(heading, { x: MARGIN, y, size: 18, font: bold, color: ink });
  y -= 20;
  for (const m of metaLeft) {
    page.drawText(String(m).slice(0, 80), { x: MARGIN, y, size: 10, font, color: muted });
    y -= 13;
  }
  let yr = A4[1] - 68;
  for (const m of metaRight) {
    page.drawText(String(m).slice(0, 40), { x: 360, y: yr, size: 10, font, color: muted });
    yr -= 13;
  }
  y = Math.min(y, yr) - 8;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: A4[0] - MARGIN, y }, thickness: 1, color: line });
  y -= 18;
  const drawHead = () => {
    for (const col of columns) page.drawText(col.label, { x: col.x, y, size: 8, font: bold, color: muted });
    y -= 14;
  };
  drawHead();
  for (const row of rows) {
    if (y < 72) { newPage(); drawHead(); }
    columns.forEach((col, i) => {
      page.drawText(String(row[i] ?? '').slice(0, col.max || 28), { x: col.x, y, size: 9, font, color: ink });
    });
    y -= 16;
  }
  y -= 8;
  if (y < 90) newPage();
  for (const t of totals) {
    page.drawText(t, { x: MARGIN, y, size: 11, font: bold, color: ink });
    y -= 16;
  }
  if (note) {
    y -= 8;
    for (const w of wrapText(note, font, 8, A4[0] - MARGIN * 2)) {
      page.drawText(w, { x: MARGIN, y, size: 8, font, color: muted });
      y -= 11;
    }
  }
  drawFooter(page, font, muted, pageIndex);
  return savePdf(doc, filename);
}

async function prosePdf({ heading, meta = [], blocks, filename, note }) {
  const { doc, font, bold, ink, muted, line } = await pdfDoc();
  let pageIndex = 1;
  let page = doc.addPage(A4);
  let y = A4[1] - 48;
  const newPage = () => {
    drawFooter(page, font, muted, pageIndex);
    pageIndex += 1;
    page = doc.addPage(A4);
    y = A4[1] - 48;
  };
  page.drawText(heading, { x: MARGIN, y, size: 18, font: bold, color: ink });
  y -= 18;
  for (const m of meta) {
    page.drawText(String(m).slice(0, 90), { x: MARGIN, y, size: 10, font, color: muted });
    y -= 13;
  }
  y -= 4;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: A4[0] - MARGIN, y }, thickness: 1, color: line });
  y -= 20;
  for (const block of blocks) {
    if (y < 80) newPage();
    if (block.title) {
      page.drawText(block.title, { x: MARGIN, y, size: 12, font: bold, color: ink });
      y -= 16;
    }
    for (const para of block.lines || []) {
      for (const w of wrapText(para, font, 10, A4[0] - MARGIN * 2)) {
        if (y < 64) newPage();
        page.drawText(w, { x: MARGIN, y, size: 10, font, color: ink });
        y -= 13;
      }
      y -= 4;
    }
    y -= 8;
  }
  if (note) {
    if (y < 64) newPage();
    page.drawText(note, { x: MARGIN, y, size: 8, font, color: muted });
  }
  drawFooter(page, font, muted, pageIndex);
  return savePdf(doc, filename);
}

/* ——— mounts: leftover documents ——— */

function deliveryChallanMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="from" placeholder="From / warehouse" value="Example Warehouse">
      <input class="field" id="to" placeholder="Deliver to">
    </div>
    <div class="field-row">
      <input class="field" id="docno" placeholder="Challan number" value="DC-001">
      <input class="field" id="docdate" placeholder="Date" value="${today()}">
      <input class="field" id="vehicle" placeholder="Vehicle / LR number">
    </div>
    <textarea id="tool-in" class="input-area" placeholder="Description | Qty | Unit">Laptop stand | 2 | pcs
USB-C cable | 5 | pcs</textarea>
    <p class="note">Goods movement note. Quantities print; this is not a tax invoice.</p>
    <div class="button-row"><button class="btn primary" id="run">Make delivery challan PDF</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
  body.querySelector('#run').onclick = async () => {
    try {
      const rows = parseQtyRows(body.querySelector('#tool-in').value, { cols: 2, labels: ['Description', 'Qty', 'Unit'] })
        .map((p, i) => [String(i + 1), p[0], p[1], p[2] || 'pcs']);
      const result = await tablePdf({
        heading: 'DELIVERY CHALLAN',
        metaLeft: [`From: ${body.querySelector('#from').value || '—'}`, `Deliver to: ${body.querySelector('#to').value || '—'}`],
        metaRight: [`No: ${body.querySelector('#docno').value || '—'}`, `Date: ${body.querySelector('#docdate').value || today()}`, `Vehicle: ${body.querySelector('#vehicle').value || '—'}`],
        columns: [
          { label: '#', x: MARGIN, max: 4 },
          { label: 'Description', x: MARGIN + 28, max: 42 },
          { label: 'Qty', x: 400, max: 10 },
          { label: 'Unit', x: 470, max: 10 }
        ],
        rows,
        totals: [`Lines: ${rows.length}`],
        note: 'Delivery challan for goods sent. Not a tax invoice.',
        filename: 'megaplan-delivery-challan.pdf'
      });
      setOut(body, `Saved delivery challan · ${rows.length} lines · ${result.pageCount} page(s)`);
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function packingSlipMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="order" placeholder="Order number" value="ORD-1001">
      <input class="field" id="to" placeholder="Ship to">
      <input class="field" id="docdate" placeholder="Date" value="${today()}">
    </div>
    <textarea id="tool-in" class="input-area" placeholder="Description | Qty | Weight">Carton A · mugs | 2 | 3.2 kg
Carton B · plates | 1 | 4.0 kg</textarea>
    <p class="note">Packing list with quantities. Prices are omitted on purpose.</p>
    <div class="button-row"><button class="btn primary" id="run">Make packing slip PDF</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
  body.querySelector('#run').onclick = async () => {
    try {
      const parsed = parseQtyRows(body.querySelector('#tool-in').value, { cols: 2, labels: ['Description', 'Qty', 'Weight'] });
      let qtyTotal = 0;
      const rows = parsed.map((p, i) => {
        const q = Number(p[1]);
        if (!Number.isFinite(q) || q < 0) throw Error(`Quantity must be a number: ${p.join(' | ')}`);
        qtyTotal += q;
        return [String(i + 1), p[0], String(q), p[2] || '—'];
      });
      const result = await tablePdf({
        heading: 'PACKING SLIP',
        metaLeft: [`Ship to: ${body.querySelector('#to').value || '—'}`],
        metaRight: [`Order: ${body.querySelector('#order').value || '—'}`, `Date: ${body.querySelector('#docdate').value || today()}`],
        columns: [
          { label: '#', x: MARGIN, max: 4 },
          { label: 'Description', x: MARGIN + 28, max: 40 },
          { label: 'Qty', x: 400, max: 8 },
          { label: 'Weight', x: 460, max: 12 }
        ],
        rows,
        totals: [`Total quantity: ${qtyTotal}`],
        note: 'Packing slip. Check contents before dispatch.',
        filename: 'megaplan-packing-slip.pdf'
      });
      setOut(body, `Saved packing slip · qty ${qtyTotal} · ${result.pageCount} page(s)`);
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function timesheetMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="employee" placeholder="Employee" value="Asha Nair">
      <input class="field" id="period" placeholder="Period" value="Week of ${today()}">
    </div>
    <textarea id="tool-in" class="input-area" placeholder="Date | Project | Hours | Notes">2026-12-21 | Project X | 8 | Design review
2026-12-22 | Project X | 7 | Build</textarea>
    <p class="note">Hours sheet. This is not a payslip.</p>
    <div class="button-row"><button class="btn primary" id="run">Make timesheet PDF</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
  body.querySelector('#run').onclick = async () => {
    try {
      const { rows, total } = parseTimesheet(body.querySelector('#tool-in').value);
      const result = await tablePdf({
        heading: 'TIMESHEET',
        metaLeft: [`Employee: ${body.querySelector('#employee').value || '—'}`, `Period: ${body.querySelector('#period').value || '—'}`],
        columns: [
          { label: 'Date', x: MARGIN, max: 12 },
          { label: 'Project', x: 130, max: 22 },
          { label: 'Hours', x: 320, max: 8 },
          { label: 'Notes', x: 380, max: 28 }
        ],
        rows: rows.map(r => [r.date, r.project, r.hours.toFixed(2), r.notes]),
        totals: [`Total hours: ${total.toFixed(2)}`],
        filename: 'megaplan-timesheet.pdf'
      });
      setOut(body, `Saved timesheet · ${total.toFixed(2)} hours · ${result.pageCount} page(s)`);
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function expenseReportMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="employee" placeholder="Employee" value="Asha Nair">
      <input class="field" id="period" placeholder="Period" value="December 2026">
      <input class="field" id="purpose" placeholder="Purpose" value="Client visit">
    </div>
    <textarea id="tool-in" class="input-area" placeholder="Date | Category | Description | Amount">2026-12-20 | Travel | Taxi to airport | 850
2026-12-21 | Lodging | Hotel | 4200</textarea>
    <p class="note">Educational expense list. Keep original receipts. Not accounting advice.</p>
    <div class="button-row"><button class="btn primary" id="run">Make expense report PDF</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
  body.querySelector('#run').onclick = async () => {
    try {
      const { rows, total } = parseExpenses(body.querySelector('#tool-in').value);
      const result = await tablePdf({
        heading: 'EXPENSE REPORT',
        metaLeft: [
          `Employee: ${body.querySelector('#employee').value || '—'}`,
          `Period: ${body.querySelector('#period').value || '—'}`,
          `Purpose: ${body.querySelector('#purpose').value || '—'}`
        ],
        columns: [
          { label: 'Date', x: MARGIN, max: 12 },
          { label: 'Category', x: 120, max: 12 },
          { label: 'Description', x: 210, max: 28 },
          { label: 'Amount', x: 470, max: 12 }
        ],
        rows: rows.map(r => [r.date, r.category, r.desc, bizMoney(r.amount)]),
        totals: [`Total: ${bizMoney(total)}`],
        note: 'Educational only — not advice. Attach receipts separately.',
        filename: 'megaplan-expense-report.pdf'
      });
      setOut(body, `Saved expense report · Total ${bizMoney(total)} · ${result.pageCount} page(s)`);
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function pettyCashMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="custodian" placeholder="Custodian" value="Front desk">
      <input class="num" id="opening" type="number" step="any" placeholder="Opening balance" value="2000">
      <input class="field" id="period" placeholder="Period" value="December 2026">
    </div>
    <textarea id="tool-in" class="input-area" placeholder="Date | Description | In | Out">2026-12-20 | Stationery | 0 | 250
2026-12-21 | Cash top-up | 1000 | 0</textarea>
    <p class="note">Running cash book. Educational only — not advice.</p>
    <div class="button-row"><button class="btn primary" id="run">Make petty cash PDF</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
  body.querySelector('#run').onclick = async () => {
    try {
      const book = parsePettyCash(body.querySelector('#tool-in').value, body.querySelector('#opening').value);
      const result = await tablePdf({
        heading: 'PETTY CASH SHEET',
        metaLeft: [`Custodian: ${body.querySelector('#custodian').value || '—'}`, `Period: ${body.querySelector('#period').value || '—'}`],
        metaRight: [`Opening: ${bizMoney(book.opening)}`],
        columns: [
          { label: 'Date', x: MARGIN, max: 12 },
          { label: 'Description', x: 120, max: 24 },
          { label: 'In', x: 320, max: 10 },
          { label: 'Out', x: 390, max: 10 },
          { label: 'Balance', x: 460, max: 12 }
        ],
        rows: book.rows.map(r => [r.date, r.desc, bizMoney(r.inn), bizMoney(r.out), bizMoney(r.balance)]),
        totals: [`Closing balance: ${bizMoney(book.closing)}`],
        note: 'Educational only — not advice.',
        filename: 'megaplan-petty-cash.pdf'
      });
      setOut(body, `Saved petty cash sheet · Closing ${bizMoney(book.closing)}`);
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function inventoryMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="store" placeholder="Store / warehouse" value="Main store">
      <input class="field" id="docdate" placeholder="Count date" value="${today()}">
    </div>
    <textarea id="tool-in" class="input-area" placeholder="SKU | Item | Qty | Unit | Reorder">MUG-01 | Ceramic mug | 120 | pcs | 20
PLT-02 | Dinner plate | 8 | pcs | 12</textarea>
    <p class="note">Stock list. Rows at or below reorder level are marked LOW.</p>
    <div class="button-row"><button class="btn primary" id="run">Make inventory PDF</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
  body.querySelector('#run').onclick = async () => {
    try {
      const items = parseInventory(body.querySelector('#tool-in').value);
      const low = items.filter(i => i.low).length;
      const result = await tablePdf({
        heading: 'INVENTORY SHEET',
        metaLeft: [`Store: ${body.querySelector('#store').value || '—'}`, `Count date: ${body.querySelector('#docdate').value || today()}`],
        columns: [
          { label: 'SKU', x: MARGIN, max: 12 },
          { label: 'Item', x: 130, max: 22 },
          { label: 'Qty', x: 320, max: 8 },
          { label: 'Unit', x: 370, max: 8 },
          { label: 'Reorder', x: 420, max: 8 },
          { label: 'Flag', x: 490, max: 6 }
        ],
        rows: items.map(i => [i.sku, i.item, String(i.qty), i.unit, String(i.reorder), i.low ? 'LOW' : '']),
        totals: [`SKUs: ${items.length} · Low stock: ${low}`],
        filename: 'megaplan-inventory.pdf'
      });
      setOut(body, `Saved inventory sheet · ${items.length} SKUs · ${low} low`);
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function labelMakerMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="num" id="copies" type="number" min="1" max="40" value="1" placeholder="Copies of each line">
    </div>
    <textarea id="tool-in" class="input-area" placeholder="One label per line: Title | Line 2 | Line 3">Rice 5kg | Batch 12 | MRP 450
Dal 1kg | Batch 08 | MRP 120</textarea>
    <p class="note">Each label is 4″ × 2″. Print at actual size. Not a shipping label.</p>
    <div class="button-row"><button class="btn primary" id="run">Make labels PDF</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
  body.querySelector('#run').onclick = async () => {
    try {
      const copies = Math.min(40, Math.max(1, Number(body.querySelector('#copies').value) || 1));
      const labels = [];
      for (const row of lines(body.querySelector('#tool-in').value)) {
        const parts = splitPipes(row);
        for (let i = 0; i < copies; i++) labels.push(parts);
      }
      if (!labels.length) throw Error('Add at least one label line.');
      const { doc, font, bold, ink, muted } = await pdfDoc();
      labels.forEach((parts, idx) => {
        const page = doc.addPage(LABEL);
        page.drawText((parts[0] || 'Label').slice(0, 28), { x: 16, y: 108, size: 14, font: bold, color: ink });
        if (parts[1]) page.drawText(parts[1].slice(0, 36), { x: 16, y: 86, size: 10, font, color: ink });
        if (parts[2]) page.drawText(parts[2].slice(0, 36), { x: 16, y: 70, size: 10, font, color: muted });
        page.drawText(`MegaPLAN · ${idx + 1}/${labels.length}`, { x: 16, y: 16, size: 8, font, color: muted });
      });
      const result = await savePdf(doc, 'megaplan-labels.pdf');
      setOut(body, `Saved ${labels.length} label(s) · ${result.pageCount} page(s) · 4×2 in`);
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function letterheadMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="company" placeholder="Company" value="Acme Pvt Ltd">
      <input class="field" id="tag" placeholder="Tag line">
    </div>
    <div class="field-row">
      <input class="field" id="addr" placeholder="Address" value="12 MG Road, Kochi 682001">
      <input class="field" id="phone" placeholder="Phone">
      <input class="field" id="email" placeholder="Email">
    </div>
    <textarea id="tool-in" class="input-area" placeholder="Letter body">Dear Sir,

Thank you for your order. We will dispatch it this week.

Regards
Acme Pvt Ltd</textarea>
    <p class="note">A4 letter with a simple header. Not a branded print template.</p>
    <div class="button-row"><button class="btn primary" id="run">Make letterhead PDF</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
  body.querySelector('#run').onclick = async () => {
    try {
      const company = need(body.querySelector('#company').value, 'Enter a company name.');
      const bodyText = need(body.querySelector('#tool-in').value, 'Enter the letter body.');
      const { doc, font, bold, ink, muted, line } = await pdfDoc();
      const page = doc.addPage(A4);
      page.drawRectangle({ x: 0, y: A4[1] - 18, width: A4[0], height: 18, color: line });
      page.drawText(company.slice(0, 50), { x: MARGIN, y: A4[1] - 56, size: 18, font: bold, color: ink });
      let y = A4[1] - 74;
      const tag = body.querySelector('#tag').value.trim();
      if (tag) { page.drawText(tag.slice(0, 70), { x: MARGIN, y, size: 10, font, color: muted }); y -= 14; }
      const contact = [body.querySelector('#addr').value, body.querySelector('#phone').value, body.querySelector('#email').value]
        .map(s => s.trim()).filter(Boolean).join(' · ');
      if (contact) { page.drawText(contact.slice(0, 90), { x: MARGIN, y, size: 9, font, color: muted }); y -= 12; }
      page.drawLine({ start: { x: MARGIN, y }, end: { x: A4[0] - MARGIN, y }, thickness: 1, color: line });
      y -= 28;
      page.drawText(today(), { x: MARGIN, y, size: 10, font, color: muted });
      y -= 24;
      for (const para of bodyText.split(/\n/)) {
        const wrapped = para.trim() ? wrapText(para, font, 11, A4[0] - MARGIN * 2) : [''];
        for (const w of wrapped) {
          page.drawText(w, { x: MARGIN, y, size: 11, font, color: ink });
          y -= 15;
        }
      }
      drawFooter(page, font, muted, 1);
      await savePdf(doc, 'megaplan-letterhead.pdf');
      setOut(body, 'Saved letterhead PDF');
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function proposalMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="from" placeholder="From" value="Example Studio">
      <input class="field" id="client" placeholder="Client">
      <input class="field" id="title" placeholder="Proposal title" value="Website refresh">
    </div>
    <textarea id="overview" class="input-area" placeholder="Overview" style="min-height:70px">We will redesign the marketing site and hand over a static build.</textarea>
    <textarea id="scope" class="input-area" placeholder="Scope — one item per line" style="min-height:70px;margin-top:8px">Discovery workshop
Homepage and 4 inner pages
Launch checklist</textarea>
    <div class="field-row" style="margin-top:8px">
      <input class="field" id="timeline" placeholder="Timeline" value="4 weeks">
      <input class="field" id="price" placeholder="Price" value="INR 1,30,000">
    </div>
    <p class="note">Simple proposal PDF. Check figures before you send it.</p>
    <div class="button-row"><button class="btn primary" id="run">Make proposal PDF</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
  body.querySelector('#run').onclick = async () => {
    try {
      const title = need(body.querySelector('#title').value, 'Enter a proposal title.');
      const scope = lines(body.querySelector('#scope').value);
      if (!scope.length) throw Error('Add at least one scope item.');
      const result = await prosePdf({
        heading: 'PROPOSAL',
        meta: [
          title,
          `From: ${body.querySelector('#from').value || '—'}`,
          `Client: ${body.querySelector('#client').value || '—'}`,
          `Date: ${today()}`
        ],
        blocks: [
          { title: 'Overview', lines: [body.querySelector('#overview').value.trim() || '—'] },
          { title: 'Scope', lines: scope.map((s, i) => `${i + 1}. ${s}`) },
          { title: 'Timeline', lines: [body.querySelector('#timeline').value.trim() || '—'] },
          { title: 'Price', lines: [body.querySelector('#price').value.trim() || '—'] }
        ],
        note: 'Draft proposal. Confirm scope and price before sending.',
        filename: 'megaplan-proposal.pdf'
      });
      setOut(body, `Saved proposal · ${result.pageCount} page(s)`);
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function minutesMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="meeting" placeholder="Meeting" value="Weekly ops">
      <input class="field" id="docdate" placeholder="Date" value="${today()}">
      <input class="field" id="chair" placeholder="Chair">
    </div>
    <textarea id="attend" class="input-area" placeholder="Attendees, one per line" style="min-height:70px">Asha Nair
Ravi Menon</textarea>
    <textarea id="tool-in" class="input-area" placeholder="Discussion notes, one point per line" style="margin-top:8px">Approved December budget
Launch slips by two days</textarea>
    <textarea id="actions" class="input-area" placeholder="Action | Owner | Due" style="min-height:70px;margin-top:8px">Send report | Ravi | 2026-12-30</textarea>
    <div class="button-row"><button class="btn primary" id="run">Make minutes PDF</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
  body.querySelector('#run').onclick = async () => {
    try {
      const notes = lines(body.querySelector('#tool-in').value);
      if (!notes.length) throw Error('Add at least one discussion note.');
      const attendees = lines(body.querySelector('#attend').value);
      const actions = lines(body.querySelector('#actions').value).map(row => {
        const [action, owner, due] = splitPipes(row);
        return `${action}${owner ? ' — ' + owner : ''}${due ? ' · due ' + due : ''}`;
      });
      const result = await prosePdf({
        heading: 'MEETING MINUTES',
        meta: [
          body.querySelector('#meeting').value || 'Meeting',
          `Date: ${body.querySelector('#docdate').value || today()}`,
          `Chair: ${body.querySelector('#chair').value || '—'}`
        ],
        blocks: [
          { title: 'Attendees', lines: attendees.length ? attendees : ['—'] },
          { title: 'Notes', lines: notes.map((n, i) => `${i + 1}. ${n}`) },
          { title: 'Action items', lines: actions.length ? actions : ['—'] }
        ],
        filename: 'megaplan-meeting-minutes.pdf'
      });
      setOut(body, `Saved minutes · ${notes.length} notes · ${result.pageCount} page(s)`);
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function agendaMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="meeting" placeholder="Meeting" value="Weekly ops">
      <input class="field" id="docdate" placeholder="Date" value="${today()}">
      <input class="field" id="place" placeholder="Place / link">
    </div>
    <textarea id="tool-in" class="input-area" placeholder="Item | Minutes | Owner">Intro | 5 | Asha
Budget review | 20 | Ravi
Next steps | 10 | Asha</textarea>
    <p class="note">Agenda with planned minutes. Total time is summed from the rows.</p>
    <div class="button-row"><button class="btn primary" id="run">Make agenda PDF</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
  body.querySelector('#run').onclick = async () => {
    try {
      let total = 0;
      const rows = [];
      for (const row of lines(body.querySelector('#tool-in').value)) {
        const parts = splitPipes(row);
        let item, mins, owner;
        if (parts.length >= 2 && Number.isFinite(Number(parts[1]))) {
          [item, mins, owner] = parts;
        } else {
          // Plain agenda line → default 10 minutes
          item = parts[0] || row;
          mins = '10';
          owner = parts[1] || '—';
        }
        const m = Number(mins);
        if (!item || !Number.isFinite(m) || m < 0) throw Error(`Use Item | Minutes | Owner (or a plain item line): ${row}`);
        total += m;
        rows.push([String(rows.length + 1), item, String(m), owner || '—']);
      }
      if (!rows.length) throw Error('Add at least one agenda item.');
      const result = await tablePdf({
        heading: 'MEETING AGENDA',
        metaLeft: [body.querySelector('#meeting').value || 'Meeting', `Place: ${body.querySelector('#place').value || '—'}`],
        metaRight: [`Date: ${body.querySelector('#docdate').value || today()}`],
        columns: [
          { label: '#', x: MARGIN, max: 4 },
          { label: 'Item', x: MARGIN + 28, max: 36 },
          { label: 'Min', x: 400, max: 6 },
          { label: 'Owner', x: 450, max: 16 }
        ],
        rows,
        totals: [`Planned time: ${total} minutes`],
        filename: 'megaplan-meeting-agenda.pdf'
      });
      setOut(body, `Saved agenda · ${total} minutes · ${result.pageCount} page(s)`);
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

/* ——— mounts: calculators and utilities ——— */

function breakEvenMount(root, tool) {
  const body = mountShell(root, tool, calcForm(['Fixed costs', 'Selling price / unit', 'Variable cost / unit', 'Units sold (optional)'])
    .replace('>Calculate</button>', '>Calculate break-even</button>')
    + `<p class="note">Dashboard figures: contribution, break-even units and revenue, optional margin of safety. Educational only — not advice.</p>`);
  body.querySelector('#run').onclick = () => {
    try {
      const [fixed, price, variable, sold] = nums(body, 4);
      setOut(body, breakEvenDashboard({ fixed, price, variable, sold }).text);
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function skuMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="prefix" placeholder="Prefix" value="MP">
      <input class="field" id="name" placeholder="Product name" value="Blue Cotton T-Shirt">
      <input class="field" id="variant" placeholder="Variant" value="Large">
    </div>
    <div class="field-row">
      <input class="num" id="seq" type="number" min="1" value="1" placeholder="Start number">
      <input class="num" id="count" type="number" min="1" max="50" value="1" placeholder="How many">
    </div>
    <p class="note">Builds PREFIX-NAME-VARIANT-001 from the fields. Letters and digits only.</p>
    <div class="button-row">
      <button class="btn primary" id="run">Generate SKUs</button>
      <button class="btn secondary" id="copy">Copy result</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
  body.querySelector('#copy').onclick = async () => {
    await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
    toast('Copied');
  };
  body.querySelector('#run').onclick = () => {
    try {
      const count = Math.min(50, Math.max(1, Number(body.querySelector('#count').value) || 1));
      const start = Math.max(1, Number(body.querySelector('#seq').value) || 1);
      const out = [];
      for (let i = 0; i < count; i++) {
        out.push(buildSku({
          prefix: body.querySelector('#prefix').value,
          name: body.querySelector('#name').value,
          variant: body.querySelector('#variant').value,
          seq: start + i
        }));
      }
      setOut(body, out.join('\n'));
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function invoiceNumberMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="prefix" placeholder="Prefix" value="INV">
      <input class="num" id="start" type="number" min="1" value="1" placeholder="Start">
      <input class="num" id="count" type="number" min="1" max="200" value="5" placeholder="Count">
    </div>
    <label class="field-label" style="display:flex;align-items:center;gap:8px;min-height:var(--tap)">
      <input type="checkbox" id="dated" checked> Include today's date
    </label>
    <p class="note">Sequential numbers such as INV-YYYYMMDD-0001. Not a tax invoice series by itself.</p>
    <div class="button-row">
      <button class="btn primary" id="run">Generate invoice numbers</button>
      <button class="btn secondary" id="copy">Copy result</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
  body.querySelector('#copy').onclick = async () => {
    await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
    toast('Copied');
  };
  body.querySelector('#run').onclick = () => {
    try {
      const list = buildInvoiceNumbers({
        prefix: body.querySelector('#prefix').value,
        start: body.querySelector('#start').value,
        count: body.querySelector('#count').value,
        dated: body.querySelector('#dated').checked
      });
      setOut(body, list.join('\n'));
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function signatureMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="name" placeholder="Name" value="Asha Nair">
      <input class="field" id="role" placeholder="Role" value="Product Lead">
      <input class="field" id="company" placeholder="Company" value="MegaPLAN">
    </div>
    <div class="field-row">
      <input class="field" id="phone" placeholder="Phone">
      <input class="field" id="email" placeholder="Email" value="asha@example.com">
      <input class="field" id="web" placeholder="Website">
    </div>
    <input class="field" id="extra" placeholder="Optional extra line" style="margin-top:8px">
    <p class="note">Plain text and HTML. Paste the HTML into a mail client that accepts it.</p>
    <div class="button-row">
      <button class="btn primary" id="run">Make signature</button>
      <button class="btn secondary" id="copy">Copy result</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
  body.querySelector('#copy').onclick = async () => {
    await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
    toast('Copied');
  };
  body.querySelector('#run').onclick = () => {
    try {
      const sig = buildSignature({
        name: body.querySelector('#name').value,
        role: body.querySelector('#role').value,
        company: body.querySelector('#company').value,
        phone: body.querySelector('#phone').value,
        email: body.querySelector('#email').value,
        web: body.querySelector('#web').value,
        extra: body.querySelector('#extra').value
      });
      setOut(body, `${sig.plain}\n\n--- HTML ---\n${sig.html}`);
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function qrCardMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="name" placeholder="Name" value="Asha Nair">
      <input class="field" id="role" placeholder="Role" value="Product Lead">
      <input class="field" id="company" placeholder="Company" value="MegaPLAN">
    </div>
    <div class="field-row">
      <input class="field" id="phone" placeholder="Phone">
      <input class="field" id="email" placeholder="Email" value="asha@example.com">
      <input class="field" id="web" placeholder="Website">
    </div>
    <p class="note">QR encodes a vCard 3.0 contact. Scanning it should offer to save the person, not a raw text dump.</p>
    <div class="button-row"><button class="btn primary" id="run">Make QR business card</button></div>
    <div class="preview-stage" id="preview" style="margin-top:12px"><span class="muted">Preview</span></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
  body.querySelector('#run').onclick = async () => {
    try {
      const vcard = buildVcard({
        name: body.querySelector('#name').value,
        role: body.querySelector('#role').value,
        company: body.querySelector('#company').value,
        phone: body.querySelector('#phone').value,
        email: body.querySelector('#email').value,
        web: body.querySelector('#web').value
      });
      const url = await qrDataUrl(vcard);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'megaplan-qr-business-card.png';
      a.click();
      const img = document.createElement('img');
      img.src = url;
      img.alt = 'QR business card';
      img.style.maxWidth = '240px';
      const stage = body.querySelector('#preview');
      stage.innerHTML = '';
      stage.appendChild(img);
      setOut(body, `Saved QR PNG\n\n${vcard}`);
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function utmMount(root, tool) {
  const body = mountShell(root, tool, `
    <input class="field" id="url" placeholder="Destination URL" value="https://example.com/page">
    <div class="field-row" style="margin-top:8px">
      <input class="field" id="src" placeholder="utm_source" value="newsletter">
      <input class="field" id="med" placeholder="utm_medium" value="email">
      <input class="field" id="camp" placeholder="utm_campaign" value="spring_sale">
    </div>
    <div class="field-row">
      <input class="field" id="term" placeholder="utm_term (optional)">
      <input class="field" id="content" placeholder="utm_content (optional)">
    </div>
    <p class="note">Adds UTM query values. Missing https:// is filled in. Empty optional fields are left off.</p>
    <div class="button-row">
      <button class="btn primary" id="run">Build UTM URL</button>
      <button class="btn secondary" id="copy">Copy result</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
  body.querySelector('#copy').onclick = async () => {
    await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
    toast('Copied');
  };
  body.querySelector('#run').onclick = () => {
    try {
      setOut(body, buildUtmUrl(body.querySelector('#url').value, {
        source: body.querySelector('#src').value,
        medium: body.querySelector('#med').value,
        campaign: body.querySelector('#camp').value,
        term: body.querySelector('#term').value,
        content: body.querySelector('#content').value
      }));
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

/**
 * @param {Record<string, Function>} handlers
 */
function registerBusinessDocs(handlers) {
  handlers['Delivery Challan'] = deliveryChallanMount;
  handlers['Packing Slip'] = packingSlipMount;
  handlers['Timesheet Maker'] = timesheetMount;
  handlers['Expense Report'] = expenseReportMount;
  handlers['Petty Cash Sheet'] = pettyCashMount;
  handlers['Inventory Sheet'] = inventoryMount;
  handlers['Label Maker'] = labelMakerMount;
  handlers['Letterhead Maker'] = letterheadMount;
  handlers['Proposal Maker'] = proposalMount;
  handlers['Meeting Minutes Maker'] = minutesMount;
  handlers['Meeting Agenda Maker'] = agendaMount;
  handlers['Break Even Dashboard'] = breakEvenMount;
  handlers['SKU Generator'] = skuMount;
  handlers['Invoice Number Generator'] = invoiceNumberMount;
  handlers['Email Signature Maker'] = signatureMount;
  handlers['QR Business Card'] = qrCardMount;
  handlers['UTM Builder'] = utmMount;
}


/* ========== Finance + India ========== */

const EDU = 'Educational only — not advice.';

function money(n, digits = 2) {
  const x = Number(n);
  if (!Number.isFinite(x)) return '—';
  return x.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function needFinite(values, labels) {
  values.forEach((v, i) => {
    if (!Number.isFinite(v)) throw Error(`Enter ${labels[i] || 'a number'}.`);
  });
}

function noteHtml(text) {
  return `<p class="note">${esc(text)}</p>`;
}

function wireText(body, fn) {
  kit.wireLiveStats(body);
  body.querySelector('#copy').onclick = async () => {
    await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
    toast('Copied');
  };
  body.querySelector('#download-out')?.addEventListener('click', () => {
    downloadText(body.querySelector('#tool-out').textContent || '', 'megaplan-result.txt');
  });
  body.querySelector('#run').onclick = async () => {
    try {
      setOut(body, await fn(body.querySelector('#tool-in').value, body));
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

function mountText(root, tool, fn, extra = '', runLabel = 'Run') {
  const body = mountShell(root, tool, textForm(extra) + noteHtml(EDU));
  const btn = body.querySelector('#run');
  if (btn) btn.textContent = runLabel;
  wireText(body, fn);
  return body;
}

function mountCalc(root, tool, fields, fn, runLabel = 'Calculate') {
  const body = mountShell(root, tool, calcForm(fields) + noteHtml(EDU));
  const btn = body.querySelector('#run');
  if (btn) btn.textContent = runLabel;
  body.querySelector('#run').onclick = () => {
    try {
      setOut(body, fn(...nums(body, fields.length), body));
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
  return body;
}

function parsePipeRows(text, minCols, hint) {
  const rows = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split('|').map(s => s.trim());
    if (parts.length < minCols || parts.some((p, i) => i < minCols && !p)) {
      throw Error(hint);
    }
    rows.push(parts);
  }
  if (!rows.length) throw Error(hint);
  return rows;
}

/* ——— Finance helpers ——— */

export function amortizationSchedule(principal, annualPct, months) {
  const p = Number(principal);
  const r = Number(annualPct);
  const n = Math.round(Number(months));
  if (!(p > 0)) throw Error('Enter a principal greater than 0.');
  if (!Number.isFinite(r) || r < 0) throw Error('Enter a yearly rate of 0 or more.');
  if (!(n >= 1) || n > 600) throw Error('Enter a term from 1 to 600 months.');
  const m = r / 1200;
  const emi = m ? p * m * Math.pow(1 + m, n) / (Math.pow(1 + m, n) - 1) : p / n;
  const rows = [];
  let bal = p;
  let interestTotal = 0;
  for (let i = 1; i <= n; i++) {
    const interest = m ? bal * m : 0;
    let prin = emi - interest;
    if (i === n || prin > bal) prin = bal;
    const pay = prin + interest;
    bal = Math.max(0, bal - prin);
    interestTotal += interest;
    rows.push({ month: i, payment: pay, interest, principal: prin, balance: bal });
  }
  return { emi, months: n, principal: p, interestTotal, totalPaid: p + interestTotal, rows };
}

export function formatAmortization(s) {
  const lines = [
    `Monthly payment: ${money(s.emi)}`,
    `Months: ${s.months}`,
    `Total paid: ${money(s.totalPaid)}`,
    `Total interest: ${money(s.interestTotal)}`,
    '',
    'Month | Payment | Interest | Principal | Balance'
  ];
  for (const r of s.rows) {
    lines.push(`${r.month} | ${money(r.payment)} | ${money(r.interest)} | ${money(r.principal)} | ${money(r.balance)}`);
  }
  lines.push('', EDU);
  return lines.join('\n');
}

export function budgetSheet(text) {
  const rows = parsePipeRows(text, 2, 'Use category | amount | income or expense. Example: Salary | 50000 | income');
  let income = 0, expense = 0;
  const lines = ['Category | Amount | Kind'];
  for (const [cat, amtRaw, kindRaw] of rows) {
    const amt = Number(String(amtRaw).replace(/,/g, ''));
    if (!Number.isFinite(amt)) throw Error(`Amount for “${cat}” is not a number.`);
    const kind = String(kindRaw || 'expense').toLowerCase().startsWith('i') ? 'income' : 'expense';
    if (kind === 'income') income += amt; else expense += amt;
    lines.push(`${cat} | ${money(amt)} | ${kind}`);
  }
  const net = income - expense;
  lines.push(
    '',
    `Income: ${money(income)}`,
    `Expenses: ${money(expense)}`,
    `Surplus / shortfall: ${money(net)}`,
    net >= 0 ? 'Income covers the listed expenses.' : 'Expenses are higher than income.',
    '',
    EDU
  );
  return lines.join('\n');
}

function parseDebts(text, mode) {
  const hint = mode === 'avalanche'
    ? 'Use name | balance | APR % | min payment (min optional). Example: Card A | 2000 | 22 | 80'
    : 'Use name | balance | min payment | APR % (APR optional). Example: Card A | 2000 | 80 | 22';
  const rows = parsePipeRows(text, 3, hint);
  return rows.map(([name, a, b, c]) => {
    if (mode === 'avalanche') {
      const balance = Number(String(a).replace(/,/g, ''));
      const apr = Number(String(b).replace(/,/g, ''));
      const min = c == null || c === '' ? 0 : Number(String(c).replace(/,/g, ''));
      if (![balance, apr, min].every(Number.isFinite) || balance < 0 || apr < 0 || min < 0) {
        throw Error(`Check numbers for “${name}”.`);
      }
      return { name, balance, apr, min };
    }
    const balance = Number(String(a).replace(/,/g, ''));
    const min = Number(String(b).replace(/,/g, ''));
    const apr = c == null || c === '' ? 0 : Number(String(c).replace(/,/g, ''));
    if (![balance, min, apr].every(Number.isFinite) || balance < 0 || min < 0 || apr < 0) {
      throw Error(`Check numbers for “${name}”.`);
    }
    return { name, balance, min, apr };
  });
}

export function debtPlan(text, mode) {
  const debts = parseDebts(text, mode);
  const ordered = debts.slice().sort((x, y) => {
    if (mode === 'avalanche') return y.apr - x.apr || x.balance - y.balance;
    return x.balance - y.balance || y.apr - x.apr;
  });
  const totalBal = debts.reduce((s, d) => s + d.balance, 0);
  const totalMin = debts.reduce((s, d) => s + d.min, 0);
  const lines = [
    mode === 'avalanche'
      ? 'Avalanche order: highest APR first. Pay minimums on every debt, then extra to #1.'
      : 'Snowball order: smallest balance first. Pay minimums on every debt, then extra to #1.',
    '',
    'Order | Name | Balance | Min payment | APR %'
  ];
  ordered.forEach((d, i) => {
    lines.push(`${i + 1} | ${d.name} | ${money(d.balance)} | ${money(d.min)} | ${d.apr}`);
  });
  lines.push(
    '',
    `Debts: ${debts.length}`,
    `Total balance: ${money(totalBal)}`,
    `Total minimums: ${money(totalMin)}`,
    `First extra target: ${ordered[0].name}`,
    '',
    EDU
  );
  return lines.join('\n');
}

export function netWorthReport(text) {
  const rows = parsePipeRows(text, 2, 'Use name | amount | asset or liability. Example: Cash | 5000 | asset');
  let assets = 0, liabilities = 0;
  const lines = ['Item | Amount | Kind'];
  for (const [name, amtRaw, kindRaw] of rows) {
    const amt = Number(String(amtRaw).replace(/,/g, ''));
    if (!Number.isFinite(amt)) throw Error(`Amount for “${name}” is not a number.`);
    const kind = String(kindRaw || 'asset').toLowerCase().startsWith('l') ? 'liability' : 'asset';
    if (kind === 'liability') liabilities += amt; else assets += amt;
    lines.push(`${name} | ${money(amt)} | ${kind}`);
  }
  lines.push(
    '',
    `Assets: ${money(assets)}`,
    `Liabilities: ${money(liabilities)}`,
    `Net worth: ${money(assets - liabilities)}`,
    '',
    EDU
  );
  return lines.join('\n');
}

export async function convertCurrency(amount, from, to, fetchImpl = fetch) {
  const amt = Number(amount);
  const fr = String(from || '').trim().toUpperCase();
  const dest = String(to || '').trim().toUpperCase();
  if (!(amt >= 0) || !Number.isFinite(amt)) throw Error('Enter an amount of 0 or more.');
  if (!/^[A-Z]{3}$/.test(fr) || !/^[A-Z]{3}$/.test(dest)) throw Error('Use 3-letter codes such as USD, EUR, INR.');
  if (fr === dest) {
    return { amount: amt, from: fr, to: dest, rate: 1, converted: amt, date: 'same currency' };
  }
  const url = `https://api.frankfurter.dev/v1/latest?from=${encodeURIComponent(fr)}&to=${encodeURIComponent(dest)}`;
  const res = await fetchImpl(url);
  if (!res.ok) throw Error('Rate lookup failed. Try again in a moment.');
  const j = await res.json();
  const rate = Number(j?.rates?.[dest]);
  if (!Number.isFinite(rate)) throw Error(`No public rate for ${fr} → ${dest}.`);
  return { amount: amt, from: fr, to: dest, rate, converted: amt * rate, date: j.date || '' };
}

function mountCurrency(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <label class="field-label">Amount<input id="n0" class="num" type="number" step="any" value="1"></label>
      <label class="field-label">From<input id="from" class="field" value="USD" maxlength="3"></label>
      <label class="field-label">To<input id="to" class="field" value="INR" maxlength="3"></label>
    </div>
    <div class="button-row"><button class="btn primary" id="run">Convert</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
    ${noteHtml('Uses the public frankfurter.app / ECB-based feed (api.frankfurter.dev). Not a bank quote. Educational only — not advice.')}
  `);
  body.querySelector('#run').onclick = async () => {
    try {
      setOut(body, 'Looking up rate…');
      const r = await convertCurrency(
        body.querySelector('#n0').value,
        body.querySelector('#from').value,
        body.querySelector('#to').value
      );
      setOut(body, [
        `${money(r.amount, 2)} ${r.from} = ${money(r.converted, 4)} ${r.to}`,
        `Rate: 1 ${r.from} = ${r.rate} ${r.to}`,
        `Date: ${r.date}`,
        EDU
      ].join('\n'));
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

/* ——— India helpers ——— */

export function maskAadhaar(text) {
  const src = String(text || '');
  if (!src.trim()) throw Error('Paste text that contains an Aadhaar number.');
  let found = 0;
  const masked = src.replace(/\b(\d{4})[\s-]?(\d{4})[\s-]?(\d{4})\b/g, (_, a, b, c) => {
    found += 1;
    return `XXXX XXXX ${c}`;
  });
  if (!found) throw Error('No 12-digit Aadhaar-like number found. Use 1234 5678 9012 or 123456789012.');
  return `${masked}\n\nMasked ${found} number${found === 1 ? '' : 's'}. Last 4 digits kept. ${EDU}`;
}

export function formatIndianDate(text) {
  const s = String(text || '').trim();
  if (!s) throw Error('Enter a date.');
  let y, m, d;
  let match = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) { y = +match[1]; m = +match[2]; d = +match[3]; }
  else {
    match = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
    if (!match) throw Error('Use DD/MM/YYYY, DD-MM-YYYY, or YYYY-MM-DD.');
    d = +match[1]; m = +match[2]; y = +match[3];
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw Error('That date is not valid.');
  }
  const dd = String(d).padStart(2, '0');
  const mm = String(m).padStart(2, '0');
  const long = dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return [`${dd}/${mm}/${y}`, long, 'Day/month/year as used in India.', EDU].join('\n');
}

export function lakhCroreConvert(amount, unit) {
  const n = Number(amount);
  if (!Number.isFinite(n)) throw Error('Enter an amount.');
  const u = String(unit || 'INR').toLowerCase();
  let inr = n;
  if (u === 'lakh' || u === 'lakhs') inr = n * 1e5;
  else if (u === 'crore' || u === 'crores') inr = n * 1e7;
  else if (u !== 'inr' && u !== 'rupee' && u !== 'rupees') throw Error('Unit must be INR, lakh, or crore.');
  return [
    `Rupees: ${money(inr)}`,
    `Lakhs: ${money(inr / 1e5, 4)}`,
    `Crores: ${money(inr / 1e7, 4)}`,
    `Indian grouping: ${inr.toLocaleString('en-IN')}`,
    EDU
  ].join('\n');
}

export function formatVehicleNumber(text) {
  const raw = String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!raw) throw Error('Enter a vehicle number.');
  let m = raw.match(/^(\d{2})BH(\d{4})([A-Z]{1,2})$/);
  if (m) return `${m[1]} BH ${m[2]} ${m[3]}\nBharat series format.\n${EDU}`;
  m = raw.match(/^([A-Z]{2})(\d{1,2})([A-Z]{1,3})(\d{1,4})$/);
  if (!m) throw Error('Use a state series like MH12AB1234 or a BH series like 22BH1234AA.');
  return `${m[1]} ${m[2]} ${m[3]} ${m[4]}\nState series format.\n${EDU}`;
}

export function formatPostOffice(text) {
  const src = String(text || '').trim();
  if (!src) throw Error('Paste a post office name or address.');
  const pinMatch = src.match(/\b(\d{6})\b/);
  const pin = pinMatch ? pinMatch[1] : '';
  let rest = src.replace(/\b\d{6}\b/, ' ').replace(/[,\n]+/g, '\n');
  const lines = rest.split(/\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!lines.length && !pin) throw Error('Paste a post office name or address.');
  const pretty = lines.map((line, i) => {
    if (i === lines.length - 1 && /^[A-Za-z .]+$/.test(line) && line.split(' ').length <= 3) {
      return line.toUpperCase();
    }
    return line.replace(/\w\S*/g, w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  });
  if (pin) pretty.push(`PIN ${pin}`);
  return [
    pretty.join('\n'),
    '',
    pin ? 'PIN kept as 6 digits.' : 'No 6-digit PIN found. Add one if you have it.',
    'Formats the text you paste. Does not look up a live post-office directory.',
    EDU
  ].join('\n');
}

export function upiPayload({ vpa, name, amount, note }) {
  const pa = String(vpa || '').trim();
  if (!/^[\w.\-]{2,256}@[A-Za-z]{2,64}$/.test(pa)) {
    throw Error('Enter a UPI ID like name@bank.');
  }
  const pn = String(name || '').trim() || 'Payee';
  const params = new URLSearchParams();
  params.set('pa', pa);
  params.set('pn', pn);
  params.set('cu', 'INR');
  const am = String(amount || '').trim();
  if (am) {
    const n = Number(am);
    if (!(n > 0)) throw Error('Amount must be greater than 0.');
    params.set('am', n.toFixed(2));
  }
  const tn = String(note || '').trim();
  if (tn) params.set('tn', tn.slice(0, 80));
  return `upi://pay?${params.toString()}`;
}

async function qrDataUrlFin(text) {
  const QR = (await import('https://cdn.jsdelivr.net/npm/qrcode@1.5.3/+esm')).default;
  return QR.toDataURL(text, { width: 320, margin: 1 });
}

function mountUpi(root, tool) {
  const body = mountShell(root, tool, textForm(`
    <div class="field-row" style="margin-top:8px">
      <input id="pn" class="field" placeholder="Payee name">
      <input id="am" class="num" placeholder="Amount INR (optional)">
      <input id="tn" class="field" placeholder="Note (optional)">
    </div>
  `) + noteHtml('Builds a UPI pay link and QR from the ID you type. Does not move money. Educational only — not advice.'));
  body.querySelector('#tool-in').placeholder = 'UPI ID, e.g. shop@upi';
  body.querySelector('#run').textContent = 'Build payload';
  wireText(body, async (s, b) => {
    const payload = upiPayload({
      vpa: s,
      name: b.querySelector('#pn').value,
      amount: b.querySelector('#am').value,
      note: b.querySelector('#tn').value
    });
    try {
      const url = await qrDataUrlFin(payload);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'megaplan-upi-qr.png';
      a.click();
      return `${payload}\n\nSaved megaplan-upi-qr.png\n${EDU}`;
    } catch {
      return `${payload}\n\nQR image could not be drawn in this browser. Copy the payload instead.\n${EDU}`;
    }
  });
}

export function esiBreakdown(gross) {
  const g = Number(gross);
  if (!Number.isFinite(g) || g < 0) throw Error('Enter monthly gross wages.');
  const ceiling = 21000;
  if (g > ceiling) {
    return [
      `Gross: ${money(g)}`,
      `ESI wage ceiling used here: ${money(ceiling)} / month`,
      'Above the usual ESI wage ceiling, contributions often do not apply.',
      'Confirm the current ceiling and coverage with ESIC.',
      EDU
    ].join('\n');
  }
  const emp = g * 0.0075;
  const er = g * 0.0325;
  return [
    `Gross: ${money(g)}`,
    `Employee 0.75%: ${money(emp)}`,
    `Employer 3.25%: ${money(er)}`,
    `Total: ${money(emp + er)}`,
    EDU
  ].join('\n');
}

export function pfBreakdown(basic, years, annualRatePct = 8.25) {
  const b = Number(basic);
  const y = Number(years);
  const rate = Number(annualRatePct);
  if (!(b > 0)) throw Error('Enter monthly basic pay.');
  if (!(y > 0) || y > 50) throw Error('Enter years of contribution (up to 50).');
  if (!Number.isFinite(rate) || rate < 0) throw Error('Enter an interest rate of 0 or more.');
  const employee = b * 0.12;
  const employer = b * 0.12;
  const epsWage = Math.min(b, 15000);
  const eps = epsWage * 0.0833;
  const epfEr = employer - eps;
  const monthlyToEpf = employee + epfEr;
  const months = Math.round(y * 12);
  const r = rate / 1200;
  let corpus = 0;
  for (let i = 0; i < months; i++) corpus = (corpus + monthlyToEpf) * (1 + r);
  return [
    `Monthly basic: ${money(b)}`,
    `Years: ${y} (${months} months)`,
    `Employee 12%: ${money(employee)} / month`,
    `Employer 12%: ${money(employer)} / month`,
    `EPS 8.33% of wage up to 15,000: ${money(eps)} / month`,
    `Employer share to EPF: ${money(epfEr)} / month`,
    `Monthly credit to EPF (employee + employer EPF): ${money(monthlyToEpf)}`,
    `Illustrative interest: ${rate}% a year, compounded monthly`,
    `Projected EPF corpus: ${money(corpus)}`,
    'EPS pension is not included in the corpus. Rates and wage caps change.',
    EDU
  ].join('\n');
}

export function gratuityAmount(salary, years, extraMonths = 0) {
  const s = Number(salary);
  let y = Number(years);
  const m = Number(extraMonths) || 0;
  if (!(s > 0)) throw Error('Enter last drawn salary (basic + DA).');
  if (!Number.isFinite(y) || y < 0) throw Error('Enter years of service.');
  if (m >= 6) y += 1;
  if (y < 5) {
    return [
      `Completed years counted: ${y}`,
      'Gratuity under the usual 5-year rule is not due yet.',
      EDU
    ].join('\n');
  }
  const raw = s * 15 / 26 * y;
  const cap = 2000000;
  const paid = Math.min(raw, cap);
  return [
    `Last drawn salary: ${money(s)}`,
    `Years counted: ${y}`,
    `15/26 × salary × years: ${money(raw)}`,
    raw > cap ? `Capped at ${money(cap)}` : 'Below the ₹20 lakh cap used here.',
    `Illustrative gratuity: ${money(paid)}`,
    EDU
  ].join('\n');
}

const PT_STATES = {
  Maharashtra: salary => {
    if (salary <= 7500) return { tax: 0, note: 'Maharashtra illustrative: nil up to ₹7,500.' };
    if (salary <= 10000) return { tax: 175, note: 'Maharashtra illustrative: ₹175 in this band.' };
    return { tax: 200, note: 'Maharashtra illustrative: ₹200 (₹300 often in February).' };
  },
  Karnataka: salary => salary < 25000
    ? { tax: 0, note: 'Karnataka illustrative: nil below ₹25,000.' }
    : { tax: 200, note: 'Karnataka illustrative: ₹200 at ₹25,000 and above.' },
  'West Bengal': salary => {
    if (salary <= 10000) return { tax: 0, note: 'West Bengal illustrative: nil up to ₹10,000.' };
    if (salary <= 15000) return { tax: 110, note: 'West Bengal illustrative: ₹110.' };
    if (salary <= 25000) return { tax: 130, note: 'West Bengal illustrative: ₹130.' };
    if (salary <= 40000) return { tax: 150, note: 'West Bengal illustrative: ₹150.' };
    return { tax: 200, note: 'West Bengal illustrative: ₹200.' };
  },
  'Tamil Nadu': salary => salary <= 21000
    ? { tax: 0, note: 'Tamil Nadu illustrative half-year slabs vary by local body; monthly equivalent shown as nil below ₹21,000.' }
    : { tax: 208, note: 'Tamil Nadu illustrative monthly equivalent about ₹208. Confirm the local-body slab.' },
  Telangana: salary => {
    if (salary <= 15000) return { tax: 0, note: 'Telangana illustrative: nil up to ₹15,000.' };
    if (salary <= 20000) return { tax: 150, note: 'Telangana illustrative: ₹150.' };
    return { tax: 200, note: 'Telangana illustrative: ₹200.' };
  },
  Gujarat: salary => salary <= 12000
    ? { tax: 0, note: 'Gujarat illustrative: nil up to ₹12,000.' }
    : { tax: 200, note: 'Gujarat illustrative: ₹200 above ₹12,000.' }
};

export function professionalTax(salary, state) {
  const s = Number(salary);
  if (!Number.isFinite(s) || s < 0) throw Error('Enter monthly salary.');
  const key = String(state || '').trim();
  const fn = PT_STATES[key];
  if (!fn) throw Error('Choose a state from the list.');
  const r = fn(s);
  return [
    `State: ${key}`,
    `Monthly salary: ${money(s)}`,
    `Illustrative professional tax: ${money(r.tax)}`,
    r.note,
    'Slabs change. Confirm with the state notification.',
    EDU
  ].join('\n');
}

function mountProfessionalTax(root, tool) {
  const opts = Object.keys(PT_STATES).map(s => `<option>${esc(s)}</option>`).join('');
  const body = mountShell(root, tool, `
    <div class="field-row">
      <label class="field-label">Monthly salary<input id="n0" class="num" type="number" step="any"></label>
      <label class="field-label">State<select id="state" class="sel">${opts}</select></label>
    </div>
    <div class="button-row"><button class="btn primary" id="run">Estimate tax</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
    ${noteHtml(EDU)}
  `);
  body.querySelector('#run').onclick = () => {
    try {
      setOut(body, professionalTax(Number(body.querySelector('#n0').value), body.querySelector('#state').value));
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

export function newRegimeTax(income, { standardDeduction = true } = {}) {
  const gross = Number(income);
  if (!Number.isFinite(gross) || gross < 0) throw Error('Enter taxable income or salary.');
  const sd = standardDeduction ? 75000 : 0;
  const taxable = Math.max(0, gross - sd);
  const slabs = [
    [400000, 0], [400000, 0.05], [400000, 0.10], [400000, 0.15],
    [400000, 0.20], [400000, 0.25], [Infinity, 0.30]
  ];
  let rest = taxable, tax = 0;
  const lines = [];
  let floor = 0;
  for (const [width, rate] of slabs) {
    const take = Math.min(rest, width);
    const slice = take * rate;
    if (take > 0) lines.push(`${money(floor)}–${width === Infinity ? 'above' : money(floor + width)} @ ${rate * 100}%: ${money(slice)}`);
    tax += slice;
    rest -= take;
    floor += width === Infinity ? 0 : width;
    if (rest <= 0) break;
  }
  let rebate = 0;
  if (taxable <= 1200000) rebate = tax;
  else if (taxable > 1200000) {
    const excess = taxable - 1200000;
    if (tax > excess) rebate = tax - excess;
  }
  const afterRebate = Math.max(0, tax - rebate);
  const cess = afterRebate * 0.04;
  return [
    `Income entered: ${money(gross)}`,
    standardDeduction ? `Standard deduction used: ${money(sd)}` : 'Standard deduction not applied.',
    `Taxable: ${money(taxable)}`,
    ...lines,
    `Tax before rebate: ${money(tax)}`,
    `Rebate / marginal relief: ${money(rebate)}`,
    `Tax after rebate: ${money(afterRebate)}`,
    `Health and education cess 4%: ${money(cess)}`,
    `Illustrative new-regime total: ${money(afterRebate + cess)}`,
    'Uses FY 2025-26 style new-regime slabs. Old regime, surcharge, and other deductions are not applied.',
    EDU
  ].join('\n');
}

function mountIndianTax(root, tool) {
  const body = mountShell(root, tool, calcForm(['Income']) + `
    <label class="field-label" style="margin-top:8px;display:flex;align-items:center;gap:8px;min-height:var(--tap)">
      <input type="checkbox" id="sd" checked> Apply ₹75,000 standard deduction
    </label>
    ${noteHtml(EDU)}
  `);
  body.querySelector('#run').onclick = () => {
    try {
      const [income] = nums(body, 1);
      setOut(body, newRegimeTax(income, { standardDeduction: body.querySelector('#sd').checked }));
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

export function indianSalaryBreakup({ ctc, basicMonthly, otherDeductions = 0 }) {
  const annual = Number(ctc);
  let basic = Number(basicMonthly);
  const other = Number(otherDeductions) || 0;
  if (!(annual > 0)) throw Error('Enter annual CTC.');
  const monthlyCtc = annual / 12;
  if (!(basic > 0)) basic = monthlyCtc * 0.4;
  const pf = basic * 0.12;
  const esi = monthlyCtc <= 21000 ? monthlyCtc * 0.0075 : 0;
  const taxAnnual = (() => {
    const taxable = Math.max(0, annual - 75000);
    // reuse slab math without formatting
    const slabs = [[400000, 0], [400000, 0.05], [400000, 0.10], [400000, 0.15], [400000, 0.20], [400000, 0.25], [Infinity, 0.30]];
    let rest = taxable, tax = 0;
    for (const [w, r] of slabs) { const take = Math.min(rest, w); tax += take * r; rest -= take; if (rest <= 0) break; }
    let rebate = 0;
    if (taxable <= 1200000) rebate = tax;
    else if (tax > taxable - 1200000) rebate = tax - (taxable - 1200000);
    return Math.max(0, tax - rebate) * 1.04;
  })();
  const taxMonthly = taxAnnual / 12;
  const net = monthlyCtc - pf - esi - taxMonthly - other;
  return [
    `Annual CTC: ${money(annual)}`,
    `Monthly CTC: ${money(monthlyCtc)}`,
    `Basic used: ${money(basic)}${Number(basicMonthly) > 0 ? '' : ' (40% of monthly CTC assumed)'}`,
    `Employee PF 12%: ${money(pf)}`,
    `Employee ESI: ${money(esi)}${esi ? '' : ' (gross above usual ESI ceiling)'}`,
    `Illustrative monthly tax: ${money(taxMonthly)}`,
    `Other deductions: ${money(other)}`,
    `Illustrative monthly take-home: ${money(net)}`,
    EDU
  ].join('\n');
}

function zoneOffsetMs(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(date);
  const map = Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
  const hour = map.hour === '24' ? '00' : map.hour;
  const asUtc = Date.UTC(+map.year, +map.month - 1, +map.day, +hour, +map.minute, +map.second);
  return asUtc - date.getTime();
}

export function zonedLocalToUtc(local, timeZone) {
  const m = String(local).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) throw Error('Choose a date and time.');
  const utcGuess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0);
  let instant = utcGuess;
  for (let i = 0; i < 3; i++) {
    const off = zoneOffsetMs(new Date(instant), timeZone);
    instant = utcGuess - off;
  }
  return new Date(instant);
}

export function convertIndianTime(local, fromZone, toZone) {
  const instant = zonedLocalToUtc(local, fromZone);
  const fmt = z => new Intl.DateTimeFormat('en-IN', {
    timeZone: z, dateStyle: 'full', timeStyle: 'long'
  }).format(instant);
  return [
    `From ${fromZone}: ${fmt(fromZone)}`,
    `To ${toZone}: ${fmt(toZone)}`,
    `India (Asia/Kolkata): ${fmt('Asia/Kolkata')}`,
    EDU
  ].join('\n');
}

function mountIndianTz(root, tool) {
  const zones = ['Asia/Kolkata', 'UTC', 'Asia/Dubai', 'Europe/London', 'America/New_York', 'Asia/Tokyo', 'Australia/Sydney'];
  const opts = zones.map(z => `<option>${z}</option>`).join('');
  const body = mountShell(root, tool, `
    <label class="field-label">Date and time<input id="time" class="field" type="datetime-local"></label>
    <div class="field-row">
      <label class="field-label">From<select id="from" class="sel">${opts}</select></label>
      <label class="field-label">To<select id="to" class="sel">${opts}</select></label>
    </div>
    <div class="button-row"><button class="btn primary" id="run">Convert</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
    ${noteHtml('Converts the clock time you enter from the first zone to the second. Default pair is India and UTC. Educational only — not advice.')}
  `);
  body.querySelector('#from').value = 'Asia/Kolkata';
  body.querySelector('#to').value = 'UTC';
  body.querySelector('#run').onclick = () => {
    try {
      setOut(body, convertIndianTime(
        body.querySelector('#time').value,
        body.querySelector('#from').value,
        body.querySelector('#to').value
      ));
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

export function eInvoiceCheck(text) {
  const src = String(text || '').trim();
  if (!src) throw Error('Paste invoice fields, one per line, as Label: value.');
  const fields = {};
  for (const line of src.split(/\r?\n/)) {
    const m = line.match(/^\s*([^:]+)\s*:\s*(.+)\s*$/);
    if (m) fields[m[1].trim().toLowerCase()] = m[2].trim();
  }
  const need = [
    ['gstin', 'GSTIN'],
    ['legal name', 'Legal name'],
    ['invoice no', 'Invoice no'],
    ['invoice date', 'Invoice date'],
    ['hsn', 'HSN'],
    ['taxable value', 'Taxable value'],
    ['gst rate', 'GST rate'],
    ['pos', 'POS']
  ];
  const aliases = {
    gstin: ['gstin', 'gstin of supplier', 'supplier gstin'],
    'legal name': ['legal name', 'name', 'supplier name'],
    'invoice no': ['invoice no', 'invoice number', 'inv no', 'invoice'],
    'invoice date': ['invoice date', 'date'],
    hsn: ['hsn', 'hsn/sac', 'sac'],
    'taxable value': ['taxable value', 'taxable', 'base'],
    'gst rate': ['gst rate', 'gst %', 'rate'],
    pos: ['pos', 'place of supply']
  };
  const got = {};
  for (const [key] of need) {
    for (const alias of aliases[key]) {
      if (fields[alias]) { got[key] = fields[alias]; break; }
    }
  }
  const lines = ['E-invoice field check', ''];
  const missing = [];
  for (const [key, label] of need) {
    if (got[key]) lines.push(`${label}: ${got[key]}`);
    else { lines.push(`${label}: missing`); missing.push(label); }
  }
  if (got.gstin) {
    const ok = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(got.gstin.toUpperCase());
    lines.push(ok ? 'GSTIN format looks right.' : 'GSTIN does not match the 15-character pattern.');
  }
  lines.push('', missing.length ? `Missing: ${missing.join(', ')}` : 'All listed fields are present.');
  lines.push('Does not file or validate with the invoice portal.', EDU);
  return lines.join('\n');
}

function mountLakhCrore(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <label class="field-label">Amount<input id="n0" class="num" type="number" step="any"></label>
      <label class="field-label">Unit
        <select id="unit" class="sel">
          <option>INR</option>
          <option>Lakh</option>
          <option>Crore</option>
        </select>
      </label>
    </div>
    <div class="button-row"><button class="btn primary" id="run">Convert</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
    ${noteHtml(EDU)}
  `);
  body.querySelector('#run').onclick = () => {
    try {
      setOut(body, lakhCroreConvert(body.querySelector('#n0').value, body.querySelector('#unit').value));
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

function mountPf(root, tool) {
  mountCalc(root, tool, ['Basic monthly', 'Years', 'Interest % (optional)'], (b, y, rate) => {
    const r = Number.isFinite(rate) && rate !== 0 ? rate : 8.25;
    return pfBreakdown(b, y, r);
  }, 'Project PF');
}

function mountGratuity(root, tool) {
  mountCalc(root, tool, ['Last drawn salary', 'Years', 'Extra months'], (s, y, m) => gratuityAmount(s, y, m), 'Estimate gratuity');
}

function mountIndianSalary(root, tool) {
  mountCalc(root, tool, ['CTC annual', 'Basic monthly (0 = 40%)', 'Other monthly deductions'], (ctc, basic, other) =>
    indianSalaryBreakup({ ctc, basicMonthly: basic, otherDeductions: other }), 'Estimate salary');
}

/**
 * @param {Record<string, Function>} handlers
 */
function registerFinanceIndia(handlers) {
  if (!handlers || typeof handlers !== 'object') throw Error('register(handlers) needs an object');

  handlers['Amortization'] = (r, t) => mountCalc(r, t, ['Principal', 'Annual %', 'Months'], (p, rate, n) =>
    formatAmortization(amortizationSchedule(p, rate, n)), 'Build schedule');

  handlers['Budget Sheet'] = (r, t) => mountText(r, t, budgetSheet,
    `<p class="muted">One line each: category | amount | income or expense. Amounts without a kind count as expenses.</p>`,
    'Total sheet');

  handlers['Debt Snowball'] = (r, t) => mountText(r, t, s => debtPlan(s, 'snowball'),
    `<p class="muted">One line each: name | balance | min payment | APR % (APR optional).</p>`,
    'Plan payoff');

  handlers['Debt Avalanche'] = (r, t) => mountText(r, t, s => debtPlan(s, 'avalanche'),
    `<p class="muted">One line each: name | balance | APR % | min payment (min optional).</p>`,
    'Plan payoff');

  handlers['Currency Converter'] = mountCurrency;

  handlers['Net Worth Tracker'] = (r, t) => mountText(r, t, netWorthReport,
    `<p class="muted">One line each: name | amount | asset or liability.</p>`,
    'Add up');

  handlers['Aadhaar Masking Helper'] = (r, t) => mountText(r, t, maskAadhaar,
    `<p class="muted">Finds 12-digit numbers, with or without spaces, and keeps only the last 4 digits.</p>`,
    'Mask numbers');

  handlers['E Invoice Field Helper'] = (r, t) => mountText(r, t, eInvoiceCheck,
    `<p class="muted">Paste Label: value lines such as GSTIN, Invoice no, HSN, Taxable value, GST rate, POS.</p>`,
    'Check fields');

  handlers['ESI Calculator'] = (r, t) => mountCalc(r, t, ['Gross monthly'], g => esiBreakdown(g), 'Estimate ESI');

  handlers['PF Calculator'] = mountPf;

  handlers['Gratuity Calculator'] = mountGratuity;

  handlers['Professional Tax Helper'] = mountProfessionalTax;

  handlers['Indian Tax Calculator'] = mountIndianTax;

  handlers['Indian Salary Calculator'] = mountIndianSalary;

  handlers['Indian Time Zone Converter'] = mountIndianTz;

  handlers['Indian Date Formatter'] = (r, t) => mountText(r, t, formatIndianDate,
    `<p class="muted">Accepts DD/MM/YYYY, DD-MM-YYYY, or YYYY-MM-DD.</p>`,
    'Format date');

  handlers['Lakh Crore Converter'] = mountLakhCrore;

  handlers['Vehicle Number Formatter'] = (r, t) => mountText(r, t, formatVehicleNumber,
    `<p class="muted">State series or BH series. Spaces and hyphens are optional.</p>`,
    'Format number');

  handlers['Post Office Formatter'] = (r, t) => mountText(r, t, formatPostOffice,
    `<p class="muted">Paste a post office name or address. Adds title case and keeps a 6-digit PIN.</p>`,
    'Format address');

  handlers['UPI QR Payload Builder'] = mountUpi;
}


/* ========== OCR & Education ========== */

/**
 * Proposed OCR & AI + Education register() overwrites.
 * Target file: public/js/audit-biz-study.js
 * Branch audited: cursor/audit-biz-study-58e1
 *
 * Apply AFTER engines-rest.js finishes its REGISTER_CHAIN and the late
 * citation-helper overwrite (engines-rest.js ~837). Later assignment wins.
 *
 * Local extractive transforms only. Customer copy never names a model,
 * vendor, or OCR library. Markup uses DESIGN.md classes.
 *
 * Failing titles this file rewires:
 *   Document Classifier, Table OCR,
 *   APA / MLA / Chicago / Vancouver Citation Helper,
 *   Exam Countdown, GPA Converter, Grade Calculator,
 *   MCQ Worksheet Maker, Semester Planner, Study Timer
 *
 * Passing titles are left on the current runners (ocr-engine, note-tools,
 * study-tools, pdf-engine, agentic-pdf, engines-rest).
 */

function letterGrade(pct) {
  if (pct >= 90) return 'A';
  if (pct >= 80) return 'B';
  if (pct >= 70) return 'C';
  if (pct >= 60) return 'D';
  return 'F';
}

function parseGradeRows(text) {
  const rows = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/[,|\t]+/).map(s => s.trim()).filter(Boolean);
    let name = '';
    let scored;
    let total;
    let weight = 1;
    if (parts.length >= 3 && !Number.isFinite(Number(parts[0]))) {
      name = parts[0];
      scored = Number(parts[1]);
      total = Number(parts[2]);
      if (parts[3] != null) weight = Number(parts[3]);
    } else if (parts.length >= 2) {
      scored = Number(parts[0]);
      total = Number(parts[1]);
      if (parts[2] != null) weight = Number(parts[2]);
    } else {
      throw new Error('Use scored,total or subject,scored,total[,weight] on each line.');
    }
    if (![scored, total, weight].every(Number.isFinite) || total <= 0 || weight <= 0) {
      throw new Error(`Could not read marks on “${line}”.`);
    }
    rows.push({ name, scored, total, weight, pct: (scored / total) * 100 });
  }
  if (!rows.length) throw new Error('Add at least one marks line.');
  return rows;
}

function convertGpa(value, fromScale, toScale) {
  const v = Number(value);
  const from = Number(fromScale);
  const to = Number(toScale);
  if (!Number.isFinite(v)) throw new Error('Enter a GPA.');
  if (![4, 5, 10, 100].includes(from) || ![4, 5, 10, 100].includes(to)) {
    throw new Error('Scales must be 4, 5, 10 or 100.');
  }
  if (v < 0 || v > from) throw new Error(`GPA must be between 0 and ${from}.`);
  return (v / from) * to;
}

function daysUntil(isoDate) {
  if (!isoDate) throw new Error('Pick the exam date.');
  const target = new Date(isoDate + 'T00:00:00');
  if (Number.isNaN(target.getTime())) throw new Error('Pick a valid exam date.');
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((target - today) / 86400000);
}

/** Recover a grid when OCR collapses column gaps to single spaces. */
function parseTableLoose(text) {
  const strict = parseTable(text);
  if (strict) return strict;
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) return null;
  const split = line => line.split(/\s+/).filter(Boolean);
  const rows = lines.map(split);
  const width = rows[0].length;
  if (width < 2) return null;
  if (!rows.every(r => r.length === width)) {
    // Data rows: trailing numbers are columns, leading tokens are the label.
    const body = [];
    for (const tokens of rows.slice(1)) {
      if (tokens.length < 2) return null;
      let cut = tokens.length;
      while (cut > 1 && /^-?\d+(?:\.\d+)?$/.test(tokens[cut - 1])) cut -= 1;
      if (cut === tokens.length) return null;
      body.push([tokens.slice(0, cut).join(' '), ...tokens.slice(cut)]);
    }
    const w = body[0].length;
    if (w < 2 || !body.every(r => r.length === w)) return null;
    let header = rows[0];
    if (header.length > w) header = [header.slice(0, header.length - w + 1).join(' '), ...header.slice(header.length - w + 1)];
    if (header.length < w) return null;
    return tableMarkdown(header, body);
  }
  return tableMarkdown(rows[0], rows.slice(1));
}

function tableMarkdown(header, body) {
  const width = header.length;
  const pad = r => Array.from({ length: width }, (_, i) => r[i] ?? '');
  return {
    header,
    rows: body.map(pad),
    markdown: [
      `| ${header.join(' | ')} |`,
      `| ${header.map(() => '---').join(' | ')} |`,
      ...body.map(r => `| ${pad(r).join(' | ')} |`)
    ].join('\n')
  };
}

function formatStyledCitation({ author, year, title, source, style }) {
  const a = String(author || '').trim() || '[Author not given]';
  const y = String(year || '').trim() || 'n.d.';
  const t = String(title || '').trim() || '[Title not given]';
  const s = String(source || '').trim();
  const doi = (s.match(/10\.\d{4,9}\/[^\s"'<>)\]]+/) || [])[0];
  const loc = doi ? `https://doi.org/${doi.replace(/[.,;]+$/, '')}` : s;
  const key = String(style || 'APA').toUpperCase();
  if (key === 'APA') return `${a} (${y}). ${t.replace(/\.$/, '')}.${loc ? ` ${loc}` : ''}`;
  if (key === 'MLA') return `${a}. “${t.replace(/\.$/, '')}.” ${y}.${loc ? ` ${loc}.` : ''}`;
  if (key === 'CHICAGO') {
    return `${a}. “${t.replace(/\.$/, '')}.” ${loc || 'n.p.'}, ${y}.`;
  }
  if (key === 'VANCOUVER') {
    const bits = a.split(/\s+/);
    const last = bits.length > 1 ? bits[bits.length - 1] : a;
    const inits = bits.slice(0, -1).map(p => p[0]?.toUpperCase() || '').join('');
    const who = inits ? `${last} ${inits}` : last;
    return `1. ${who}. ${t.replace(/\.$/, '')}. ${y}.${loc ? ` Available from: ${loc}` : ''}`;
  }
  return formatCitation([a, y, t, s].filter(Boolean).join('. '), style);
}

function citationFromPaste(raw, style) {
  const t = String(raw || '').trim();
  if (!t) throw new Error('Paste a DOI, URL, PMID or citation, or fill author, year and title.');
  return formatCitation(t, style);
}

function renderWorksheet(text) {
  const quiz = makeQuiz(text, 8);
  const cards = makeFlashcards(text, 8);
  const items = quiz.length
    ? quiz
    : cards.map(c => ({ q: c.q, a: c.a, options: null }));
  if (!items.length) throw new Error('Not enough text to build a worksheet.');
  const questions = items.map((q, i) => {
    let block = `${i + 1}. ${q.q}`;
    if (q.options?.length) {
      block += `\n${q.options.map((o, j) => `   ${String.fromCharCode(65 + j)}. ${o}`).join('\n')}`;
      block += '\n   Answer: ______';
    } else {
      block += '\n   Answer: ________________________________';
    }
    return block;
  }).join('\n\n');
  const key = items.map((q, i) => `${i + 1}. ${q.a}`).join('\n');
  return `MCQ worksheet\n\n${questions}\n\n— Answer key (teacher copy) —\n${key}\n\nQuestions and options come from the pasted text.`;
}

function planSemester(text, weeks, startIso) {
  const subjects = String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!subjects.length) throw new Error('Add one subject or unit per line.');
  const n = Math.max(1, Math.min(24, Number(weeks) || 12));
  const start = startIso ? new Date(startIso + 'T00:00:00') : new Date();
  if (Number.isNaN(start.getTime())) throw new Error('Pick a valid start date.');
  const lines = [`Semester plan · ${n} week(s) · ${subjects.length} subject(s)`, ''];
  for (let w = 0; w < n; w++) {
    const d = new Date(start);
    d.setDate(start.getDate() + w * 7);
    const label = d.toISOString().slice(0, 10);
    const focus = subjects[w % subjects.length];
    const review = subjects[(w + 1) % subjects.length];
    lines.push(`Week ${w + 1} (${label})`);
    lines.push(`  Focus: ${focus}`);
    if (subjects.length > 1) lines.push(`  Review: ${review}`);
    lines.push('');
  }
  lines.push('One focus subject per week, cycling through the list. Adjust hours to your timetable.');
  return lines.join('\n').trim();
}

function mountCitationHelper(root, tool, style) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input id="a" class="field" placeholder="Author">
      <input id="y" class="field" placeholder="Year">
    </div>
    <input id="title-in" class="field" style="margin-top:8px" placeholder="Title">
    <input id="src" class="field" style="margin-top:8px" placeholder="Journal, publisher, URL or DOI">
    ${textForm(`<p class="note">Fill the fields, or paste a DOI / citation in the box. ${esc(style)} punctuation is applied on this device.</p>`)}
  `);
  kit.wireLiveStats(body);
  body.querySelector('#run').textContent = `Format ${style}`;
  body.querySelector('#copy').onclick = async () => {
    await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
    toast('Copied');
  };
  body.querySelector('#download-out')?.addEventListener('click', () => {
    downloadText(body.querySelector('#tool-out').textContent || '', 'megaplan-citation.txt');
  });
  body.querySelector('#run').onclick = () => {
    try {
      const pasted = body.querySelector('#tool-in').value.trim();
      const author = body.querySelector('#a').value.trim();
      const year = body.querySelector('#y').value.trim();
      const title = body.querySelector('#title-in').value.trim();
      const source = body.querySelector('#src').value.trim();
      let line;
      if (author || year || title || source) {
        line = formatStyledCitation({ author, year, title: title || pasted, source: source || pasted, style });
      } else {
        line = citationFromPaste(pasted, style);
      }
      setOut(body, `${style}\n${line}`);
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
  return body;
}

function errText(e) {
  if (e == null) return 'Unknown error.';
  if (typeof e === 'string') return e;
  return e.message || e.name || String(e);
}

async function readImagesOrPaste(files, pasted, onProgress) {
  const paste = String(pasted || '').trim();
  if (files?.length) {
    try {
      const res = await recognizeImages(files, { onProgress });
      const text = (res.pages || []).map(p => p.text).filter(Boolean).join('\n\n');
      return { res, text: text || paste, from: text ? 'image' : (paste ? 'paste-fallback' : 'image') };
    } catch (e) {
      if (paste) return { res: null, text: paste, from: 'paste-after-image-error', imageError: errText(e) };
      throw new Error(errText(e));
    }
  }
  if (paste) return { res: null, text: paste, from: 'paste' };
  throw new Error('Choose an image or paste document text.');
}

function mountClassify(root, tool) {
  const body = mountShell(root, tool, fileForm({
    accept: 'image/*',
    multiple: false,
    label: 'Choose document photo',
    run: 'Classify',
    extra: `<p class="note">Reads the image on this device, or paste text below.</p>
      <textarea id="tool-in" class="input-area" style="margin-top:8px" placeholder="Or paste document text…"></textarea>`
  }));
  const drop = wireDrop(body);
  body.querySelector('#run').onclick = async () => {
    try {
      setProgress(body, 10, 'Working…');
      setOut(body, 'Working…');
      const got = await readImagesOrPaste(
        drop.getFiles(),
        body.querySelector('#tool-in')?.value,
        pct => setProgress(body, pct, 'Reading…')
      );
      const c = classifyDocument(got.text);
      const head = got.res ? ocrReadout(got.res) + '\n\n' : (got.from.includes('paste') ? 'Using pasted text.\n\n' : '');
      const note = got.imageError ? `Image read failed (${got.imageError}). Fell back to paste.\n\n` : '';
      setOut(body, `${note}${head}${c.primary || 'No matching type'} · ${Math.round((c.confidence || 0) * 100)}%\n${c.reason || ''}\n\n${JSON.stringify(c, null, 2)}\n\nRaw text:\n${got.text}`);
      setProgress(body, 100, 'Done');
      setTimeout(() => setProgress(body, null), 700);
    } catch (e) {
      setProgress(body, null);
      setOut(body, 'Error: ' + errText(e));
    }
  };
  return body;
}

function mountTableOcr(root, tool) {
  const body = mountShell(root, tool, fileForm({
    accept: 'image/*',
    multiple: true,
    label: 'Choose table image(s)',
    run: 'Read table',
    extra: `<p class="note">Reads the photo on this device, or paste a spaced / pipe table below.</p>
      <textarea id="tool-in" class="input-area" style="margin-top:8px" placeholder="Name Qty Price&#10;Paneer 2 240&#10;or Name | Qty | Price"></textarea>`
  }));
  const drop = wireDrop(body);
  body.querySelector('#run').onclick = async () => {
    try {
      setProgress(body, 10, 'Working…');
      setOut(body, 'Working…');
      const got = await readImagesOrPaste(
        drop.getFiles(),
        body.querySelector('#tool-in')?.value,
        pct => setProgress(body, pct, 'Reading…')
      );
      const chunks = got.res
        ? got.res.pages.map(p => p.text)
        : [got.text];
      const blocks = chunks.map(t => parseTableLoose(t) || parseTable(t)).filter(Boolean);
      if (!blocks.length) throw new Error('No table found. Use a header row with spaced or | columns.');
      const note = got.imageError ? `Image read failed (${got.imageError}). Fell back to paste.\n\n` : '';
      setOut(body, note + blocks.map((b, i) => `--- table ${i + 1} (${b.rows.length} row(s), ${b.header.length} column(s)) ---\n${b.markdown}`).join('\n\n'));
      setProgress(body, 100, 'Done');
      setTimeout(() => setProgress(body, null), 700);
    } catch (e) {
      setProgress(body, null);
      setOut(body, 'Error: ' + errText(e));
    }
  };
  return body;
}

function mountOcrWithPaste(root, tool, {
  label, run, note, transform
}) {
  const body = mountShell(root, tool, fileForm({
    accept: 'image/*',
    multiple: true,
    label: label || 'Choose image(s)',
    run: run || 'Read text',
    extra: `<p class="note">${esc(note || 'Image stays on this device. You can also paste text below.')}</p>
      <textarea id="tool-in" class="input-area" style="margin-top:8px" placeholder="Or paste text from the document…"></textarea>`
  }));
  const drop = wireDrop(body);
  body.querySelector('#run').onclick = async () => {
    try {
      setProgress(body, 10, 'Working…');
      setOut(body, 'Working…');
      const got = await readImagesOrPaste(
        drop.getFiles(),
        body.querySelector('#tool-in')?.value,
        pct => setProgress(body, pct, 'Reading…')
      );
      if (!got.text) throw new Error('No text found. Try a clearer photo or paste the text.');
      const noteLine = got.imageError ? `Image read failed (${got.imageError}). Fell back to paste.\n\n` : '';
      const head = got.res ? ocrReadout(got.res) + '\n\n' : (got.from.includes('paste') ? 'Using pasted text.\n\n' : '');
      setOut(body, noteLine + head + (await transform(got.text, got)));
      setProgress(body, 100, 'Done');
      setTimeout(() => setProgress(body, null), 700);
    } catch (e) {
      setProgress(body, null);
      setOut(body, 'Error: ' + errText(e));
    }
  };
  return body;
}

function mountStudyTimer(root, tool) {
  const body = mountShell(root, tool, `
    <label class="field-label">Minutes
      <input id="mins" class="num" type="number" min="1" max="180" value="25">
    </label>
    <div class="button-row">
      <button class="btn primary" id="run">Start timer</button>
      <button class="btn secondary" id="stop">Stop</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px">25:00</pre>
    <p class="note">Countdown for a study block. Stays on this device.</p>
  `);
  let id = 0;
  let left = 25 * 60;
  const paint = () => {
    const m = Math.floor(left / 60);
    const s = String(left % 60).padStart(2, '0');
    setOut(body, `${m}:${s}`);
  };
  body.querySelector('#run').onclick = () => {
    const mins = Math.max(1, Math.min(180, Number(body.querySelector('#mins').value) || 25));
    left = mins * 60;
    paint();
    clearInterval(id);
    id = setInterval(() => {
      left = Math.max(0, left - 1);
      paint();
      if (left === 0) clearInterval(id);
    }, 1000);
  };
  body.querySelector('#stop').onclick = () => clearInterval(id);
  return body;
}

/**
 * @param {Record<string, Function>} handlers
 */
function registerOcrEducation(handlers) {
  handlers['Document Classifier'] = (r, t) => mountClassify(r, t);

  handlers['Table OCR'] = (r, t) => mountTableOcr(r, t);

  handlers['OCR Image to Text'] = (r, t) => mountOcrWithPaste(r, t, {
    label: 'Choose image(s)',
    run: 'Read text',
    note: 'Reads text from the image on this device, or from pasted text.',
    transform: text => text
  });
  handlers['Handwriting OCR'] = (r, t) => mountOcrWithPaste(r, t, {
    label: 'Choose handwriting photo',
    run: 'Read handwriting',
    note: 'Reads handwriting. Check names and numbers against the page.',
    transform: text => text.replace(/\n{3,}/g, '\n\n')
  });
  handlers['Receipt OCR'] = (r, t) => mountOcrWithPaste(r, t, {
    label: 'Choose receipt photo',
    run: 'Read receipt',
    note: 'Pulls merchant, date, items and totals into JSON. Paste works too.',
    transform: text => {
      // parseReceipt is module-scoped via static import surface
      return `${JSON.stringify(parseReceipt(text), null, 2)}\n\nRaw text:\n${text}`;
    }
  });
  handlers['Invoice OCR'] = (r, t) => mountOcrWithPaste(r, t, {
    label: 'Choose invoice photo',
    run: 'Read invoice',
    note: 'Pulls invoice fields into JSON. Paste works too.',
    transform: text => `${JSON.stringify(parseInvoice(text), null, 2)}\n\nRaw text:\n${text}`
  });
  handlers['Form OCR'] = (r, t) => mountOcrWithPaste(r, t, {
    label: 'Choose form photo',
    run: 'Read fields',
    note: 'Reads labelled fields. Paste works too.',
    transform: text => {
      const f = parseForm(text);
      const found = Object.entries(f.fields).map(([k, v]) => `${k}: ${v}`).join('\n') || '(none)';
      return `Fields:\n${found}\n\nBlank: ${f.blankFields.join(', ') || 'none'}\n\n${JSON.stringify(f, null, 2)}`;
    }
  });
  handlers['ID Document OCR'] = (r, t) => mountOcrWithPaste(r, t, {
    label: 'Choose ID photo',
    run: 'Read labels',
    note: 'Reads labels only. ID numbers keep the last 4 digits.',
    transform: text => {
      const f = parseForm(text);
      const keep = ['name', 'date', 'address', 'city', 'state', 'country', 'pincode', 'institution', 'designation', 'expiry', 'dateOfIssue'];
      const out = Object.fromEntries(keep.filter(k => f.fields[k]).map(k => [k, f.fields[k]]));
      if (f.fields.idNumber) out.idNumberMasked = f.fields.idNumber;
      const cls = classifyDocument(text);
      return `Type: ${cls.primary || 'unknown'} (${Math.round((cls.confidence || 0) * 100)}%)\n\n${JSON.stringify(out, null, 2)}`;
    }
  });
  handlers['Document JSON Extractor'] = (r, t) => mountOcrWithPaste(r, t, {
    label: 'Choose image page(s)',
    run: 'Extract JSON',
    note: 'Per-page JSON from images, or one object from pasted text.',
    transform: (text, got) => {
      if (got.res?.pages?.length) return JSON.stringify(documentToJson(got.res.pages), null, 2);
      return JSON.stringify(documentToJson([{ name: 'paste', text, confidence: null }]), null, 2);
    }
  });

  handlers['APA Citation Helper'] = (r, t) => mountCitationHelper(r, t, 'APA');
  handlers['MLA Citation Helper'] = (r, t) => mountCitationHelper(r, t, 'MLA');
  handlers['Chicago Citation Helper'] = (r, t) => mountCitationHelper(r, t, 'Chicago');
  handlers['Vancouver Citation Helper'] = (r, t) => mountCitationHelper(r, t, 'Vancouver');

  handlers['Exam Countdown'] = (r, t) => {
    const body = mountShell(r, t, `
      <input id="exam" class="field" placeholder="Exam name (optional)">
      <input id="d" class="field" type="date" style="margin-top:8px">
      <div class="button-row"><button class="btn primary" id="run">Days left</button></div>
      <pre id="tool-out" class="out" style="margin-top:12px"></pre>
      <p class="note">Counts calendar days from today to the date you pick.</p>
    `);
    body.querySelector('#run').onclick = () => {
      try {
        const days = daysUntil(body.querySelector('#d').value);
        const name = body.querySelector('#exam').value.trim() || 'Exam';
        if (days > 0) setOut(body, `${name}: ${days} day(s) left`);
        else if (days === 0) setOut(body, `${name}: today`);
        else setOut(body, `${name}: ${Math.abs(days)} day(s) ago`);
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
      }
    };
  };

  handlers['GPA Converter'] = (r, t) => {
    const scales = [4, 5, 10, 100].map(n => `<option value="${n}">${n}-point</option>`).join('');
    const body = mountShell(r, t, `
      <div class="field-row">
        <label class="field-label">GPA<input id="gpa" class="num" type="number" step="any" placeholder="GPA"></label>
        <label class="field-label">From<select id="from" class="sel">${scales}</select></label>
        <label class="field-label">To<select id="to" class="sel">${scales}</select></label>
      </div>
      <div class="button-row"><button class="btn primary" id="run">Convert GPA</button></div>
      <pre id="tool-out" class="out" style="margin-top:12px"></pre>
      <p class="note">Linear scale conversion for study planning. Schools use different cut-offs — check the official table.</p>
    `);
    body.querySelector('#from').value = '10';
    body.querySelector('#to').value = '4';
    body.querySelector('#run').onclick = () => {
      try {
        const raw = body.querySelector('#gpa').value;
        if (raw === '') throw new Error('Enter a GPA.');
        const from = body.querySelector('#from').value;
        const to = body.querySelector('#to').value;
        const out = convertGpa(raw, from, to);
        setOut(body, `${Number(raw)} / ${from}  →  ${out.toFixed(2)} / ${to}`);
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
      }
    };
  };

  handlers['Grade Calculator'] = (r, t) => {
    const body = mountShell(r, t, textForm(
      `<p class="note">One line: scored,total — or subject,scored,total,weight. Letter bands: A 90, B 80, C 70, D 60.</p>`
    ));
    kit.wireLiveStats(body);
    body.querySelector('#run').textContent = 'Calculate grade';
    body.querySelector('#copy').onclick = async () => {
      await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
      toast('Copied');
    };
    body.querySelector('#run').onclick = () => {
      try {
        const rows = parseGradeRows(body.querySelector('#tool-in').value);
        const w = rows.reduce((n, r) => n + r.weight, 0);
        const pct = rows.reduce((n, r) => n + r.pct * r.weight, 0) / w;
        const lines = rows.map(r => {
          const label = r.name || 'Marks';
          return `${label}: ${r.scored}/${r.total} = ${r.pct.toFixed(2)}% (${letterGrade(r.pct)})`;
        });
        lines.push(`Overall: ${pct.toFixed(2)}% (${letterGrade(pct)})`);
        setOut(body, lines.join('\n'));
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
      }
    };
  };

  handlers['MCQ Worksheet Maker'] = (r, t) => {
    const body = mountShell(r, t, textForm(
      `<p class="note">Builds questions from your notes. Answers sit in a key at the bottom, not beside each item.</p>`
    ));
    kit.wireLiveStats(body);
    body.querySelector('#run').textContent = 'Make worksheet';
    body.querySelector('#copy').onclick = async () => {
      await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
      toast('Copied');
    };
    body.querySelector('#download-out')?.addEventListener('click', () => {
      downloadText(body.querySelector('#tool-out').textContent || '', 'megaplan-worksheet.txt');
    });
    body.querySelector('#run').onclick = () => {
      try {
        const s = body.querySelector('#tool-in').value;
        if (!s.trim()) throw new Error('Paste notes or Q/A pairs first.');
        setOut(body, renderWorksheet(s));
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
      }
    };
  };

  handlers['Semester Planner'] = (r, t) => {
    const body = mountShell(r, t, textForm(`
      <div class="field-row">
        <label class="field-label">Weeks<input id="weeks" class="num" type="number" min="1" max="24" value="12"></label>
        <label class="field-label">Start<input id="start" class="field" type="date"></label>
      </div>
      <p class="note">One subject or unit per line. Builds a week-by-week focus list.</p>
    `));
    kit.wireLiveStats(body);
    body.querySelector('#run').textContent = 'Plan semester';
    body.querySelector('#copy').onclick = async () => {
      await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
      toast('Copied');
    };
    body.querySelector('#run').onclick = () => {
      try {
        setOut(body, planSemester(
          body.querySelector('#tool-in').value,
          body.querySelector('#weeks').value,
          body.querySelector('#start').value
        ));
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
      }
    };
  };

  handlers['Study Timer'] = (r, t) => mountStudyTimer(r, t);
}

const OCR_EDUCATION_FIX_TITLES = [
  'Document Classifier',
  'Table OCR',
  'APA Citation Helper',
  'MLA Citation Helper',
  'Chicago Citation Helper',
  'Vancouver Citation Helper',
  'Exam Countdown',
  'GPA Converter',
  'Grade Calculator',
  'MCQ Worksheet Maker',
  'Semester Planner',
  'Study Timer'
];


/**
 * @param {Record<string, Function>} handlers
 */
export function register(handlers) {
  if (!handlers || typeof handlers !== 'object') throw Error('register(handlers) needs an object');
  registerBusinessDocs(handlers);
  registerFinanceIndia(handlers);
  registerOcrEducation(handlers);

  // Extra education / text helpers that echoed or mismatched the title.
  handlers['Reference List Cleaner'] = (r, t) => {
    const body = mountShell(r, t, textForm(
      `<p class="note">Trims lines, drops blanks and duplicates, then sorts A–Z.</p>`
    ));
    wireLiveStats(body);
    body.querySelector('#run').textContent = 'Clean list';
    body.querySelector('#copy').onclick = async () => {
      await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
      toast('Copied');
    };
    body.querySelector('#download-out')?.addEventListener('click', () => {
      downloadText(body.querySelector('#tool-out').textContent || '', 'megaplan-references.txt');
    });
    body.querySelector('#run').onclick = () => {
      try {
        const raw = body.querySelector('#tool-in').value;
        const lines = [...new Set(raw.split(/\r?\n/).map(x => x.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
        if (!lines.length) throw Error('Paste one reference per line.');
        setOut(body, `${lines.length} unique reference(s)\n\n${lines.join('\n')}`);
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
      }
    };
  };

  handlers['Text Cleaner'] = (r, t) => {
    const body = mountShell(r, t, textForm(
      `<p class="note">Fixes quotes, spaces and blank lines. Does not change wording.</p>
       <label class="field-label"><input type="checkbox" id="dedupe"> Drop duplicate lines</label>`
    ));
    wireLiveStats(body);
    body.querySelector('#run').textContent = 'Clean text';
    body.querySelector('#copy').onclick = async () => {
      await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
      toast('Copied');
    };
    body.querySelector('#download-out')?.addEventListener('click', () => {
      downloadText(body.querySelector('#tool-out').textContent || '', 'megaplan-cleaned.txt');
    });
    body.querySelector('#run').onclick = () => {
      try {
        const s = body.querySelector('#tool-in').value;
        if (!s.trim()) throw Error('Paste text first.');
        const cleaned = cleanText(s, { dedupeLines: !!body.querySelector('#dedupe')?.checked });
        const changed = cleaned !== s.trim();
        setOut(body, changed ? cleaned : `${cleaned}\n\n(Already tidy — no spacing changes.)`);
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
      }
    };
  };

  handlers['Purchase Tracker'] = (r, t) => {
    const body = mountShell(r, t, textForm(
      `<p class="muted">One purchase per line: Item | Quantity | Unit price</p>`
    ));
    wireLiveStats(body);
    body.querySelector('#run').textContent = 'Total purchases';
    body.querySelector('#copy').onclick = async () => {
      await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
      toast('Copied');
    };
    body.querySelector('#run').onclick = () => {
      try {
        let total = 0;
        const rows = [];
        for (const raw of body.querySelector('#tool-in').value.split(/\r?\n/)) {
          const line = raw.trim();
          if (!line) continue;
          const [name, qty, price] = line.split('|').map(x => x.trim());
          const q = Number(qty), p = Number(price);
          if (!name || !Number.isFinite(q) || q <= 0 || !Number.isFinite(p) || p < 0) {
            throw Error('Use Item | Quantity | Unit price on each line.');
          }
          const amount = q * p;
          total += amount;
          rows.push(`${name}: ${q} × ${p.toFixed(2)} = ${amount.toFixed(2)}`);
        }
        if (!rows.length) throw Error('Add at least one purchase.');
        setOut(body, rows.join('\n') + `\n\nTotal: ${total.toFixed(2)}`);
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
      }
    };
  };

  handlers['Timetable Maker'] = (r, t) => {
    const body = mountShell(r, t, textForm(
      `<p class="muted">One entry per line: Day | Time | Activity</p>`
    ));
    wireLiveStats(body);
    body.querySelector('#run').textContent = 'Make timetable';
    body.querySelector('#copy').onclick = async () => {
      await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
      toast('Copied');
    };
    body.querySelector('#run').onclick = () => {
      try {
        const rows = body.querySelector('#tool-in').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
          .map(line => line.split('|').map(x => x.trim()));
        if (!rows.length || rows.some(row => row.length !== 3 || row.some(c => !c))) {
          throw Error('Use Day | Time | Activity on each line.');
        }
        const table = [
          '| Day | Time | Activity |',
          '| --- | --- | --- |',
          ...rows.map(row => '| ' + row.map(x => x.replace(/\|/g, '\\|')).join(' | ') + ' |')
        ].join('\n');
        setOut(body, `${rows.length} slot(s)\n\n${table}`);
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
      }
    };
  };

  handlers['Indian Number Formatter'] = (r, t) => {
    const body = mountShell(r, t, textForm(
      `<p class="muted">Formats a number with the Indian grouping style (lakhs / crores).</p>`
    ));
    wireLiveStats(body);
    body.querySelector('#run').textContent = 'Format number';
    body.querySelector('#tool-in').placeholder = 'e.g. 1234567.89';
    body.querySelector('#copy').onclick = async () => {
      await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
      toast('Copied');
    };
    body.querySelector('#run').onclick = () => {
      try {
        const s = body.querySelector('#tool-in').value.trim();
        const n = Number(String(s).replace(/,/g, ''));
        if (!Number.isFinite(n)) throw Error('Enter a number.');
        setOut(body, `${n.toLocaleString('en-IN')}\n\nGrouped for India (en-IN).`);
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
      }
    };
  };

  handlers['Pincode Formatter'] = (r, t) => {
    const body = mountShell(r, t, textForm(
      `<p class="muted">Keeps digits only and checks for a 6-digit Indian PIN.</p>`
    ));
    wireLiveStats(body);
    body.querySelector('#run').textContent = 'Format PIN';
    body.querySelector('#tool-in').placeholder = 'e.g. 560 001';
    body.querySelector('#copy').onclick = async () => {
      await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
      toast('Copied');
    };
    body.querySelector('#run').onclick = () => {
      try {
        const n = body.querySelector('#tool-in').value.replace(/\D/g, '');
        if (n.length !== 6) throw Error('Indian pincodes have 6 digits.');
        setOut(body, `${n}\n\n6-digit PIN ready.`);
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
      }
    };
  };

  handlers['Payslip Maker'] = (r, t) => {
    const body = mountShell(r, t, `
      <div class="field-row">
        <input class="field" id="employer" placeholder="Employer" value="Example Employer">
        <input class="field" id="employee" placeholder="Employee name" value="Pat Kumar">
        <input class="field" id="period" placeholder="Period" value="Mar 2026">
      </div>
      <textarea id="tool-in" class="input-area" placeholder="Optional notes (not printed on the slip)"></textarea>
      <textarea id="earn" class="input-area" placeholder="Label | Amount" style="margin-top:8px">Basic | 40000
HRA | 16000
Special | 8000</textarea>
      <textarea id="ded" class="input-area" placeholder="Label | Amount" style="margin-top:8px">PF | 1800
Professional tax | 200</textarea>
      <p class="note">Earnings and deductions as Label | Amount. Educational payslip PDF only.</p>
      <div class="button-row"><button class="btn primary" id="run">Make payslip PDF</button></div>
      <pre id="tool-out" class="out" style="margin-top:12px"></pre>
    `);
    body.querySelector('#run').onclick = async () => {
      try {
        const parsePairs = (t) => {
          const out = [];
          for (const raw of String(t).split(/\r?\n/)) {
            const row = raw.trim();
            if (!row) continue;
            const [label, amt] = row.split('|').map(x => x.trim());
            const amount = Number(amt);
            if (!label || !Number.isFinite(amount)) throw Error(`Use Label | Amount: ${row}`);
            out.push({ label, amount });
          }
          return out;
        };
        const { buildPayslipPdf } = await import('./business-docs.js');
        const result = await buildPayslipPdf({
          employer: body.querySelector('#employer').value.trim(),
          employee: body.querySelector('#employee').value.trim(),
          period: body.querySelector('#period').value.trim(),
          earnings: parsePairs(body.querySelector('#earn').value),
          deductions: parsePairs(body.querySelector('#ded').value)
        });
        downloadBlob(new Blob([result.bytes], { type: 'application/pdf' }), 'megaplan-payslip.pdf');
        setOut(body, `Saved payslip · Net ${result.net.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
      } catch (e) {
        setOut(body, 'Error: ' + (e.message || e));
      }
    };
  };

  handlers['PDF Study Pack Maker'] = (r, t) => {
    const body = mountShell(r, t, textForm(
      `<p class="note">Paste notes, or upload a text PDF later via the PDF desk. Builds outline, questions and an optional printable PDF here.</p>
       <label class="field-label"><input type="checkbox" id="make-pdf" checked> Download PDF</label>`
    ));
    wireLiveStats(body);
    body.querySelector('#run').textContent = 'Make study pack';
    body.querySelector('#copy').onclick = async () => {
      await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
      toast('Copied');
    };
    body.querySelector('#download-out')?.addEventListener('click', () => {
      downloadText(body.querySelector('#tool-out').textContent || '', 'megaplan-study-pack.txt');
    });
    body.querySelector('#run').onclick = async () => {
      try {
        const s = body.querySelector('#tool-in').value;
        if (!s.trim()) throw Error('Paste study notes or textbook text first.');
        setOut(body, 'Building study pack…');
        const pack = buildStudyPackFromText(s);
        const text = renderStudyPackText(pack);
        setOut(body, text);
        if (body.querySelector('#make-pdf')?.checked) {
          const blob = await studyPackToPdf(pack);
          downloadBlob(blob, 'megaplan-study-pack.pdf');
          setOut(body, text + '\n\nSaved megaplan-study-pack.pdf');
          toast('PDF saved');
        }
      } catch (e) {
        setOut(body, 'Error: ' + (e.message || e));
      }
    };
  };

  handlers['Text Rewriter'] = (r, t) => {
    const body = mountShell(r, t, textForm(
      `<p class="note">Cleans and reflows paragraphs, then asks the writing assistant to improve clarity when it is available. Stays on this device for the clean step.</p>`
    ));
    wireLiveStats(body);
    body.querySelector('#run').textContent = 'Rewrite text';
    body.querySelector('#copy').onclick = async () => {
      await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
      toast('Copied');
    };
    body.querySelector('#download-out')?.addEventListener('click', () => {
      downloadText(body.querySelector('#tool-out').textContent || '', 'megaplan-rewrite.txt');
    });
    body.querySelector('#run').onclick = async () => {
      try {
        const s = body.querySelector('#tool-in').value;
        if (!s.trim()) throw Error('Paste text first.');
        const cleaned = cleanText(s);
        const paras = cleaned.split(/\n\s*\n/).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
        const local = paras.length ? paras.join('\n\n') : cleaned;
        setOut(body, 'Rewriting…');
        setProgress?.(body, 40, 'Writing assistant…');
        try {
          const polished = await askAssistant(
            'Rewrite for clarity',
            local,
            'Improve clarity and flow only. Keep the same meaning. Do not invent facts. Do not name any model or provider.'
          );
          setOut(body, (polished || local).trim());
        } catch {
          setOut(body, `${local}\n\n(Local clean only — writing assistant unavailable.)`);
        }
        setProgress?.(body, null);
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
        setProgress?.(body, null);
      }
    };
  };
}

export const AUDIT_BIZ_STUDY_TITLES = [
  // Business
  'Delivery Challan', 'Packing Slip', 'Timesheet Maker', 'Expense Report',
  'Petty Cash Sheet', 'Inventory Sheet', 'Label Maker', 'Letterhead Maker',
  'Proposal Maker', 'Meeting Minutes Maker', 'Meeting Agenda Maker',
  'Break Even Dashboard', 'SKU Generator', 'Invoice Number Generator',
  'Email Signature Maker', 'QR Business Card', 'UTM Builder',
  // Finance + India
  'Amortization', 'Budget Sheet', 'Debt Snowball', 'Debt Avalanche',
  'Currency Converter', 'Net Worth Tracker',
  'Aadhaar Masking Helper', 'E Invoice Field Helper', 'ESI Calculator',
  'PF Calculator', 'Gratuity Calculator', 'Professional Tax Helper',
  'Indian Tax Calculator', 'Indian Salary Calculator', 'Indian Time Zone Converter',
  'Indian Date Formatter', 'Lakh Crore Converter', 'Vehicle Number Formatter',
  'Post Office Formatter', 'UPI QR Payload Builder',
  // OCR + Education
  'Document Classifier', 'Table OCR',
  'APA Citation Helper', 'MLA Citation Helper', 'Chicago Citation Helper', 'Vancouver Citation Helper',
  'Exam Countdown', 'GPA Converter', 'Grade Calculator',
  'MCQ Worksheet Maker', 'Semester Planner', 'Study Timer',
  'Reference List Cleaner', 'Text Cleaner', 'Purchase Tracker',
  'Timetable Maker', 'Indian Number Formatter', 'Pincode Formatter',
  'Text Rewriter',
  'OCR Image to Text', 'Handwriting OCR', 'Receipt OCR', 'Invoice OCR',
  'Form OCR', 'ID Document OCR', 'Document JSON Extractor',
  'PDF Study Pack Maker', 'Payslip Maker'
];
