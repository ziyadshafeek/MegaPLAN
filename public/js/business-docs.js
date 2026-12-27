/**
 * WS-H — Business documents, barcode PNG, and India educational helpers.
 * Distinct multi-page PDF layouts; files stay on device.
 */
import {
  esc, downloadBlob, mountShell, setOut, loadPdfLib, toast, calcForm, nums, textForm, wireLiveStats
} from './kit.js';

const A4 = [595.28, 841.89];
const CARD = [252, 144]; // 3.5" × 2"
const LABEL_4X6 = [288, 432]; // 4" × 6"
const MARGIN = 48;
/** Row pitch sized so ~22–24 invoice lines fill page 1; 30 lines need page 2. */
const LINE_H = 22;
const FOOTER_Y = 72;

/** @typedef {{ desc: string, qty: number, rate: number, hsn?: string, amount: number }} LineItem */

export function parseLineItems(text) {
  const items = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const row = raw.trim();
    if (!row || row.startsWith('#')) continue;
    const parts = row.split('|').map(x => x.trim());
    if (parts.length === 1) {
      items.push({ desc: parts[0].slice(0, 80), qty: 1, rate: 0, amount: 0 });
      continue;
    }
    const desc = (parts[0] || 'Item').slice(0, 80);
    const qty = Number(parts[1]);
    const rate = Number(parts[2]);
    const hsn = parts[3] || '';
    if (!Number.isFinite(qty) || !Number.isFinite(rate)) {
      throw Error(`Bad line (use Description | Qty | Rate): ${row}`);
    }
    items.push({ desc, qty, rate, hsn, amount: qty * rate });
  }
  return items;
}

export function parseKeyValues(text) {
  const out = {};
  for (const raw of String(text || '').split(/\r?\n/)) {
    const row = raw.trim();
    if (!row) continue;
    const i = row.indexOf(':');
    if (i < 0) continue;
    out[row.slice(0, i).trim().toLowerCase()] = row.slice(i + 1).trim();
  }
  return out;
}

function money(n, currency = '') {
  const v = Number(n) || 0;
  const s = v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency ? `${currency} ${s}` : s;
}

async function pdfKit(override) {
  if (override) return override;
  return loadPdfLib();
}

function drawWrapped(page, text, { x, y, size, font, maxWidth, lineHeight, color }) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  let line = '';
  let cy = y;
  const lines = [];
  for (const w of words) {
    const trial = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(trial, size) <= maxWidth) line = trial;
    else {
      if (line) lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  if (!lines.length) lines.push('');
  for (const L of lines) {
    page.drawText(L, { x, y: cy, size, font, color });
    cy -= lineHeight;
  }
  return cy;
}

function ensurePage(doc, state, size = A4) {
  if (state.page && state.y >= FOOTER_Y + LINE_H) return state.page;
  if (state.page) drawPageNumber(state);
  state.page = doc.addPage(size);
  state.pageIndex += 1;
  state.y = size[1] - MARGIN;
  return state.page;
}

function drawPageNumber(state) {
  if (!state.page || !state.font) return;
  state.page.drawText(`Page ${state.pageIndex}`, {
    x: MARGIN,
    y: 28,
    size: 8,
    font: state.font,
    color: state.muted
  });
}

function headerBlock(page, fonts, colors, {
  title, company, metaLeft = [], metaRight = [], pageW = A4[0]
}) {
  let y = page.getHeight() - 40;
  page.drawText(title, { x: MARGIN, y, size: 18, font: fonts.bold, color: colors.ink });
  y -= 22;
  if (company) {
    page.drawText(company.slice(0, 70), { x: MARGIN, y, size: 11, font: fonts.bold, color: colors.ink });
    y -= 16;
  }
  const leftX = MARGIN;
  const rightX = pageW / 2 + 10;
  let yl = y;
  let yr = y;
  for (const line of metaLeft) {
    page.drawText(String(line).slice(0, 55), { x: leftX, y: yl, size: 9, font: fonts.regular, color: colors.muted });
    yl -= 12;
  }
  for (const line of metaRight) {
    page.drawText(String(line).slice(0, 55), { x: rightX, y: yr, size: 9, font: fonts.regular, color: colors.muted });
    yr -= 12;
  }
  const bottom = Math.min(yl, yr) - 8;
  page.drawLine({
    start: { x: MARGIN, y: bottom },
    end: { x: pageW - MARGIN, y: bottom },
    thickness: 1,
    color: colors.line
  });
  return bottom - 16;
}

function tableHeader(page, fonts, colors, y, columns) {
  for (const col of columns) {
    page.drawText(col.label, { x: col.x, y, size: 8, font: fonts.bold, color: colors.muted });
  }
  return y - 12;
}

/**
 * Multi-page commercial document (invoice / quotation / receipt / PO / proforma).
 * @returns {Promise<{ bytes: Uint8Array, pageCount: number, total: number }>}
 */
