/**
 * MegaPLAN OCR engine (WS-D).
 *
 * Seven registry OCR tools used to share a paste-only writing assistant path.
 * This module gives them a real in-browser image reader plus deterministic
 * parsers. Customer copy never names the library or a model.
 *
 * Contract: export function register(handlers)
 */

import * as kit from './kit.js';

const { esc, mountShell, wireDrop, setOut, setProgress, fileForm, downloadText, toast } = kit;

let tesseractPromise = null;
/** @type {null | ((files: File[], opts?: object) => Promise<{pages: object[], meanConfidence: number|null}>)} */
let recognizerOverride = null;

/** Load the recogniser once and reuse it. */
export function loadRecognizer() {
  if (!tesseractPromise) {
    tesseractPromise = import('https://cdn.jsdelivr.net/npm/tesseract.js@5/+esm')
      .then(m => m.default)
      .catch(() => {
        tesseractPromise = null;
        throw new Error('Text reader failed to load. Check the network and try again.');
      });
  }
  return tesseractPromise;
}

/** Test hook: inject a stub recogniser (Node unit tests). */
export function setRecognizerOverride(fn) {
  recognizerOverride = typeof fn === 'function' ? fn : null;
}

/** Drop the cached recogniser and any stub. */
export function resetRecognizer() {
  tesseractPromise = null;
  recognizerOverride = null;
}

const moneyNum = s => {
  if (s == null) return null;
  const m = String(s).replace(/[,\s]/g, '').match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
};
const clean = s => String(s || '').replace(/[ \t]{2,}/g, ' ').trim();
const first = (text, re) => {
  const m = String(text).match(re);
  return m ? clean(m[1] ?? m[0]) : null;
};

/* ------------------------------------------------------------------ *
 * Pure parsers
 * ------------------------------------------------------------------ */

