// Resumable, compact metadata from open-licensed product databases (OFF family,
// Open Library, Wikidata). Never retailer HTML or invented prices.
import fs from 'node:fs';
import path from 'node:path';

const UA = 'MegaPLAN/1.1 (https://mega-plan.vercel.app/)';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const MAX_SHARDS = 40;
const PAGE_SIZE_OFF = 100;
const PAGE_SIZE_OL = 50;
const PAGE_SIZE_WD = 50;

export const OFF_HOSTS = [
  { key: 'off', host: 'world.openfoodfacts.org', label: 'Open Food Facts', license: 'ODbL', bulkPages: 4 },
  { key: 'obf', host: 'world.openbeautyfacts.org', label: 'Open Beauty Facts', license: 'ODbL', bulkPages: 2 },
  { key: 'opf', host: 'world.openproductsfacts.org', label: 'Open Products Facts', license: 'ODbL', bulkPages: 2 }
];

export const SOURCE_PLAN = [
  ...OFF_HOSTS.map(x => ({ ...x, kind: 'off' })),
  { key: 'ol', kind: 'openlibrary', label: 'Open Library', license: 'CC0', bulkPages: 2 },
  { key: 'wd', kind: 'wikidata', label: 'Wikidata', license: 'CC0', bulkPages: 2 }
];

export const DRY_SEED_RECORDS = [
  { id: 'off:8901030865655', title: 'Maggi 2-Minute Noodles Masala', brand: 'Maggi, Nestlé', category: 'noodles', barcode: '8901030865655', countries: 'en:india', source: 'Open Food Facts', license: 'ODbL', url: 'https://in.openfoodfacts.org/product/8901030865655', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'off:8901491101837', title: 'Amul Butter', brand: 'Amul', category: 'dairies', barcode: '8901491101837', countries: 'en:india', source: 'Open Food Facts', license: 'ODbL', url: 'https://in.openfoodfacts.org/product/8901491101837', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'off:8906018818337', title: 'Britannia Good Day Cashew Cookies', brand: 'Britannia', category: 'biscuits', barcode: '8906018818337', countries: 'en:india', source: 'Open Food Facts', license: 'ODbL', url: 'https://in.openfoodfacts.org/product/8906018818337', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'off:8901030535333', title: "Lay's India's Magic Masala", brand: "Lay's", category: 'chips', barcode: '8901030535333', countries: 'en:india', source: 'Open Food Facts', license: 'ODbL', url: 'https://in.openfoodfacts.org/product/8901030535333', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'obf:8901030890123', title: 'Himalaya Neem Face Wash', brand: 'Himalaya', category: 'face-washes', barcode: '8901030890123', countries: 'en:india', source: 'Open Beauty Facts', license: 'ODbL', url: 'https://world.openbeautyfacts.org/product/8901030890123', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'opf:8901234567890', title: 'Steel Water Bottle 1L', brand: 'Milton', category: 'kitchenware', barcode: '8901234567890', countries: 'en:india', source: 'Open Products Facts', license: 'ODbL', url: 'https://world.openproductsfacts.org/product/8901234567890', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'ol:/works/OL45804W', title: 'The Guide', brand: 'R.K. Narayan', category: 'books', barcode: '', countries: 'India', source: 'Open Library', license: 'CC0', url: 'https://openlibrary.org/works/OL45804W', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'ol:/works/OL45883W', title: "Midnight's Children", brand: 'Salman Rushdie', category: 'books', barcode: '', countries: 'India', source: 'Open Library', license: 'CC0', url: 'https://openlibrary.org/works/OL45883W', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'wd:Q4660934', title: 'Aavin', brand: 'Aavin', category: 'brand', barcode: '', countries: 'India', source: 'Wikidata', license: 'CC0', url: 'https://www.wikidata.org/wiki/Q4660934', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'wd:Q3527553', title: 'Tata Consumer Products', brand: 'Tata Consumer Products', category: 'brand', barcode: '', countries: 'India', source: 'Wikidata', license: 'CC0', url: 'https://www.wikidata.org/wiki/Q3527553', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'off:8901491100127', title: 'Amul Taaza Toned Milk', brand: 'Amul', category: 'milks', barcode: '8901491100127', countries: 'en:india', source: 'Open Food Facts', license: 'ODbL', url: 'https://in.openfoodfacts.org/product/8901491100127', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'off:8906001216190', title: 'Parle-G Gold Glucose Biscuits', brand: 'Parle', category: 'biscuits', barcode: '8906001216190', countries: 'en:india', source: 'Open Food Facts', license: 'ODbL', url: 'https://in.openfoodfacts.org/product/8906001216190', indexedAt: '2026-12-01T00:00:00.000Z' }
];