export async function buildCommercialPdf({
  kind = 'Invoice',
  company = 'My Company',
  billTo = '',
  docNo = '',
  docDate = '',
  currency = 'INR',
  gstPercent = 0,
  notes = '',
  items = [],
  partyLabel = 'Bill to',
  pdfLib = null
} = {}) {
  const { PDFDocument, StandardFonts, rgb } = await pdfKit(pdfLib);
  const doc = await PDFDocument.create();
  const fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold)
  };
  const colors = {
    ink: rgb(0.1, 0.12, 0.11),
    muted: rgb(0.37, 0.4, 0.37),
    line: rgb(0.7, 0.72, 0.7)
  };
  const list = items.length ? items : [];
  const state = { page: null, pageIndex: 0, y: 0, font: fonts.regular, muted: colors.muted };

  ensurePage(doc, state);
  state.y = headerBlock(state.page, fonts, colors, {
    title: kind.toUpperCase(),
    company,
    metaLeft: [
      `${partyLabel}: ${(billTo || '—').slice(0, 50)}`,
      notes ? `Note: ${notes.slice(0, 50)}` : ''
    ].filter(Boolean),
    metaRight: [
      docNo ? `No: ${docNo}` : '',
      docDate ? `Date: ${docDate}` : new Date().toLocaleDateString('en-IN'),
      currency ? `Currency: ${currency}` : ''
    ].filter(Boolean)
  });

  const columns = [
    { label: '#', x: MARGIN },
    { label: 'Description', x: MARGIN + 24 },
    { label: 'Qty', x: 360 },
    { label: 'Rate', x: 410 },
    { label: 'Amount', x: 480 }
  ];
  state.y = tableHeader(state.page, fonts, colors, state.y, columns);

  let subtotal = 0;
  let i = 0;
  for (const item of list) {
    if (state.y < FOOTER_Y + LINE_H + 8) {
      state.y = FOOTER_Y - 1;
      ensurePage(doc, state);
      state.y = tableHeader(state.page, fonts, colors, state.y, columns);
    } else {
      ensurePage(doc, state);
    }
    i += 1;
    subtotal += item.amount;
    const page = state.page;
    page.drawText(String(i), { x: MARGIN, y: state.y, size: 9, font: fonts.regular, color: colors.ink });
    page.drawText(item.desc.slice(0, 42), { x: MARGIN + 24, y: state.y, size: 9, font: fonts.regular, color: colors.ink });
    page.drawText(String(item.qty), { x: 360, y: state.y, size: 9, font: fonts.regular, color: colors.ink });
    page.drawText(money(item.rate), { x: 410, y: state.y, size: 9, font: fonts.regular, color: colors.ink });
    page.drawText(money(item.amount), { x: 480, y: state.y, size: 9, font: fonts.regular, color: colors.ink });
    state.y -= LINE_H;
  }

  ensurePage(doc, state);
  if (state.y < FOOTER_Y + 90) {
    state.y = FOOTER_Y;
    ensurePage(doc, state);
    state.y = A4[1] - MARGIN - 40;
  }

  const gst = subtotal * (Number(gstPercent) || 0) / 100;
  const total = subtotal + gst;
  state.y -= 8;
  state.page.drawLine({
    start: { x: 360, y: state.y + 10 },
    end: { x: A4[0] - MARGIN, y: state.y + 10 },
    thickness: 0.5,
    color: colors.line
  });
  const rows = [
    ['Subtotal', money(subtotal, currency)],
    gstPercent ? [`Tax ${gstPercent}%`, money(gst, currency)] : null,
    ['Total', money(total, currency)]
  ].filter(Boolean);
  for (const [label, val] of rows) {
    state.page.drawText(label, { x: 400, y: state.y, size: 10, font: fonts.bold, color: colors.ink });
    state.page.drawText(val, { x: 480, y: state.y, size: 10, font: fonts.regular, color: colors.ink });
    state.y -= 16;
  }

  drawPageNumber(state);
  const bytes = await doc.save();
  return { bytes, pageCount: doc.getPageCount(), total, subtotal };
}