export function parseReceipt(text) {
  const t = String(text || '');
  const lines = t.split(/\r?\n/).map(clean).filter(Boolean);
  const total = moneyNum(first(t, /(?:grand\s+total|amount\s+due|total\s+due|(?<!sub)total)\s*[:\-]?\s*([$€£₹]?\s?[\d.,]+)/i));
  const tax = moneyNum(first(t, /(?:tax|vat|gst)\s*(?:[(\d][^\n]{0,18})?[:\-]?\s*([$€£₹]?\s?[\d.,]+)/i));
  const subtotal = moneyNum(first(t, /sub\s*-?\s*total\s*[:\-]?\s*([$€£₹]?\s?[\d.,]+)/i));
  const date = first(t, /\b(\d{4}-\d{2}-\d{2}|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4})\b/);
  const time = first(t, /\b(\d{1,2}:\d{2}(?::\d{2})?\s?(?:am|pm)?)\b/i);
  const pay = first(t, /(?:paid\s+by|card|visa|mastercard|amex|upi|cash)\s*[:\-]?\s*([\w\s*]{2,24})/i);
  const items = [];
  for (const line of lines) {
    if (/(sub\s*-?\s*total|grand\s*total|total|tax|vat|gst|igst|change|amount\s*(?:due|paid)|net\s*amount|balance|cash|thank|paid)/i.test(line)) continue;
    if (/^(?:description|item|particulars?|product|sl\.?|s\.?no|qty|quantity|rate|price|unit|amount|total|invoice|order|hsn|taxable)\b/i.test(line)) continue;
    const m = line.match(/^(?:(\d+(?:\.\d+)?)\s*[x×]\s*)?(.+?)\s*([$€£₹]?\s?[\d.,]+)$/);
    if (!m) continue;
    let qty = m[1] ? Number(m[1]) : null;
    let name = clean(m[2]);
    const amount = moneyNum(m[3]);
    if (amount == null) continue;
    const two = name.match(/^(.*?)\s+([$€£₹]?\s?[\d.,]+)\s+([$€£₹]?\s?[\d.,]+)$/);
    const one = two ? null : name.match(/^(.*?)\s+([$€£₹]?\s?[\d.,]+)$/);
    if (two) {
      name = clean(two[1]);
      const q = moneyNum(two[2]);
      if (q != null) qty = q;
    } else if (one) {
      name = clean(one[1]);
      const q = moneyNum(one[2]);
      if (q != null && q > 0 && Number((amount / q).toFixed(2)) > 0) qty = q;
    }
    if (/[A-Za-z]{2,}\s*:/.test(name) || /[A-Za-z]{2,}\s*:/.test(line)) continue;
    if (name.length < 2 || /^\d+$/.test(name)) continue;
    const q = qty == null ? 1 : qty;
    items.push({ name, qty: q, lineTotal: amount, unitPrice: q > 1 ? Number((amount / q).toFixed(2)) : amount });
  }
  return {
    merchant: first(t, /(?:^|\n)\s*([A-Z][A-Za-z&'.\- ]{3,40}(?:Store|Mart|Cafe|Café|Restaurant|Hotel|Shop|Market|Bakery|Hospital|Pharmacy|Ltd|Inc)?)\s*(?:\n|$)/)
      || lines[0] || null,
    date,
    time,
    paymentMethod: pay,
    items: items.slice(0, 40),
    subtotal,
    tax,
    total
  };
}

export function parseInvoice(text) {
  const t = String(text || '');
  const r = parseReceipt(t);
  const invoiceNo = first(t, /(?:invoice\s*(?:no\.?|number|#)|inv\s*#)\s*[:\-]?\s*([A-Z0-9\/\-]{3,24})/i);
  const billTo = first(t, /bill\s*to\s*[:\-]?\s*([^\n]{3,40})/i);
  const shipTo = first(t, /ship\s*to\s*[:\-]?\s*([^\n]{3,40})/i);
  const po = first(t, /(?:p\.?o\.?|purchase\s*order)\s*(?:no\.?|number|#)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\/\-]{1,23})/i)
    || first(t, /p\.?o\.?\s*[:\-]\s*([A-Z0-9][A-Z0-9\/\-]{1,23})/i);
  const dueDate = first(t, /(?:due\s*date|payment\s*due)\s*[:\-]?\s*([\d]{1,4}[\/.-][\d]{1,2}[\/.-][\d]{2,4}|\w+\s+\d{1,2},?\s+\d{4})/i);
  const net = moneyNum(first(t, /(?:net\s*amount|amount\s*payable|sub\s*-?\s*total)\s*[:\-]?\s*([$€£₹]?\s?[\d.,]+)/i));
  return {
    invoiceNumber: invoiceNo,
    supplier: r.merchant,
    billTo,
    shipTo,
    purchaseOrder: po,
    invoiceDate: r.date,
    dueDate,
    currency: (String(t).match(/[$€£₹]/) || [null])[0],
    lineItems: r.items.map(i => ({ description: i.name, qty: i.qty, unitPrice: i.unitPrice, amount: i.lineTotal })),
    subtotal: r.subtotal,
    tax: r.tax,
    netAmount: net ?? r.total,
    total: r.total
  };
}

export function parseTable(text) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const rows = [];
  for (const line of lines) {
    const cells = line
      .replace(/^[|\s]+|[|\s]+$/g, '')
      .split(/\s{2,}|\s*\|\s*|\t+/)
      .map(clean)
      .filter(c => c && !/^[-=_:.]+$/.test(c));
    if (cells.length >= 2) rows.push(cells);
  }
  if (!rows.length) return null;
  const width = Math.max(...rows.map(r => r.length));
  const kept = rows.filter(r => r.length >= Math.max(2, width - 1));
  const header = kept[0];
  const body = kept.slice(1);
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

const FIELD_ALIASES = {
  name: ['name', 'full name', 'applicant name', 'candidate name', 'student name', 'employee name'],
  date: ['date', 'date of birth', 'dob', 'birth date'],
  address: ['address', 'residential address', 'address line 1', 'street'],
  city: ['city', 'town', 'district'],
  state: ['state', 'province', 'region'],
  country: ['country', 'nation'],
  pincode: ['pin', 'pincode', 'pin code', 'postal code', 'zip'],
  phone: ['phone', 'mobile', 'contact', 'contact number', 'telephone'],
  email: ['email', 'e-mail', 'mail'],
  idNumber: ['id', 'id number', 'aadhaar', 'aadhar', 'pan', 'passport no', 'licence no', 'license no', 'reference no', 'employee id', 'roll no'],
  institution: ['institution', 'organisation', 'organization', 'company', 'school', 'college', 'university'],
  designation: ['designation', 'role', 'position', 'title', 'occupation'],
  dateOfIssue: ['date of issue', 'issued on', 'issue date'],
  expiry: ['expiry', 'expiry date', 'valid till', 'valid up to'],
  guardian: ['guardian', 'parent', 'father', 'mother']
};

export function maskId(value) {
  if (!value) return value;
  const digits = String(value).replace(/\D/g, '');
  if (digits.length >= 4) return `•••••${digits.slice(-4)}`;
  return '••••';
}

export function parseForm(text) {
  const t = String(text || '');
  const out = {};
  for (const [key, aliases] of Object.entries(FIELD_ALIASES)) {
    let found = null;
    for (const alias of aliases) {
      const re = new RegExp(`(?:^|\\n)[ \\t]*${alias.replace(/\s+/g, '[ \\t]+')}[ \\t]*[:\\-][ \\t]*([^\\n]{1,60})`, 'i');
      const m = t.match(re);
      if (m && clean(m[1])) { found = clean(m[1]); break; }
    }
    if (found) out[key] = key === 'idNumber' ? maskId(found) : found;
  }
  const empties = Object.entries(FIELD_ALIASES)
    .filter(([k]) => !(k in out)).map(([k]) => k);
  return { fields: out, blankFields: empties, complete: empties.length === 0 };
}

const ID_PATTERNS = [
  { type: 'passport', re: /\bpassport\b/gi, label: 'Passport' },
  { type: 'aadhaar', re: /\baadhaar\b|\buidai\b/gi, label: 'Aadhaar card' },
  { type: 'pan', re: /\bpan\s*(?:card|no)\b|\bincome\s*tax\b/gi, label: 'PAN card' },
  { type: 'driving-licence', re: /\bdriving\s*licen[cs]e\b/gi, label: 'Driving licence' },
  { type: 'voter-id', re: /\bvoter\s*(?:id|identity)|\belectors?\s*photo\b/gi, label: 'Voter ID' },
  { type: 'national-id', re: /\bnational\s*(?:id|identity)\b/gi, label: 'National ID' },
  { type: 'medical-prescription', re: /\b(?:rx|prescription|tab\.?|tablet|capsule|dose|daily|bd|od|before\s+food|after\s+food)\b/gi, label: 'Medical prescription or medicine slip', weight: 2 },
  { type: 'bank-statement', re: /\b(?:account\s*(?:number|no)|iban|closing\s+balance|statement\s*period)\b/gi, label: 'Bank statement', weight: 2 },
  { type: 'utility-bill', re: /\b(?:electricity\s*bill|water\s*bill|gas\s*bill|bill\s*amount)\b/gi, label: 'Utility bill', weight: 2 },
  { type: 'invoice', re: /\b(?:tax\s*invoice|invoice\s*(?:no|number|#)|gstin|amount\s*due)\b/gi, label: 'Invoice', weight: 2 },
  { type: 'receipt', re: /\b(?:receipt|thank\s*you|cashier|paid\s*by)\b/gi, label: 'Receipt' },
  { type: 'resume', re: /\b(?:curriculum\s*vitae|work\s*experience|professional\s+summary)\b/gi, label: 'Résumé' },
  { type: 'report', re: /\b(?:abstract|methodology|references|bibliography)\b/gi, label: 'Report or paper' },
  { type: 'screenshot', re: /\b(?:notifications|battery|wifi)\b/gi, label: 'Phone screenshot' }
];

const FORM_LABEL = new RegExp(
  `(?:^|\\n)[ \\t]*(?:${Object.values(FIELD_ALIASES).flat().map(a => a.replace(/\s+/g, '[ \\t]+')).join('|')})[ \\t]*[:\\-]`,
  'gi'
);

export function classifyDocument(text) {
  const t = String(text || '');
  if (t.replace(/\s/g, '').length < 12) {
    return { primary: null, confidence: 0, candidates: [], reason: 'Too little text to classify.' };
  }
  const scored = ID_PATTERNS.map(p => ({ ...p, score: (t.match(p.re) || []).length * (p.weight || 1) }))
    .filter(p => p.score > 0);
  const labels = (t.match(FORM_LABEL) || []).length;
  if (labels >= 3) scored.push({ type: 'form', label: 'Form', score: labels });
  if (!scored.length) {
    return { primary: null, confidence: 0, candidates: [], reason: 'No matching document type.' };
  }
  scored.sort((a, b) => b.score - a.score);
  const total = scored.reduce((n, p) => n + p.score, 0);
  return {
    primary: scored[0].label,
    confidence: Number((scored[0].score / total).toFixed(2)),
    candidates: scored.slice(0, 4).map(p => ({ label: p.label, score: p.score })),
    reason: `${scored[0].score} cue(s) matched.`
  };
}

export function documentToJson(pages) {
  const list = (pages || []).map((p, i) => ({
    page: i + 1,
    file: p.name || null,
    characters: (p.text || '').length,
    words: (p.text || '').split(/\s+/).filter(Boolean).length,
    classification: classifyDocument(p.text).primary,
    text: p.text || ''
  }));
  return {
    pages: list,
    totalCharacters: list.reduce((n, p) => n + p.characters, 0),
    form: list.length === 1 ? parseForm(list[0].text).fields : null,
    note: 'Read on this device. Blank fields stay blank.'
  };
}

/**
 * Recognise one or more images.
 * @param {File[]|Blob[]} files
 * @param {{lang?: string, onProgress?: (p: number, note: string) => void}} [opts]
 */
export async function recognizeImages(files, opts = {}) {
  const list = (files || []).filter(Boolean);
  if (!list.length) throw new Error('Choose at least one image.');
  if (recognizerOverride) return recognizerOverride(list, opts);

  const Tesseract = await loadRecognizer();
  const pages = [];
  for (let i = 0; i < list.length; i++) {
    opts.onProgress?.(Math.round(i / list.length * 100), `Reading image ${i + 1} of ${list.length}…`);
    const { data } = await Tesseract.recognize(list[i], opts.lang || 'eng');
    pages.push({
      name: list[i].name || `image-${i + 1}`,
      text: (data.text || '').trim(),
      confidence: typeof data.confidence === 'number' ? Math.round(data.confidence) : null
    });
  }
  const scored = pages.filter(p => p.confidence != null);
  return {
    pages,
    meanConfidence: scored.length ? Math.round(scored.reduce((n, p) => n + p.confidence, 0) / scored.length) : null
  };
}

export function ocrReadout(res) {
  const empty = (res.pages || []).filter(p => !p.text);
  const head = `Read ${res.pages.length} image(s)`
    + (res.meanConfidence != null ? ` · average confidence ${res.meanConfidence}%` : '');
  const warn = empty.length
    ? `\n\nNo text in: ${empty.map(p => p.name).join(', ')}.`
    : '';
  return head + warn;
}

function mountOcrFile(root, tool, opts, runner) {
  const body = mountShell(root, tool, fileForm({
    accept: opts.accept || 'image/*',
    multiple: !!opts.multiple,
    label: opts.label || 'Choose image(s)',
    run: opts.run || 'Read text',
    extra: `<p class="note">${esc(opts.note || 'Image stays on this device.')}</p>${opts.extra || ''}`
  }));
  const drop = wireDrop(body);
  body.querySelector('#run').onclick = async () => {
    try {
      setProgress(body, 10, 'Reading…');
      setOut(body, 'Reading…');
      const out = await runner(drop.getFiles(), body, pct => setProgress(body, pct, 'Reading…'));
      setOut(body, out);
      setProgress(body, 100, 'Done');
      setTimeout(() => setProgress(body, null), 700);
    } catch (e) {
      setProgress(body, null);
      setOut(body, 'Error: ' + e.message);
    }
  };
  body.querySelector('#tool-out')?.insertAdjacentHTML('afterend',
    `<div class="button-row" style="margin-top:8px"><button class="btn secondary" type="button" id="copy-ocr">Copy result</button><button class="btn ghost" type="button" id="dl-ocr">Download</button></div>`);
  body.querySelector('#copy-ocr')?.addEventListener('click', async () => {
    await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
    toast('Copied');
  });
  body.querySelector('#dl-ocr')?.addEventListener('click', () => {
    downloadText(body.querySelector('#tool-out').textContent || '', 'megaplan-ocr.txt');
  });
  return body;
}

/** Titles this module owns. */
export const OCR_TITLES = [
  'OCR Image to Text',
  'Handwriting OCR',
  'Receipt OCR',
  'Invoice OCR',
  'Table OCR',
  'Form OCR',
  'ID Document OCR',
  'Document Classifier',
  'Document JSON Extractor'
];

/**
 * @param {Record<string, Function>} handlers
 */
export function register(handlers) {
  handlers['OCR Image to Text'] = (r, t) => mountOcrFile(r, t, {
    multiple: true,
    label: 'Choose image(s)',
    run: 'Read text',
    note: 'Reads text from the image on this device.'
  }, async (files, _body, onProgress) => {
    const res = await recognizeImages(files, { onProgress });
    return `${ocrReadout(res)}\n\n${res.pages.map(p => `--- ${p.name} ---\n${p.text || '(no text)'}`).join('\n\n')}`;
  });

  handlers['Handwriting OCR'] = (r, t) => mountOcrFile(r, t, {
    multiple: true,
    label: 'Choose handwriting photo',
    run: 'Read handwriting',
    note: 'Reads handwriting. Check names and numbers against the page.'
  }, async (files, _body, onProgress) => {
    const res = await recognizeImages(files, { lang: 'eng', onProgress });
    const joined = res.pages.map(p => p.text).filter(Boolean).join('\n\n');
    if (!joined) throw new Error('No text found. Use a clear, well-lit photo.');
    const tidied = joined
      .replace(/([a-z])\s+([a-z]{1,3})\s+([a-z]{1,3})\b/g, '$1$2$3')
      .replace(/([.!?])\s+([a-z])/g, (_m, p, c) => p + ' ' + c.toUpperCase())
      .replace(/\n{3,}/g, '\n\n');
    return `${ocrReadout(res)}\n\n${tidied}`;
  });

  handlers['Receipt OCR'] = (r, t) => mountOcrFile(r, t, {
    multiple: false,
    label: 'Choose receipt photo',
    run: 'Read receipt',
    note: 'Pulls merchant, date, items and totals into JSON.'
  }, async (files, _body, onProgress) => {
    const res = await recognizeImages(files, { onProgress });
    const text = res.pages[0]?.text || '';
    if (!text) throw new Error('No text found. Photograph the full receipt flat.');
    return `${ocrReadout(res)}\n\n${JSON.stringify(parseReceipt(text), null, 2)}\n\nRaw text:\n${text}`;
  });

  handlers['Invoice OCR'] = (r, t) => mountOcrFile(r, t, {
    multiple: false,
    label: 'Choose invoice photo',
    run: 'Read invoice',
    note: 'Pulls invoice number, parties, line items and totals into JSON.'
  }, async (files, _body, onProgress) => {
    const res = await recognizeImages(files, { onProgress });
    const text = res.pages[0]?.text || '';
    if (!text) throw new Error('No text found. Photograph the invoice flat.');
    return `${ocrReadout(res)}\n\n${JSON.stringify(parseInvoice(text), null, 2)}\n\nRaw text:\n${text}`;
  });

  handlers['Table OCR'] = (r, t) => mountOcrFile(r, t, {
    multiple: true,
    label: 'Choose table image(s)',
    run: 'Read table',
    note: 'Converts aligned columns into a markdown table.'
  }, async (files, _body, onProgress) => {
    const res = await recognizeImages(files, { onProgress });
    const blocks = res.pages.map(p => parseTable(p.text)).filter(Boolean);
    if (!blocks.length) throw new Error('No table found. Columns need to line up in the photo.');
    return blocks.map((b, i) => `--- table ${i + 1} (${b.rows.length} row(s), ${b.header.length} column(s)) ---\n${b.markdown}`).join('\n\n');
  });

  handlers['Form OCR'] = (r, t) => mountOcrFile(r, t, {
    multiple: false,
    label: 'Choose form photo',
    run: 'Read fields',
    note: 'Reads labelled fields. ID numbers keep only the last 4 digits.'
  }, async (files, _body, onProgress) => {
    const res = await recognizeImages(files, { onProgress });
    const text = res.pages[0]?.text || '';
    if (!text) throw new Error('No text found.');
    const f = parseForm(text);
    const found = Object.entries(f.fields).map(([k, v]) => `${k}: ${v}`).join('\n') || '(none)';
    return `${ocrReadout(res)}\n\nFields:\n${found}\n\nBlank: ${f.blankFields.join(', ') || 'none'}\n\n${JSON.stringify(f, null, 2)}`;
  });

  handlers['ID Document OCR'] = (r, t) => mountOcrFile(r, t, {
    multiple: false,
    label: 'Choose ID photo',
    run: 'Read labels',
    note: 'Reads labels only. ID numbers keep the last 4 digits. Image stays here.'
  }, async (files, _body, onProgress) => {
    const res = await recognizeImages(files, { onProgress });
    const text = res.pages[0]?.text || '';
    if (!text) throw new Error('No text found.');
    const f = parseForm(text);
    const keep = ['name', 'date', 'address', 'city', 'state', 'country', 'pincode', 'institution', 'designation', 'expiry', 'dateOfIssue'];
    const out = Object.fromEntries(keep.filter(k => f.fields[k]).map(k => [k, f.fields[k]]));
    if (f.fields.idNumber) out.idNumberMasked = f.fields.idNumber;
    const cls = classifyDocument(text);
    return `${ocrReadout(res)}\nType: ${cls.primary || 'unknown'} (${Math.round((cls.confidence || 0) * 100)}%)\n\n${JSON.stringify(out, null, 2)}`;
  });

  handlers['Document Classifier'] = (r, t) => mountOcrFile(r, t, {
    multiple: false,
    label: 'Choose document photo',
    run: 'Classify',
    note: 'Scores document types from the text found in the image.'
  }, async (files, _body, onProgress) => {
    const res = await recognizeImages(files, { onProgress });
    const text = res.pages[0]?.text || '';
    const c = classifyDocument(text);
    return `${ocrReadout(res)}\n\n${JSON.stringify(c, null, 2)}\n\nRaw text:\n${text || '(none)'}`;
  });

  handlers['Document JSON Extractor'] = (r, t) => mountOcrFile(r, t, {
    multiple: true,
    label: 'Choose image page(s)',
    run: 'Extract JSON',
    note: 'Per-page JSON of the text found in each image.'
  }, async (files, _body, onProgress) => {
    const res = await recognizeImages(files, { onProgress });
    return JSON.stringify(documentToJson(res.pages), null, 2);
  });
}