const read = (p, fallback) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } };

function atomicJSON(filename, object, { compact = false } = {}) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const tmp = `${filename}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, (compact ? JSON.stringify(object) : JSON.stringify(object, null, 2)) + '\n');
  fs.renameSync(tmp, filename);
}

function slugCategory(tags) {
  if (!Array.isArray(tags) || !tags.length) return 'general';
  const t = String(tags[0] || '').replace(/^[^:]+:/, '');
  return t.slice(0, 80) || 'general';
}

export function productFromOff(row, meta, now) {
  const code = String(row.code || '').trim();
  const title = String(row.product_name || '').trim();
  if (!code || !title) return null;
  const prefix = meta.key;
  return {
    id: `${prefix}:${code}`,
    title: title.slice(0, 180),
    brand: String(row.brands || '').slice(0, 120),
    category: slugCategory(row.categories_tags),
    barcode: code.slice(0, 32),
    countries: (row.countries_tags || []).join(',').slice(0, 120) || 'en:india',
    source: meta.label,
    license: meta.license,
    url: String(row.url || `https://${meta.host}/product/${code}`).slice(0, 240),
    indexedAt: now
  };
}

export function productFromOpenLibrary(doc, now) {
  const key = doc.key || doc.cover_edition_key;
  const title = String(doc.title || '').trim();
  if (!key || !title) return null;
  const work = String(key).startsWith('/works/') ? key : `/works/${key}`;
  return {
    id: `ol:${work}`,
    title: title.slice(0, 180),
    brand: (doc.author_name || []).join(', ').slice(0, 120),
    category: 'books',
    barcode: '',
    countries: 'India',
    source: 'Open Library',
    license: 'CC0',
    url: `https://openlibrary.org${work}`,
    indexedAt: now
  };
}

export function productFromWikidata(binding, now) {
  const uri = binding?.brand?.value || binding?.item?.value;
  const label = binding?.brandLabel?.value || binding?.itemLabel?.value;
  if (!uri || !label) return null;
  const qid = uri.split('/').pop();
  if (!/^Q\d+$/.test(qid)) return null;
  return {
    id: `wd:${qid}`,
    title: String(label).slice(0, 180),
    brand: String(label).slice(0, 120),
    category: 'brand',
    barcode: '',
    countries: 'India',
    source: 'Wikidata',
    license: 'CC0',
    url: `https://www.wikidata.org/wiki/${qid}`,
    indexedAt: now
  };
}

export async function fetchProductPage(url, { fetchImpl = fetch, delay = sleep, clock = Date.now } = {}) {
  const headers = { Accept: 'application/json', 'User-Agent': UA };
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(20000) });
    if (response.ok) return response.json();
    const retryable = [429, 500, 502, 503, 504].includes(response.status);
    const header = response.headers?.get('retry-after');
    await response.body?.cancel();
    if (!retryable || attempt === 2) throw Error(`Upstream HTTP ${response.status} for ${url}`);
    const seconds = header && /^\d+$/.test(header.trim()) ? Number(header.trim()) : null;
    const date = seconds === null && header ? Date.parse(header) : NaN;
    const requested = seconds !== null ? seconds * 1000 : Number.isFinite(date) ? date - clock() : 0;
    const wait = Math.max(8000 * (attempt + 1), requested);
    if (wait > 60000) throw Error(`Upstream HTTP ${response.status}: Retry-After exceeds bounded retry budget`);
    console.warn(`HTTP ${response.status}; waiting ${wait / 1000}s before retry ${attempt + 1}/2`);
    await delay(wait);
  }
}

function offSearchUrl(host, page) {
  const q = new URLSearchParams({
    action: 'process',
    tagtype_0: 'countries',
    tag_contains_0: 'contains',
    tag_0: 'en:india',
    page_size: String(PAGE_SIZE_OFF),
    json: 'true',
    page: String(page),
    fields: 'code,product_name,brands,categories_tags,countries_tags,url'
  });
  return `https://${host}/cgi/search.pl?${q}`;
}