export async function buildPayslipPdf({
  employer = '',
  employee = '',
  period = '',
  earnings = [],
  deductions = [],
  pdfLib = null
} = {}) {
  const { PDFDocument, StandardFonts, rgb } = await pdfKit(pdfLib);
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.1, 0.12, 0.11);
  const muted = rgb(0.4, 0.42, 0.4);
  const page = doc.addPage(A4);
  let y = 790;
  page.drawText('PAYSLIP', { x: MARGIN, y, size: 18, font: bold, color: ink });
  y -= 24;
  page.drawText(`Employer: ${employer || '—'}`, { x: MARGIN, y, size: 11, font, color: ink });
  y -= 14;
  page.drawText(`Employee: ${employee || '—'}`, { x: MARGIN, y, size: 11, font, color: ink });
  y -= 14;
  page.drawText(`Period: ${period || '—'}`, { x: MARGIN, y, size: 10, font, color: muted });
  y -= 28;
  page.drawText('Earnings', { x: MARGIN, y, size: 12, font: bold, color: ink });
  page.drawText('Deductions', { x: 320, y, size: 12, font: bold, color: ink });
  y -= 18;
  let earnTotal = 0;
  let dedTotal = 0;
  const rows = Math.max(earnings.length, deductions.length, 1);
  for (let i = 0; i < rows; i++) {
    const e = earnings[i];
    const d = deductions[i];
    if (e) {
      earnTotal += e.amount;
      page.drawText(`${e.label.slice(0, 28)}`, { x: MARGIN, y, size: 10, font, color: ink });
      page.drawText(money(e.amount), { x: 220, y, size: 10, font, color: ink });
    }
    if (d) {
      dedTotal += d.amount;
      page.drawText(`${d.label.slice(0, 28)}`, { x: 320, y, size: 10, font, color: ink });
      page.drawText(money(d.amount), { x: 500, y, size: 10, font, color: ink });
    }
    y -= 14;
  }
  y -= 12;
  page.drawText(`Gross: ${money(earnTotal)}`, { x: MARGIN, y, size: 11, font: bold, color: ink });
  page.drawText(`Deductions: ${money(dedTotal)}`, { x: 220, y, size: 11, font: bold, color: ink });
  page.drawText(`Net pay: ${money(earnTotal - dedTotal)}`, { x: 400, y, size: 11, font: bold, color: ink });
  y -= 36;
  page.drawText('Not a statutory payslip form.', { x: MARGIN, y, size: 8, font, color: muted });
  const bytes = await doc.save();
  return { bytes, pageCount: doc.getPageCount(), net: earnTotal - dedTotal };
}

export async function buildAttendancePdf({
  org = '',
  month = '',
  people = [],
  pdfLib = null
} = {}) {
  const { PDFDocument, StandardFonts, rgb } = await pdfKit(pdfLib);
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.1, 0.12, 0.11);
  const muted = rgb(0.4, 0.42, 0.4);
  const state = { page: null, pageIndex: 0, y: 0, font, muted };
  ensurePage(doc, state);
  state.page.drawText('ATTENDANCE SHEET', { x: MARGIN, y: state.y, size: 16, font: bold, color: ink });
  state.y -= 20;
  state.page.drawText(`${org || 'Organisation'} · ${month || 'Month'}`, {
    x: MARGIN, y: state.y, size: 10, font, color: muted
  });
  state.y -= 24;
  state.page.drawText('Name', { x: MARGIN, y: state.y, size: 9, font: bold, color: muted });
  state.page.drawText('Present', { x: 280, y: state.y, size: 9, font: bold, color: muted });
  state.page.drawText('Absent', { x: 360, y: state.y, size: 9, font: bold, color: muted });
  state.page.drawText('Leave', { x: 440, y: state.y, size: 9, font: bold, color: muted });
  state.y -= 14;
  for (const p of people) {
    ensurePage(doc, state);
    state.page.drawText(String(p.name || '').slice(0, 36), { x: MARGIN, y: state.y, size: 10, font, color: ink });
    state.page.drawText(String(p.present ?? ''), { x: 280, y: state.y, size: 10, font, color: ink });
    state.page.drawText(String(p.absent ?? ''), { x: 360, y: state.y, size: 10, font, color: ink });
    state.page.drawText(String(p.leave ?? ''), { x: 440, y: state.y, size: 10, font, color: ink });
    state.y -= LINE_H;
  }
  drawPageNumber(state);
  const bytes = await doc.save();
  return { bytes, pageCount: doc.getPageCount() };
}

export async function buildBusinessCardPdf({
  name = '',
  role = '',
  company = '',
  phone = '',
  email = '',
  web = '',
  pdfLib = null
} = {}) {
  const { PDFDocument, StandardFonts, rgb } = await pdfKit(pdfLib);
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.1, 0.12, 0.11);
  const accent = rgb(0.06, 0.48, 0.38);
  const page = doc.addPage(CARD);
  const [w, h] = CARD;
  page.drawRectangle({ x: 0, y: 0, width: w, height: h, color: rgb(0.98, 0.97, 0.94) });
  page.drawRectangle({ x: 0, y: h - 8, width: w, height: 8, color: accent });
  let y = h - 28;
  page.drawText((name || 'Name').slice(0, 28), { x: 16, y, size: 14, font: bold, color: ink });
  y -= 16;
  if (role) {
    page.drawText(role.slice(0, 36), { x: 16, y, size: 9, font, color: accent });
    y -= 12;
  }
  if (company) {
    page.drawText(company.slice(0, 36), { x: 16, y, size: 9, font, color: ink });
    y -= 14;
  }
  for (const line of [phone, email, web].filter(Boolean)) {
    page.drawText(String(line).slice(0, 40), { x: 16, y, size: 8, font, color: ink });
    y -= 11;
  }
  const bytes = await doc.save();
  const size = page.getSize();
  return { bytes, pageCount: 1, width: size.width, height: size.height };
}

