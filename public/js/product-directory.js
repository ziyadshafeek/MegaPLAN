/**
 * Price List CSV Cleaner — normalize a seller’s own CSV (title, price, currency, URL).
 * Replaces empty Product Directory / Product Search (no inventing prices).
 */
import { downloadText, esc, mountShell, parseCsv, setOut, toCsv, toast } from './kit.js';

const OUT_HEADERS = ['title', 'price', 'currency', 'url', 'notes'];

const HEADER_ALIASES = {
  title: ['title', 'name', 'product', 'item', 'product_name', 'product name', 'description'],
  price: ['price', 'amount', 'cost', 'mrp', 'sale_price', 'sale price', 'unit_price', 'unit price'],
  currency: ['currency', 'curr', 'ccy', 'currency_code', 'currency code'],
  url: ['url', 'link', 'product_url', 'product url', 'href', 'website'],
  notes: ['notes', 'note', 'sku', 'id', 'category', 'brand']
};

function normHeader(h) {
  return String(h || '')
    .trim()
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function headerMatches(header, aliases) {
  const n = normHeader(header);
  if (!n) return false;
  if (aliases.includes(n)) return true;
  return aliases.some(a => n === a || n.startsWith(a + ' ') || n.endsWith(' ' + a) || n.includes(' ' + a + ' '));
}

function mapHeaders(headerRow) {
  const mapped = {};
  const used = new Set();
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const idx = headerRow.findIndex((h, i) => !used.has(i) && headerMatches(h, aliases));
    if (idx >= 0) {
      mapped[field] = idx;
      used.add(idx);
    }
  }
  return mapped;
}

function parsePrice(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return { price: '', currency: '' };
  const currMatch = s.match(/(₹|rs\.?|inr|usd|eur|gbp|\$|€|£)/i);
  let currency = '';
  if (currMatch) {
    const c = currMatch[1].toUpperCase();
    if (c === '₹' || /^RS\.?$/i.test(currMatch[1]) || c === 'INR') currency = 'INR';
    else if (c === '$' || c === 'USD') currency = 'USD';
    else if (c === '€' || c === 'EUR') currency = 'EUR';
    else if (c === '£' || c === 'GBP') currency = 'GBP';
    else currency = c;
  }
  const num = s.replace(/[^0-9.,-]/g, '').replace(/,(?=\d{3}\b)/g, '');
  const normalized = num.includes('.') && num.includes(',')
    ? num.replace(/,/g, '')
    : num.replace(/,/g, '.');
  const n = Number(normalized);
  if (!Number.isFinite(n)) return { price: s, currency };
  return { price: String(Math.round(n * 100) / 100), currency };
}

function normalizeUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s.startsWith('http') ? s : `https://${s}`);
    if (!/^https?:$/.test(u.protocol)) return '';
    return u.href;
  } catch {
    return '';
  }
}

/** Pure helper for tests and the UI. */
export function cleanPriceListRows(rows) {
  if (!rows?.length) return { headers: OUT_HEADERS, rows: [], warnings: ['CSV is empty.'] };
  const header = rows[0];
  const map = mapHeaders(header);
  const warnings = [];
  if (map.title == null) warnings.push('No title/name column found — using first column.');
  if (map.price == null) warnings.push('No price column found — price left blank where missing.');

  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || !row.some(c => String(c || '').trim())) continue;
    const titleIdx = map.title != null ? map.title : 0;
    const title = String(row[titleIdx] ?? '').trim();
    if (!title) continue;
    const priceRaw = map.price != null ? row[map.price] : '';
    const parsed = parsePrice(priceRaw);
    let currency = map.currency != null ? String(row[map.currency] || '').trim().toUpperCase() : '';
    if (!currency) currency = parsed.currency || '';
    const url = map.url != null ? normalizeUrl(row[map.url]) : '';
    const notes = map.notes != null ? String(row[map.notes] || '').trim() : '';
    out.push([title, parsed.price, currency, url, notes]);
  }
  if (!out.length) warnings.push('No data rows with a title.');
  return { headers: OUT_HEADERS, rows: out, warnings };
}