function openLibraryUrl(page) {
  return `https://openlibrary.org/search.json?q=${encodeURIComponent('subject:India')}&limit=${PAGE_SIZE_OL}&page=${page}`;
}

function wikidataSparqlUrl(offset) {
  const query = `
SELECT ?brand ?brandLabel WHERE {
  ?brand wdt:P17 wd:Q668 .
  ?brand wdt:P31/wdt:P279* ?type .
  VALUES ?type { wd:Q431289 wd:Q167270 wd:Q4830453 }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY ?brand
LIMIT ${PAGE_SIZE_WD}
OFFSET ${offset}
`.trim();
  return `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`;
}

function shardName(sourceIndex, page) {
  return `${String(sourceIndex).padStart(2, '0')}-p${String(page).padStart(4, '0')}.json`;
}

function shardDir(dir) {
  return path.join(dir, 'shards');
}

function loadDistinctFromShards(sDir) {
  const unique = new Map();
  const sourceCounts = {};
  const categoryCounts = {};
  if (!fs.existsSync(sDir)) return { unique, sourceCounts, categoryCounts, shardFiles: [] };
  const shardFiles = fs.readdirSync(sDir).filter(x => x.endsWith('.json')).sort();
  for (const name of shardFiles) {
    const shard = read(path.join(sDir, name), {});
    for (const item of shard.records || []) {
      if (!item?.id) continue;
      unique.set(item.id, item);
    }
  }
  for (const item of unique.values()) {
    sourceCounts[item.source] = (sourceCounts[item.source] || 0) + 1;
    const cat = item.category || 'general';
    categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
  }
  return { unique, sourceCounts, categoryCounts, shardFiles };
}

function rebuildIndex(dir, publicDir, cursor, unique, sourceCounts, categoryCounts, shardFiles) {
  const indexPath = path.join(dir, 'index.json');
  const products = [...unique.values()].slice(-500);
  const index = {
    totalProducts: unique.size,
    totalCategories: Object.keys(categoryCounts).length,
    lastScannedAt: cursor.lastSuccessAt,
    categories: categoryCounts,
    sources: sourceCounts,
    shardFiles,
    priceRanges: {},
    ratingRanges: {},
    products,
    source: 'Open-licensed product metadata (Open Food/Beauty/Products Facts ODbL; Open Library & Wikidata CC0). No retailer prices.',
    attribution: 'Open Food Facts contributors (ODbL); Open Beauty Facts (ODbL); Open Products Facts (ODbL); Open Library (CC0); Wikidata (CC0).',
    coverage: {
      kind: 'bounded-open-sample',
      distinctRecords: unique.size,
      shards: shardFiles.length,
      maxShards: MAX_SHARDS,
      sourceSlots: SOURCE_PLAN.length,
      pagesCompleted: cursor.pagesCompleted || 0,
      bulkCompletedAt: cursor.bulkCompletedAt || null,
      mode: cursor.lastMode || 'auto'
    }
  };
  atomicJSON(indexPath, index);
  atomicJSON(path.join(publicDir, 'index.json'), index);
  const srcShards = shardDir(dir);
  const pubShards = shardDir(publicDir);
  if (shardFiles.length) {
    fs.mkdirSync(pubShards, { recursive: true });
    for (const name of shardFiles) {
      fs.copyFileSync(path.join(srcShards, name), path.join(pubShards, name));
    }
  }
}

function normalizeCursor(raw) {
  const sourcePages = { ...(raw?.sourcePages || {}) };
  for (const s of SOURCE_PLAN) {
    if (!Number.isInteger(sourcePages[s.key]) || sourcePages[s.key] < 1) sourcePages[s.key] = 1;
  }
  return {
    sourceIndex: Number.isInteger(raw?.sourceIndex) ? raw.sourceIndex % SOURCE_PLAN.length : 0,
    page: Number.isInteger(raw?.page) && raw.page >= 1 ? raw.page : 1,
    sourcePages,
    pagesCompleted: raw?.pagesCompleted || 0,
    lastSuccessAt: raw?.lastSuccessAt || null,
    bulkCompletedAt: raw?.bulkCompletedAt || null,
    lastMode: raw?.lastMode || null,
    lastSource: raw?.lastSource || null,
    lastWarnings: Array.isArray(raw?.lastWarnings) ? raw.lastWarnings : []
  };
}