export async function buildShippingLabelPdf({
  from = '',
  to = '',
  order = '',
  weight = '',
  service = 'Standard',
  pdfLib = null
} = {}) {
  const { PDFDocument, StandardFonts, rgb } = await pdfKit(pdfLib);
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.1, 0.12, 0.11);
  const page = doc.addPage(LABEL_4X6);
  const [w, h] = LABEL_4X6;
  let y = h - 36;
  page.drawText('SHIPPING LABEL', { x: 24, y, size: 14, font: bold, color: ink });
  y -= 18;
  page.drawText(`Order: ${order || '—'} · ${service}`, { x: 24, y, size: 9, font, color: ink });
  if (weight) {
    y -= 12;
    page.drawText(`Weight: ${weight}`, { x: 24, y, size: 9, font, color: ink });
  }
  y -= 28;
  page.drawText('FROM', { x: 24, y, size: 8, font: bold, color: ink });
  y -= 12;
  y = drawWrapped(page, from || '—', { x: 24, y, size: 10, font, maxWidth: w - 48, lineHeight: 12, color: ink });
  y -= 16;
  page.drawRectangle({ x: 24, y: y - 4, width: w - 48, height: 1, color: rgb(0.7, 0.7, 0.7) });
  y -= 20;
  page.drawText('TO', { x: 24, y, size: 8, font: bold, color: ink });
  y -= 14;
  drawWrapped(page, to || '—', { x: 24, y, size: 12, font: bold, maxWidth: w - 48, lineHeight: 14, color: ink });
  const bytes = await doc.save();
  const size = page.getSize();
  return { bytes, pageCount: 1, width: size.width, height: size.height };
}

export async function buildSopPdf({
  title = 'Standard Operating Procedure',
  owner = '',
  version = '1.0',
  steps = [],
  pdfLib = null
} = {}) {
  const { PDFDocument, StandardFonts, rgb } = await pdfKit(pdfLib);
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.1, 0.12, 0.11);
  const muted = rgb(0.4, 0.42, 0.4);
  const state = { page: null, pageIndex: 0, y: 0, font, muted };
  ensurePage(doc, state);
  state.page.drawText('SOP', { x: MARGIN, y: state.y, size: 18, font: bold, color: ink });
  state.y -= 22;
  state.page.drawText((title || 'Procedure').slice(0, 70), { x: MARGIN, y: state.y, size: 12, font: bold, color: ink });
  state.y -= 16;
  state.page.drawText(`Owner: ${owner || '—'} · Version: ${version}`, {
    x: MARGIN, y: state.y, size: 9, font, color: muted
  });
  state.y -= 24;
  let n = 0;
  for (const step of steps) {
    n += 1;
    ensurePage(doc, state);
    state.page.drawText(`${n}.`, { x: MARGIN, y: state.y, size: 11, font: bold, color: ink });
    state.y = drawWrapped(state.page, step, {
      x: MARGIN + 24,
      y: state.y,
      size: 11,
      font,
      maxWidth: A4[0] - MARGIN * 2 - 24,
      lineHeight: 14,
      color: ink
    }) - 8;
  }
  drawPageNumber(state);
  const bytes = await doc.save();
  return { bytes, pageCount: doc.getPageCount() };
}

/* ——— Code 128 / EAN barcode ——— */

const C128_B = {
  ' ': 0, '!': 1, '"': 2, '#': 3, '$': 4, '%': 5, '&': 6, "'": 7, '(': 8, ')': 9,
  '*': 10, '+': 11, ',': 12, '-': 13, '.': 14, '/': 15, '0': 16, '1': 17, '2': 18, '3': 19,
  '4': 20, '5': 21, '6': 22, '7': 23, '8': 24, '9': 25, ':': 26, ';': 27, '<': 28, '=': 29,
  '>': 30, '?': 31, '@': 32, A: 33, B: 34, C: 35, D: 36, E: 37, F: 38, G: 39, H: 40, I: 41,
  J: 42, K: 43, L: 44, M: 45, N: 46, O: 47, P: 48, Q: 49, R: 50, S: 51, T: 52, U: 53, V: 54,
  W: 55, X: 56, Y: 57, Z: 58, '[': 59, '\\': 60, ']': 61, '^': 62, _: 63, '`': 64, a: 65,
  b: 66, c: 67, d: 68, e: 69, f: 70, g: 71, h: 72, i: 73, j: 74, k: 75, l: 76, m: 77, n: 78,
  o: 79, p: 80, q: 81, r: 82, s: 83, t: 84, u: 85, v: 86, w: 87, x: 88, y: 89, z: 90,
  '{': 91, '|': 92, '}': 93, '~': 94
};

// Patterns as bar/space widths (11 modules each); start B=104, stop=106
const C128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112'
];

