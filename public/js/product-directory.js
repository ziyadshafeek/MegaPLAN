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
      <p class="note" style="margin-top:10px">For open-licensed product metadata (Open Food Facts and similar), use Product Catalog. This cleaner only normalizes a CSV you already have — no shop scrape, no invented prices.</p>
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

/** Browse/search published open product metadata (read-only API). */
export function mountProductCatalog(root, tool) {
  const id = 'pc-' + Math.random().toString(36).slice(2, 6);
  root.innerHTML = '';
  const body = mountShell(root, tool, `
    <p class="lede">Browse and search a large India-prioritized open-licensed product snapshot (Open Food Facts family dumps, Open Library, Wikidata). Public sources only — no retailer scraping or invented prices.</p>
    <div class="studio" style="max-width:1100px;align-items:start">
      <aside class="panel" style="padding:12px;display:flex;flex-direction:column;gap:12px">
        <div>
          <b>Filter catalog</b>
          <p class="muted" style="margin:4px 0 8px;font-size:13px">Search by title, brand, category, barcode, or dataset name.</p>
          <div style="display:flex;gap:6px;margin-top:6px">
            <input id="${id}-q" class="field" placeholder="Search products or barcodes…" style="flex:1">
            <button class="btn primary" id="${id}-search" type="button">Search</button>
          </div>
          <label class="muted" for="${id}-cat" style="display:block;margin-top:10px">Category</label>
          <select id="${id}-cat" class="sel" style="width:100%;margin-top:4px">
            <option value="">All categories</option>
          </select>
          <label class="muted" for="${id}-src" style="display:block;margin-top:10px">Source dataset</label>
          <select id="${id}-src" class="sel" style="width:100%;margin-top:4px">
            <option value="">All open sources</option>
          </select>
          <div style="display:flex;gap:6px;margin-top:10px">
            <button class="btn secondary" id="${id}-cat-run" type="button" style="flex:1">Browse</button>
            <button class="btn ghost" id="${id}-reset" type="button">Reset</button>
          </div>
        </div>
        <div class="panel" style="padding:10px">
          <b>Published snapshot</b>
          <div id="${id}-progress" class="note" style="margin-top:6px">Loading…</div>
          <small id="${id}-sources" class="muted" style="display:block;margin-top:8px"></small>
        </div>
        <p id="${id}-log" class="note" style="font-size:12px">Empty results stay empty — rows and prices are never invented.</p>
      </aside>
      <div class="panel" style="padding:12px;min-height:420px;background:var(--paper-2)">
        <div id="${id}-info" class="muted">Loading catalog…</div>
        <div id="${id}-list" style="margin-top:12px;display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:10px"></div>
      </div>
    </div>
    <p class="note" style="margin-top:10px;max-width:1100px">Licenses vary by source (ODbL for Open Food/Beauty/Products Facts; CC0 for Open Library and Wikidata). Follow each dataset’s attribution terms when reusing records. For your own seller CSV, open Price List CSV Cleaner.</p>
  `);

  const $ = sid => body.querySelector('#' + id + '-' + sid);

  function renderResults(products, label) {
    $(`info`).textContent = label;
    $(`list`).innerHTML = products.length
      ? products.slice(0, 50).map(p => `
        <article class="panel" style="padding:10px">
          <b>${esc(p.title || 'Untitled')}</b>
          <div class="muted" style="margin-top:4px;font-size:13px">
            ${p.brand ? esc(p.brand) : '—'}
            ${p.category ? ` · ${esc(p.category)}` : ''}
          </div>
          ${p.barcode ? `<div class="muted" style="margin-top:4px;font-size:12px">Barcode ${esc(p.barcode)}</div>` : ''}
          <div class="muted" style="margin-top:6px;font-size:12px">${esc(p.source || 'Open dataset')}${p.license ? ` · ${esc(p.license)}` : ''}</div>
          ${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin-top:6px">Open source record</a>` : ''}
        </article>
      `).join('')
      : '<p class="muted">No products matched. Try clearing filters or run the open-data refresh workflow.</p>';
  }

  async function loadBrowse() {
    const q = $(`q`).value.trim();
    const cat = $(`cat`).value.trim();
    const src = $(`src`).value.trim();
    const params = new URLSearchParams({ action: 'browse', limit: '48' });
    if (q) params.set('q', q);
    if (cat) params.set('category', cat);
    if (src) params.set('source', src);
    $(`info`).textContent = q ? `Searching for “${q}”…` : 'Loading catalog…';
    try {
      const r = await fetch(`/api/product-directory?${params}`);
      const j = await r.json();
      if (!r.ok) throw Error(j.error || 'Catalog request failed');
      const parts = [];
      if (q) parts.push(`“${q}”`);
      if (cat) parts.push(`category ${cat}`);
      if (src) parts.push(src);
      const suffix = parts.length ? ` for ${parts.join(' · ')}` : ' in snapshot';
      const showing = j.total > j.count ? `Showing ${j.count} of ${j.total}` : `${j.count || 0} products`;
      renderResults(j.results || [], `${showing}${suffix}`);
    } catch (e) {
      $(`info`).textContent = `Browse failed: ${e.message}`;
    }
  }

  async function updateProgress() {
    try {
      const [statsRes, srcRes] = await Promise.all([
        fetch('/api/product-directory?action=stats'),
        fetch('/api/product-directory?action=sources')
      ]);
      const stats = await statsRes.json();
      const src = await srcRes.json();
      if (!stats.ok) throw Error(stats.error || 'Stats unavailable');
      const idx = stats.index || {};
      const total = idx.totalProducts || 0;
      const cats = idx.categories || {};
      const catSelect = $(`cat`);
      const keys = Object.keys(cats).sort((a, b) => (cats[b] || 0) - (cats[a] || 0) || a.localeCompare(b));
      // Keep category dropdown snappy even with huge category maps.
      const topCats = keys.slice(0, 80);
      catSelect.innerHTML =
        '<option value="">All categories</option>' +
        topCats.map(c => `<option value="${esc(c)}">${esc(c)} (${cats[c]})</option>`).join('');
      const when = idx.lastIndexedAt ? ` · updated ${esc(new Date(idx.lastIndexedAt).toLocaleDateString())}` : '';
      const bytes = idx.publishedBytes;
      const sizeNote = bytes ? ` · ${(bytes / (1024 * 1024)).toFixed(1)} MB shards` : '';
      $(`progress`).innerHTML = `<b>${esc(total)}</b> products in snapshot${when}${sizeNote}`;
      const sources = (src.ok ? src.sources : idx.sources) || [];
      const srcList = Array.isArray(sources)
        ? sources.map(s => ({ name: s.name || s.id, count: s.count })).filter(s => s.name)
        : typeof sources === 'object'
          ? Object.entries(sources).map(([name, count]) => ({ name, count }))
          : [];
      $(`src`).innerHTML =
        '<option value="">All open sources</option>' +
        srcList.map(s => `<option value="${esc(s.name)}">${esc(s.name)}${s.count != null ? ` (${s.count})` : ''}</option>`).join('');
      $(`sources`).textContent = srcList.map(s => s.name).join(', ') || 'Open Food Facts, Open Library, Wikidata.';
    } catch (e) {
      $(`progress`).textContent = e.message;
    }
  }

  $(`search`).onclick = () => {
    if (!$(`q`).value.trim() && !$(`cat`).value && !$(`src`).value) {
      toast('Showing all snapshot products');
    }
    loadBrowse();
  };
  $(`q`).addEventListener('keydown', e => { if (e.key === 'Enter') loadBrowse(); });
  $(`cat-run`).onclick = loadBrowse;
  $(`cat`).onchange = loadBrowse;
  $(`src`).onchange = loadBrowse;
  $(`reset`).onclick = () => {
    $(`q`).value = '';
    $(`cat`).value = '';
    $(`src`).value = '';
    loadBrowse();
  };
  updateProgress();
  loadBrowse();
}

/** Legacy product directory titles → open catalog (not the CSV cleaner). */
export function mountProductDirectory(root, tool) {
  mountProductCatalog(root, tool);
}

/** @param {Record<string, Function>} handlers */
export function register(handlers) {
  handlers['Price List CSV Cleaner'] = mountPriceListCsvCleaner;
  handlers['Product Catalog'] = mountProductCatalog;
  handlers['Product Directory — Nationwide (Limited)'] = mountProductDirectory;
  handlers['Product Search — Retail Sources (Limited)'] = mountProductDirectory;
}