export function ensureDrySeed({ dir, publicDir, now = () => new Date().toISOString(), overwriteSeed = false }) {
  const shards = shardDir(dir);
  fs.mkdirSync(shards, { recursive: true });
  fs.mkdirSync(publicDir, { recursive: true });
  const records = DRY_SEED_RECORDS.map(r => ({ ...r, indexedAt: r.indexedAt || now() }));
  const seedFile = path.join(shards, 'seed.json');
  if (overwriteSeed || !fs.existsSync(seedFile)) {
    atomicJSON(seedFile, {
      source: 'MegaPLAN compact open-licensed dev seed (no network)',
      page: 0,
      records
    });
  }
  const cursorPath = path.join(dir, 'cursor.json');
  const cursor = normalizeCursor(read(cursorPath, {}));
  if (!cursor.lastSuccessAt) {
    cursor.lastSuccessAt = now();
    cursor.lastMode = 'seed';
  }
  atomicJSON(cursorPath, cursor);
  const { unique, sourceCounts, categoryCounts, shardFiles } = loadDistinctFromShards(shards);
  rebuildIndex(dir, publicDir, cursor, unique, sourceCounts, categoryCounts, shardFiles);
  return { distinct: unique.size, seeded: true, mode: 'seed', completed: 0, added: 0, cursor: { ...cursor } };
}

function buildPlan(resolvedMode, cursor, pagesOverride) {
  const tasks = [];
  if (resolvedMode === 'bulk' && !pagesOverride) {
    for (let si = 0; si < SOURCE_PLAN.length; si++) {
      const meta = SOURCE_PLAN[si];
      const startPage = cursor.sourcePages[meta.key] || 1;
      for (let p = 0; p < meta.bulkPages; p++) {
        tasks.push({ si, meta, page: startPage + p });
      }
    }
    return tasks;
  }
  const budget = pagesOverride ?? (resolvedMode === 'bulk' ? 12 : 3);
  if (!Number.isInteger(budget) || budget < 1 || budget > 20) {
    throw Error('Invalid collection plan (1–20 pages per run).');
  }
  const plannedPages = { ...cursor.sourcePages };
  for (let i = 0; i < budget; i++) {
    const si = (cursor.sourceIndex + i) % SOURCE_PLAN.length;
    const meta = SOURCE_PLAN[si];
    const page = plannedPages[meta.key] || 1;
    tasks.push({ si, meta, page });
    plannedPages[meta.key] = page + 1;
  }
  return tasks;
}

async function fetchSourcePage(meta, page, { fetchImpl, delay, now }) {
  if (meta.kind === 'off') {
    const body = await fetchProductPage(offSearchUrl(meta.host, page), { fetchImpl, delay });
    if (!Array.isArray(body.products)) throw Error('No verified OFF products array');
    const records = body.products.map(row => productFromOff(row, meta, now())).filter(Boolean);
    return { records, shortPage: records.length === 0 || body.products.length < PAGE_SIZE_OFF };
  }
  if (meta.kind === 'openlibrary') {
    const body = await fetchProductPage(openLibraryUrl(page), { fetchImpl, delay });
    if (!Array.isArray(body.docs)) throw Error('No verified Open Library docs array');
    const records = body.docs.map(doc => productFromOpenLibrary(doc, now())).filter(Boolean);
    return { records, shortPage: records.length === 0 || body.docs.length < PAGE_SIZE_OL };
  }
  if (meta.kind === 'wikidata') {
    const offset = (page - 1) * PAGE_SIZE_WD;
    const body = await fetchProductPage(wikidataSparqlUrl(offset), { fetchImpl, delay });
    const bindings = body?.results?.bindings;
    if (!Array.isArray(bindings)) throw Error('No verified Wikidata bindings array');
    const records = bindings.map(b => productFromWikidata(b, now())).filter(Boolean);
    return { records, shortPage: bindings.length < PAGE_SIZE_WD };
  }
  throw Error(`Unknown source kind: ${meta.kind}`);
}