export function encodeCode128(text) {
  const s = String(text || '');
  if (!s) throw Error('Enter a barcode payload.');
  if (s.length > 64) throw Error('Payload too long (max 64 characters).');
  const values = [104]; // Start Code B
  for (const ch of s) {
    if (!(ch in C128_B)) throw Error(`Character not in Code 128B: ${ch}`);
    values.push(C128_B[ch]);
  }
  let sum = values[0];
  for (let i = 1; i < values.length; i++) sum += values[i] * i;
  values.push(sum % 103);
  values.push(106); // Stop
  const modules = [];
  for (const v of values) {
    const pat = C128_PATTERNS[v];
    if (!pat) throw Error('Internal barcode pattern missing.');
    for (let i = 0; i < pat.length; i++) modules.push(Number(pat[i]));
  }
  const widthModules = modules.reduce((a, b) => a + b, 0);
  return { values, modules, widthModules, text: s };
}

export function ean13CheckDigit(d12) {
  const digits = String(d12).replace(/\D/g, '');
  if (digits.length !== 12) throw Error('EAN-13 needs 12 digits (check digit is computed).');
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const n = Number(digits[i]);
    sum += i % 2 === 0 ? n : n * 3;
  }
  return String((10 - (sum % 10)) % 10);
}

export function encodeEan13(digits) {
  let d = String(digits).replace(/\D/g, '');
  if (d.length === 12) d += ean13CheckDigit(d);
  if (d.length !== 13) throw Error('EAN-13 needs 12 or 13 digits.');
  // L/G patterns for left, R for right — module string 0=space 1=bar
  const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
  const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
  const parity = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
  const first = Number(d[0]);
  const par = parity[first];
  let bits = '101';
  for (let i = 0; i < 6; i++) {
    const n = Number(d[i + 1]);
    bits += par[i] === 'L' ? L[n] : G[n];
  }
  bits += '01010';
  for (let i = 7; i < 13; i++) bits += R[Number(d[i])];
  bits += '101';
  const modules = [...bits].map(c => 1);
  // Represent as alternating runs for drawing
  const runs = [];
  let cur = bits[0];
  let len = 1;
  for (let i = 1; i < bits.length; i++) {
    if (bits[i] === cur) len += 1;
    else {
      runs.push(len);
      cur = bits[i];
      len = 1;
    }
  }
  runs.push(len);
  return { text: d, modules: runs, widthModules: bits.length, bits };
}

/**
 * Draw barcode onto a canvas. Returns { width, height, canvas }.
 */
export function drawBarcodeCanvas(payload, {
  format = 'code128',
  moduleWidth = 2,
  height = 120,
  quiet = 10,
  canvas = undefined
} = {}) {
  const encoded = format === 'ean13' ? encodeEan13(payload) : encodeCode128(payload);
  const barHeight = height - 24;
  const width = quiet * 2 + encoded.widthModules * moduleWidth;
  // Pass canvas:null for geometry-only (Node tests); omit to auto-create in the browser.
  const c = canvas === undefined
    ? (typeof document !== 'undefined' ? document.createElement('canvas') : null)
    : canvas;
  let ctx = null;
  try { ctx = c && typeof c.getContext === 'function' ? c.getContext('2d') : null; } catch { ctx = null; }
  if (!c || !ctx) {
    return { width, height, modules: encoded.modules, text: encoded.text, canvas: null };
  }
  c.width = Math.max(1, Math.round(width));
  c.height = height;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#111111';
  let x = quiet;
  let bar = true;
  for (const w of encoded.modules) {
    const px = w * moduleWidth;
    if (bar) ctx.fillRect(x, 8, px, barHeight);
    x += px;
    bar = !bar;
  }
  ctx.fillStyle = '#111111';
  ctx.font = '12px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(encoded.text, c.width / 2, height - 6);
  return { width: c.width, height: c.height, canvas: c, text: encoded.text, modules: encoded.modules };
}

export async function barcodePngBlob(payload, opts = {}) {
  const drawn = drawBarcodeCanvas(payload, opts);
  if (!drawn.canvas) throw Error('Canvas unavailable.');
  if (drawn.width <= 100) throw Error('Barcode too narrow.');
  const blob = await new Promise((resolve, reject) => {
    drawn.canvas.toBlob(b => (b ? resolve(b) : reject(Error('PNG encode failed'))), 'image/png');
  });
  return { blob, width: drawn.width, height: drawn.height, text: drawn.text };
}

/* ——— India educational helpers (pure) ——— */

export function gstBreakdown(base, ratePercent, interstate = false) {
  const baseN = Number(base);
  const rate = Number(ratePercent);
  if (!Number.isFinite(baseN) || baseN < 0) throw Error('Enter a non-negative base amount.');
  if (!Number.isFinite(rate) || rate < 0) throw Error('Enter a valid GST %.');
  const tax = baseN * rate / 100;
  if (interstate) {
    return {
      mode: 'IGST',
      base: baseN,
      rate,
      igst: tax,
      cgst: 0,
      sgst: 0,
      total: baseN + tax,
      note: 'Estimate only. Not tax advice.'
    };
  }
  return {
    mode: 'CGST+SGST',
    base: baseN,
    rate,
    igst: 0,
    cgst: tax / 2,
    sgst: tax / 2,
    total: baseN + tax,
    note: 'Estimate only. Not tax advice.'
  };
}