export function mountPriceListCsvCleaner(root, tool) {
  const id = 'pl-' + Math.random().toString(36).slice(2, 6);
  root.innerHTML = '';
  const body = mountShell(root, tool, `
    <p class="lede">Normalize a price list you already have: title, price, currency, URL. Does not invent prices or scrape shops.</p>
    <div class="panel" style="padding:14px;max-width:900px">
      <div class="dropzone" id="${id}-drop" tabindex="0">Drop a CSV here, or choose a file</div>
      <input id="${id}-file" type="file" accept=".csv,text/csv" hidden>
      <label class="muted" for="${id}-in" style="display:block;margin-top:12px">Or paste CSV</label>
      <textarea id="${id}-in" class="input-area" rows="10" placeholder="title,price,currency,url&#10;Notebook,199,INR,https://example.com/item"></textarea>
      <div class="button-row" style="margin-top:10px">
        <button class="btn primary" id="${id}-run" type="button">Clean CSV</button>
        <button class="btn secondary" id="${id}-dl" type="button">Download cleaned</button>
        <button class="btn ghost" id="${id}-sample" type="button">Load sample</button>
      </div>
      <p class="note" style="margin-top:10px">Nationwide product search is empty — there is no authorized feed. Use this cleaner on your own list.</p>
    </div>
    <div id="${id}-warn" class="note" style="margin-top:10px;max-width:900px"></div>
    <pre id="tool-out" class="out" style="margin-top:12px;min-height:160px"></pre>
  `);

  const $ = sid => body.querySelector('#' + id + '-' + sid);
  let cleanedCsv = '';

  function readFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => { $(`in`).value = String(reader.result || ''); };
    reader.readAsText(file);
  }

  const drop = $(`drop`);
  drop.onclick = () => $(`file`).click();
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('has'); };
  drop.ondragleave = () => drop.classList.remove('has');
  drop.ondrop = e => {
    e.preventDefault();
    drop.classList.remove('has');
    readFile(e.dataTransfer?.files?.[0]);
  };
  $(`file`).onchange = () => readFile($(`file`).files?.[0]);

  $(`sample`).onclick = () => {
    $(`in`).value = toCsv([
      ['Product Name', 'MRP (₹)', 'Link'],
      ['A4 Notebook', '₹199.00', 'https://example.com/notebook'],
      ['Gel Pen Set', '120', 'example.com/pens'],
      ['Desk Lamp', '1,499 INR', 'https://shop.example/lamp']
    ]);
  };

  $(`run`).onclick = () => {
    try {
      const rows = parseCsv($(`in`).value);
      const result = cleanPriceListRows(rows);
      cleanedCsv = toCsv([result.headers, ...result.rows]);
      $(`warn`).innerHTML = result.warnings.length
        ? result.warnings.map(w => esc(w)).join('<br>')
        : `${result.rows.length} rows normalized.`;
      setOut(body, cleanedCsv || '(no rows)');
      toast(`${result.rows.length} rows cleaned`);
    } catch (e) {
      cleanedCsv = '';
      setOut(body, `Clean failed: ${e.message}`);
      toast(e.message);
    }
  };

  $(`dl`).onclick = () => {
    if (!cleanedCsv) return toast('Clean a CSV first');
    downloadText(cleanedCsv + '\n', 'megaplan-price-list.csv', 'text/csv;charset=utf-8');
    toast('Downloaded');
  };
}

/** Legacy empty product directory — points people at the CSV cleaner. */
export function mountProductDirectory(root, tool) {
  mountPriceListCsvCleaner(root, {
    ...tool,
    title: tool?.title?.includes('Price') ? tool.title : 'Price List CSV Cleaner'
  });
}

/** @param {Record<string, Function>} handlers */
export function register(handlers) {
  handlers['Price List CSV Cleaner'] = mountPriceListCsvCleaner;
  handlers['Product Directory — Nationwide (Limited)'] = mountProductDirectory;
  handlers['Product Search — Retail Sources (Limited)'] = mountProductDirectory;
}