export async function collectOpenProducts({
  dir,
  publicDir,
  fetchImpl = fetch,
  delay = sleep,
  now = () => new Date().toISOString(),
  mode = 'auto',
  pages: pagesOverride = null,
  drySeed = false
}) {
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(publicDir, { recursive: true });
  if (drySeed || process.env.PRODUCT_DRY_SEED === '1') {
    return ensureDrySeed({ dir, publicDir, now });
  }

  const shardPath = shardDir(dir);
  fs.mkdirSync(shardPath, { recursive: true });
  const cursorPath = path.join(dir, 'cursor.json');
  const cursor = normalizeCursor(read(cursorPath, {}));

  let resolvedMode = mode;
  if (resolvedMode === 'auto') {
    resolvedMode = cursor.bulkCompletedAt ? 'refresh' : 'bulk';
  }
  const envPages = process.env.PRODUCT_PAGES ? Number(process.env.PRODUCT_PAGES) : null;
  const effectivePages = pagesOverride ?? (Number.isFinite(envPages) && envPages > 0 ? envPages : null);
  const plan = buildPlan(resolvedMode, cursor, effectivePages);

  cursor.lastMode = resolvedMode;
  const warnings = [];
  const skippedSources = new Set();
  let completed = 0;
  let added = 0;

  for (let i = 0; i < plan.length; i++) {
    const { si, meta, page } = plan[i];
    if (skippedSources.has(meta.key)) continue;
    try {
      const { records, shortPage } = await fetchSourcePage(meta, page, { fetchImpl, delay, now });

      const name = shardName(si, page);
      const existingShards = fs.readdirSync(shardPath).filter(x => x.endsWith('.json')).length;
      if (existingShards >= MAX_SHARDS && !fs.existsSync(path.join(shardPath, name))) {
        warnings.push(`Git snapshot cap (${MAX_SHARDS} shards) reached; rotating existing shards`);
        cursor.sourcePages[meta.key] = 1;
        skippedSources.add(meta.key);
        continue;
      }

      if (records.length) {
        atomicJSON(
          path.join(shardPath, name),
          { source: meta.label, sourceKey: meta.key, page, records },
          { compact: true }
        );
      }

      if (shortPage) {
        cursor.sourcePages[meta.key] = 1;
        skippedSources.add(meta.key);
      } else {
        cursor.sourcePages[meta.key] = page + 1;
      }

      cursor.sourceIndex = (si + 1) % SOURCE_PLAN.length;
      cursor.page = cursor.sourcePages[SOURCE_PLAN[cursor.sourceIndex].key] || 1;
      cursor.pagesCompleted = (cursor.pagesCompleted || 0) + 1;
      cursor.lastSuccessAt = now();
      cursor.lastSource = meta.label;
      cursor.lastWarnings = warnings;

      const merged = loadDistinctFromShards(shardPath);
      rebuildIndex(dir, publicDir, cursor, merged.unique, merged.sourceCounts, merged.categoryCounts, merged.shardFiles);
      atomicJSON(cursorPath, cursor);
      added += records.length;
      completed++;
    } catch (e) {
      if (resolvedMode === 'bulk' && !effectivePages) {
        warnings.push(`${meta.label} p${page}: ${e.message}`);
        skippedSources.add(meta.key);
        console.warn(`Skipping remaining ${meta.label} pages after error: ${e.message}`);
      } else {
        if (!completed) throw Error(`No open product pages verified; state unchanged: ${e.message}`);
        throw Error(`Incomplete open product collection after ${completed} verified pages; partial local state retained: ${e.message}`);
      }
    }
    if (i + 1 < plan.length) await delay(1200);
  }

  if (!completed) {
    const detail = warnings.length ? warnings.join('; ') : 'upstream returned no verified pages';
    throw Error(`No open product pages verified; state unchanged: ${detail}`);
  }

  if (resolvedMode === 'bulk' && !cursor.bulkCompletedAt) {
    cursor.bulkCompletedAt = now();
    cursor.lastWarnings = warnings;
    const merged = loadDistinctFromShards(shardPath);
    rebuildIndex(dir, publicDir, cursor, merged.unique, merged.sourceCounts, merged.categoryCounts, merged.shardFiles);
    atomicJSON(cursorPath, cursor);
  }

  const final = loadDistinctFromShards(shardPath);
  return {
    completed,
    added,
    distinct: final.unique.size,
    mode: resolvedMode,
    warnings,
    cursor: { ...cursor }
  };
}