export function formatGstResult(r) {
  const lines = [
    `Base: ${money(r.base)}`,
    `Rate: ${r.rate}% (${r.mode})`,
    r.mode === 'IGST' ? `IGST: ${money(r.igst)}` : `CGST: ${money(r.cgst)}\nSGST: ${money(r.sgst)}`,
    `Total: ${money(r.total)}`,
    r.note
  ];
  return lines.join('\n');
}

export function hraExempt({ basic, hraReceived, rent, metro = false }) {
  const b = Number(basic);
  const h = Number(hraReceived);
  const r = Number(rent);
  if (![b, h, r].every(Number.isFinite)) throw Error('Enter numeric Basic, HRA, and Rent.');
  const a = h;
  const rentExcess = r - 0.1 * b;
  const pct = (metro ? 0.5 : 0.4) * b;
  const exempt = Math.max(0, Math.min(a, rentExcess, pct));
  return {
    exempt,
    components: { hraReceived: a, rentMinus10pctBasic: rentExcess, metroOrNonMetroPct: pct },
    note: 'Least of three rule. Not tax advice.'
  };
}

export function gstinCheck(s) {
  const v = String(s || '').trim().toUpperCase();
  const ok = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v);
  return { value: v, ok, message: ok ? 'Format looks like a GSTIN.' : 'Does not match the 15-character GSTIN pattern.' };
}

export function panCheck(s) {
  const v = String(s || '').trim().toUpperCase();
  const ok = /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v);
  return { value: v, ok, message: ok ? 'Format looks like a PAN.' : 'PAN format is AAAAA9999A.' };
}

/* ——— UI mounts ——— */

function commercialMount(root, tool, {
  kind,
  partyLabel = 'Bill to',
  sample = 'Widget A | 2 | 499\nService B | 1 | 1500'
}) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="company" placeholder="Your company" value="Example Co">
      <input class="field" id="billto" placeholder="${esc(partyLabel)}">
    </div>
    <div class="field-row">
      <input class="field" id="docno" placeholder="Document number">
      <input class="field" id="docdate" placeholder="Date (YYYY-MM-DD)" value="${new Date().toISOString().slice(0, 10)}">
      <input class="num" id="gst" type="number" step="any" placeholder="GST %" value="18">
      <input class="field" id="currency" placeholder="Currency" value="INR">
    </div>
    <textarea id="tool-in" class="input-area" placeholder="Description | Qty | Rate">${esc(sample)}</textarea>
    <p class="note">A4 PDF. Extra lines go to the next page. Not a statutory form.</p>
    <div class="button-row"><button class="btn primary" id="run">Make ${esc(kind)} PDF</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = async () => {
    try {
      const items = parseLineItems(body.querySelector('#tool-in').value);
      if (!items.length) throw Error('Add at least one line item.');
      const result = await buildCommercialPdf({
        kind,
        company: body.querySelector('#company').value.trim(),
        billTo: body.querySelector('#billto').value.trim(),
        docNo: body.querySelector('#docno').value.trim(),
        docDate: body.querySelector('#docdate').value.trim(),
        currency: body.querySelector('#currency').value.trim() || 'INR',
        gstPercent: Number(body.querySelector('#gst').value) || 0,
        items,
        partyLabel
      });
      downloadBlob(new Blob([result.bytes], { type: 'application/pdf' }), `megaplan-${kind.toLowerCase().replace(/\s+/g, '-')}.pdf`);
      setOut(body, `Saved ${kind} PDF · ${result.pageCount} page(s) · Total ${money(result.total)}`);
      toast('Downloaded');
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

function payslipMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="employer" placeholder="Employer" value="Example Employer">
      <input class="field" id="employee" placeholder="Employee name">
      <input class="field" id="period" placeholder="Period" value="Mar 2026">
    </div>
    <textarea id="earn" class="input-area" placeholder="Label | Amount">Basic | 40000
HRA | 16000
Special | 8000</textarea>
    <textarea id="ded" class="input-area" placeholder="Label | Amount" style="margin-top:8px">PF | 1800
Professional tax | 200</textarea>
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
      const result = await buildPayslipPdf({
        employer: body.querySelector('#employer').value.trim(),
        employee: body.querySelector('#employee').value.trim(),
        period: body.querySelector('#period').value.trim(),
        earnings: parsePairs(body.querySelector('#earn').value),
        deductions: parsePairs(body.querySelector('#ded').value)
      });
      downloadBlob(new Blob([result.bytes], { type: 'application/pdf' }), 'megaplan-payslip.pdf');
      setOut(body, `Saved payslip · Net ${money(result.net)}`);
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

function attendanceMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="org" placeholder="Organisation">
      <input class="field" id="month" placeholder="Month" value="March 2026">
    </div>
    <textarea id="tool-in" class="input-area" placeholder="Name | Present | Absent | Leave">Asha | 22 | 2 | 0
Ravi | 20 | 1 | 3
Meera | 24 | 0 | 0</textarea>
    <p class="note">A4 PDF attendance table from the rows above.</p>
    <div class="button-row"><button class="btn primary" id="run">Make attendance PDF</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = async () => {
    try {
      const people = [];
      for (const raw of body.querySelector('#tool-in').value.split(/\r?\n/)) {
        const row = raw.trim();
        if (!row) continue;
        const [name, present, absent, leave] = row.split('|').map(x => x.trim());
        if (!name) throw Error('Each line needs a name.');
        people.push({ name, present, absent, leave });
      }
      if (!people.length) throw Error('Add at least one person.');
      const result = await buildAttendancePdf({
        org: body.querySelector('#org').value.trim(),
        month: body.querySelector('#month').value.trim(),
        people
      });
      downloadBlob(new Blob([result.bytes], { type: 'application/pdf' }), 'megaplan-attendance.pdf');
      setOut(body, `Saved attendance sheet · ${people.length} rows · ${result.pageCount} page(s)`);
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

function businessCardMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="name" placeholder="Name" value="Asha Nair">
      <input class="field" id="role" placeholder="Role" value="Product Lead">
    </div>
    <div class="field-row">
      <input class="field" id="company" placeholder="Company" value="MegaPLAN">
      <input class="field" id="phone" placeholder="Phone">
      <input class="field" id="email" placeholder="Email">
      <input class="field" id="web" placeholder="Website">
    </div>
    <p class="note">PDF page size is 3.5″ × 2″.</p>
    <div class="button-row"><button class="btn primary" id="run">Make business card PDF</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = async () => {
    try {
      const result = await buildBusinessCardPdf({
        name: body.querySelector('#name').value.trim(),
        role: body.querySelector('#role').value.trim(),
        company: body.querySelector('#company').value.trim(),
        phone: body.querySelector('#phone').value.trim(),
        email: body.querySelector('#email').value.trim(),
        web: body.querySelector('#web').value.trim()
      });
      downloadBlob(new Blob([result.bytes], { type: 'application/pdf' }), 'megaplan-business-card.pdf');
      setOut(body, `Saved card PDF · ${result.width.toFixed(0)}×${result.height.toFixed(0)} pt`);
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

function shippingMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="order" placeholder="Order / tracking id">
      <input class="field" id="weight" placeholder="Weight">
      <input class="field" id="service" placeholder="Service" value="Standard">
    </div>
    <textarea id="from" class="input-area" placeholder="From address" style="min-height:80px">Warehouse 12
Kochi, KL 682001</textarea>
    <textarea id="to" class="input-area" placeholder="Ship to" style="min-height:80px;margin-top:8px">Customer Name
Bengaluru, KA 560001</textarea>
    <p class="note">PDF page size is 4″ × 6″.</p>
    <div class="button-row"><button class="btn primary" id="run">Make shipping label PDF</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = async () => {
    try {
      const result = await buildShippingLabelPdf({
        from: body.querySelector('#from').value.trim(),
        to: body.querySelector('#to').value.trim(),
        order: body.querySelector('#order').value.trim(),
        weight: body.querySelector('#weight').value.trim(),
        service: body.querySelector('#service').value.trim()
      });
      downloadBlob(new Blob([result.bytes], { type: 'application/pdf' }), 'megaplan-shipping-label.pdf');
      setOut(body, `Saved label · ${result.width.toFixed(0)}×${result.height.toFixed(0)} pt`);
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

function sopMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="title" placeholder="SOP title" value="Customer refund intake">
      <input class="field" id="owner" placeholder="Owner">
      <input class="field" id="version" placeholder="Version" value="1.0">
    </div>
    <textarea id="tool-in" class="input-area" placeholder="One step per line">Receive request and verify order id
Confirm payment reference
Issue credit note
Notify the customer</textarea>
    <p class="note">Numbered steps on A4 PDF.</p>
    <div class="button-row"><button class="btn primary" id="run">Make SOP PDF</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = async () => {
    try {
      const steps = body.querySelector('#tool-in').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      if (!steps.length) throw Error('Add at least one step.');
      const result = await buildSopPdf({
        title: body.querySelector('#title').value.trim(),
        owner: body.querySelector('#owner').value.trim(),
        version: body.querySelector('#version').value.trim() || '1.0',
        steps
      });
      downloadBlob(new Blob([result.bytes], { type: 'application/pdf' }), 'megaplan-sop.pdf');
      setOut(body, `Saved SOP · ${steps.length} steps · ${result.pageCount} page(s)`);
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

function barcodeMount(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="payload" placeholder="Payload" value="MEGAPLAN-1001" style="grid-column: span 2">
      <select id="fmt" class="sel">
        <option value="code128" selected>Code 128</option>
        <option value="ean13">EAN-13</option>
      </select>
    </div>
    <p class="note">Code 128 or EAN-13 PNG. EAN-13: enter 12 digits; check digit is added.</p>
    <div class="button-row"><button class="btn primary" id="run">Download barcode PNG</button></div>
    <div class="preview-stage" id="preview" style="margin-top:12px"><span class="muted">Preview</span></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = async () => {
    try {
      const payload = body.querySelector('#payload').value.trim();
      const format = body.querySelector('#fmt').value;
      const { blob, width, height, text } = await barcodePngBlob(payload, { format, moduleWidth: 2, height: 140 });
      downloadBlob(blob, `megaplan-barcode-${format}.png`);
      const url = URL.createObjectURL(blob);
      const img = document.createElement('img');
      img.src = url;
      img.alt = 'Barcode preview';
      img.style.maxWidth = '100%';
      const stage = body.querySelector('#preview');
      stage.innerHTML = '';
      stage.appendChild(img);
      setTimeout(() => URL.revokeObjectURL(url), 8000);
      setOut(body, `Saved PNG · ${width}×${height}px · ${text}`);
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

function gstMount(root, tool) {
  const body = mountShell(root, tool, calcForm(['Base amount', 'GST %']) + `
    <label class="field-label" style="margin-top:8px;display:flex;align-items:center;gap:8px;min-height:var(--tap)">
      <input type="checkbox" id="igst"> Interstate (IGST instead of CGST+SGST)
    </label>
  `);
  body.querySelector('#run').onclick = () => {
    try {
      const [base, rate] = nums(body, 2);
      const r = gstBreakdown(base, rate, body.querySelector('#igst').checked);
      setOut(body, formatGstResult(r));
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

function hraMount(root, tool) {
  const body = mountShell(root, tool, calcForm(['Basic', 'HRA received', 'Rent paid', 'Metro 1/0']));
  body.querySelector('#run').onclick = () => {
    try {
      const [basic, hra, rent, metro] = nums(body, 4);
      const r = hraExempt({ basic, hraReceived: hra, rent, metro: Boolean(metro) });
      setOut(body, [
        `Exempt (least of 3): ${money(r.exempt)}`,
        `HRA received: ${money(r.components.hraReceived)}`,
        `Rent − 10% basic: ${money(r.components.rentMinus10pctBasic)}`,
        `${metro ? 'Metro 50%' : 'Non-metro 40%'} of basic: ${money(r.components.metroOrNonMetroPct)}`,
        r.note
      ].join('\n'));
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

function formatCheckMount(root, tool, checker) {
  const body = mountShell(root, tool, textForm());
  wireLiveStats(body);
  body.querySelector('#run').onclick = () => {
    const r = checker(body.querySelector('#tool-in').value);
    setOut(body, r.message + (r.value ? `\nChecked: ${r.value}` : ''));
  };
  body.querySelector('#copy').onclick = async () => {
    await navigator.clipboard.writeText(body.querySelector('#tool-out').textContent || '');
    toast('Copied');
  };
  body.querySelector('#download-out').onclick = () => {
    const t = body.querySelector('#tool-out').textContent || '';
    downloadBlob(new Blob([t], { type: 'text/plain' }), 'megaplan-check.txt');
  };
}

/**
 * @param {Record<string, Function>} handlers
 */
export function register(handlers) {
  handlers['Invoice Maker'] = (r, t) => commercialMount(r, t, { kind: 'Invoice' });
  handlers['Invoice PDF Maker'] = (r, t) => commercialMount(r, t, { kind: 'Invoice' });
  handlers['Quotation Maker'] = (r, t) => commercialMount(r, t, { kind: 'Quotation', partyLabel: 'Quote for' });
  handlers['Receipt Maker'] = (r, t) => commercialMount(r, t, { kind: 'Receipt', partyLabel: 'Received from' });
  handlers['Purchase Order Maker'] = (r, t) => commercialMount(r, t, { kind: 'Purchase Order', partyLabel: 'Vendor' });
  handlers['Proforma Invoice'] = (r, t) => commercialMount(r, t, { kind: 'Proforma Invoice' });
  handlers['Credit Note Maker'] = (r, t) => commercialMount(r, t, { kind: 'Credit Note', partyLabel: 'Credit to' });
  handlers['Debit Note Maker'] = (r, t) => commercialMount(r, t, { kind: 'Debit Note', partyLabel: 'Debit to' });
  handlers['Payslip Maker'] = payslipMount;
  handlers['Attendance Sheet'] = attendanceMount;
  handlers['Business Card Maker'] = businessCardMount;
  handlers['Shipping Label Maker'] = shippingMount;
  handlers['SOP Maker'] = sopMount;
  handlers['Barcode Generator'] = barcodeMount;
  handlers['Barcode'] = barcodeMount;
  handlers['GST Calculator'] = gstMount;
  handlers['GST Calculator India'] = gstMount;
  handlers['HRA Calculator'] = hraMount;
  handlers['GSTIN Format Checker'] = (r, t) => formatCheckMount(r, t, gstinCheck);
  handlers['PAN Format Helper'] = (r, t) => formatCheckMount(r, t, panCheck);
}
