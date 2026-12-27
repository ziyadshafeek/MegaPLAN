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
  { key: 'off', host: 'world.openfoodfacts.org', label: 'Open Food Facts', license: 'ODbL' },
  { key: 'obf', host: 'world.openbeautyfacts.org', label: 'Open Beauty Facts', license: 'ODbL' },
  { key: 'opf', host: 'world.openproductsfacts.org', label: 'Open Products Facts', license: 'ODbL' }
];

export const SOURCE_PLAN = [
  ...OFF_HOSTS.map(x => ({ ...x, kind: 'off' })),
  { key: 'ol', kind: 'openlibrary', label: 'Open Library', license: 'CC0' },
  { key: 'wd', kind: 'wikidata', label: 'Wikidata', license: 'CC0' }
];

export const DRY_SEED_RECORDS = [
  { id: 'off:8901030865655', title: 'Maggi 2-Minute Noodles Masala', brand: 'Maggi,Nestlé', category: 'en:noodles', barcode: '8901030865655', countries: 'en:india', source: 'Open Food Facts', license: 'ODbL', url: 'https://in.openfoodfacts.org/product/8901030865655', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'off:8901491101837', title: 'Amul Butter', brand: 'Amul', category: 'en:dairies', barcode: '8901491101837', countries: 'en:india', source: 'Open Food Facts', license: 'ODbL', url: 'https://in.openfoodfacts.org/product/8901491101837', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'off:8906018818337', title: 'Britannia Good Day Cashew Cookies', brand: 'Britannia', category: 'en:biscuits', barcode: '8906018818337', countries: 'en:india', source: 'Open Food Facts', license: 'ODbL', url: 'https://in.openfoodfacts.org/product/8906018818337', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'off:8901030535333', title: 'Lay\'s India\'s Magic Masala', brand: 'Lay\'s', category: 'en:chips', barcode: '8901030535333', countries: 'en:india', source: 'Open Food Facts', license: 'ODbL', url: 'https://in.openfoodfacts.org/product/8901030535333', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'obf:8901030890123', title: 'Himalaya Neem Face Wash', brand: 'Himalaya', category: 'en:face-washes', barcode: '8901030890123', countries: 'en:india', source: 'Open Beauty Facts', license: 'ODbL', url: 'https://world.openbeautyfacts.org/product/8901030890123', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'opf:8901234567890', title: 'Steel water bottle 1L', brand: 'Milton', category: 'en:kitchenware', barcode: '8901234567890', countries: 'en:india', source: 'Open Products Facts', license: 'ODbL', url: 'https://world.openproductsfacts.org/product/8901234567890', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'ol:/works/OL45804W', title: 'The Guide', brand: 'R.K. Narayan', category: 'India', barcode: '', countries: 'India', source: 'Open Library', license: 'CC0', url: 'https://openlibrary.org/works/OL45804W', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'ol:/works/OL45883W', title: 'Midnight\'s Children', brand: 'Salman Rushdie', category: 'India', barcode: '', countries: 'India', source: 'Open Library', license: 'CC0', url: 'https://openlibrary.org/works/OL45883W', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'wd:Q4660934', title: 'Aavin', brand: 'Aavin', category: 'brand', barcode: '', countries: 'India', source: 'Wikidata', license: 'CC0', url: 'https://www.wikidata.org/wiki/Q4660934', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'wd:Q3527553', title: 'Tata Consumer Products', brand: 'Tata Consumer Products', category: 'brand', barcode: '', countries: 'India', source: 'Wikidata', license: 'CC0', url: 'https://www.wikidata.org/wiki/Q3527553', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'off:8901491100127', title: 'Amul Taaza Toned Milk', brand: 'Amul', category: 'en:milks', barcode: '8901491100127', countries: 'en:india', source: 'Open Food Facts', license: 'ODbL', url: 'https://in.openfoodfacts.org/product/8901491100127', indexedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'off:8906001216190', title: 'Parle-G Gold Glucose Biscuits', brand: 'Parle', category: 'en:biscuits', barcode: '8906001216190', countries: 'en:india', source: 'Open Food Facts', license: 'ODbL', url: 'https://in.openfoodfacts.org/product/8906001216190', indexedAt: '2026-12-01T00:00:00.000Z' }
];

const read = (p, fallback) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } };

function atomicJSON(filename, object) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const tmp = `${filename}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(object, null, 2) + '\n');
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
    category: 'India',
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

function loadDistinctFromShards(shardDir) {
  const unique = new Map();
  const sourceCounts = {};
  const categoryCounts = {};
  if (!fs.existsSync(shardDir)) return { unique, sourceCounts, categoryCounts, shardCount: 0 };
  const names = fs.readdirSync(shardDir).filter(x => x.endsWith('.json')).sort();
  for (const name of names) {
    const shard = read(path.join(shardDir, name), {});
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
  return { unique, sourceCounts, categoryCounts, shardCount: names.length };
}

function rebuildIndex(dir, publicDir, cursor, unique, sourceCounts, categoryCounts, shardCount) {
  const indexPath = path.join(dir, 'index.json');
  const prev = read(indexPath, {});
  const products = [...unique.values()].slice(-500);
  const index = {
    totalProducts: unique.size,
    totalCategories: Object.keys(categoryCounts).length,
    lastScannedAt: cursor.lastSuccessAt,
    categories: categoryCounts,
    sources: sourceCounts,
    priceRanges: {},
    ratingRanges: {},
    products,
    source: 'Open-licensed product metadata (Open Food/Beauty/Products Facts ODbL; Open Library & Wikidata CC0). No retailer prices.',
    attribution: 'Open Food Facts contributors (ODbL); Open Beauty Facts; Open Products Facts; Internet Archive Open Library (CC0); Wikidata (CC0).',
    coverage: {
      kind: 'bounded-open-sample',
      distinctRecords: unique.size,
      shards: shardCount,
      sourceSlots: SOURCE_PLAN.length,
      pagesCompleted: cursor.pagesCompleted || 0,
      mode: cursor.lastMode || 'auto'
    }
  };
  atomicJSON(indexPath, index);
  atomicJSON(path.join(publicDir, 'index.json'), index);
  if (shardCount) {
    const pubShards = path.join(publicDir, 'shards');
    fs.mkdirSync(pubShards, { recursive: true });
    const seedOnly = path.join(shardDir(dir), 'seed.json');
    if (fs.existsSync(seedOnly)) {
      fs.copyFileSync(seedOnly, path.join(pubShards, 'seed.json'));
    }
  }
}

function shardDir(dir) {
  return path.join(dir, 'shards');
}

export function ensureDrySeed({ dir, publicDir, now = () => new Date().toISOString() }) {
  const shards = shardDir(dir);
  fs.mkdirSync(shards, { recursive: true });
  fs.mkdirSync(publicDir, { recursive: true });
  const records = DRY_SEED_RECORDS.map(r => ({ ...r, indexedAt: r.indexedAt || now() }));
  if (!fs.existsSync(path.join(shards, 'seed.json'))) {
    atomicJSON(path.join(shards, 'seed.json'), {
      source: 'MegaPLAN compact open-licensed dev seed (no network)',
      page: 0,
      records
    });
  }
  const cursorPath = path.join(dir, 'cursor.json');
  const cursor = read(cursorPath, { sourceIndex: 0, page: 1, pagesCompleted: 0, lastSuccessAt: null, bulkCompletedAt: null });
  if (!cursor.lastSuccessAt) {
    cursor.lastSuccessAt = now();
    cursor.lastMode = 'seed';
    atomicJSON(cursorPath, cursor);
  }
  const { unique, sourceCounts, categoryCounts, shardCount } = loadDistinctFromShards(shards);
  rebuildIndex(dir, publicDir, cursor, unique, sourceCounts, categoryCounts, shardCount);
  return { distinct: unique.size, seeded: true, mode: 'seed', completed: 0, added: 0, cursor: { ...cursor } };
}

function pagesForMode(mode, override) {
  if (override) return override;
  if (mode === 'bulk') return 4;
  if (mode === 'refresh') return 2;
  return 2;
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
  const indexPath = path.join(dir, 'index.json');
  const cursorPath = path.join(dir, 'cursor.json');
  const cursor = read(cursorPath, { sourceIndex: 0, page: 1, pagesCompleted: 0, lastSuccessAt: null, bulkCompletedAt: null });
  const existing = loadDistinctFromShards(shardPath);
  let resolvedMode = mode;
  if (resolvedMode === 'auto') {
    resolvedMode = (!existing.unique.size && !cursor.bulkCompletedAt) ? 'bulk' : 'refresh';
  }
  const pageBudget = pagesForMode(resolvedMode, pagesOverride ?? (process.env.PRODUCT_PAGES ? Number(process.env.PRODUCT_PAGES) : null));
  if (!Number.isInteger(pageBudget) || pageBudget < 1 || pageBudget > 20) throw Error('Invalid collection plan (1–20 pages per run).');

  cursor.lastMode = resolvedMode;
  let completed = 0;
  let added = 0;

  for (let i = 0; i < pageBudget; i++) {
    const si = cursor.sourceIndex % SOURCE_PLAN.length;
    const meta = SOURCE_PLAN[si];
    const page = cursor.page || 1;
    let records = [];
    try {
      if (meta.kind === 'off') {
        const body = await fetchProductPage(offSearchUrl(meta.host, page), { fetchImpl, delay });
        if (!Array.isArray(body.products)) throw Error('No verified OFF products array');
        records = body.products.map(row => productFromOff(row, meta, now())).filter(Boolean);
        const shortPage = records.length === 0 || body.products.length < PAGE_SIZE_OFF;
        if (shortPage) {
          cursor.sourceIndex = (si + 1) % SOURCE_PLAN.length;
          cursor.page = 1;
        } else cursor.page = page + 1;
      } else if (meta.kind === 'openlibrary') {
        const body = await fetchProductPage(openLibraryUrl(page), { fetchImpl, delay });
        if (!Array.isArray(body.docs)) throw Error('No verified Open Library docs array');
        records = body.docs.map(doc => productFromOpenLibrary(doc, now())).filter(Boolean);
        const shortPage = records.length === 0 || body.docs.length < PAGE_SIZE_OL;
        if (shortPage) {
          cursor.sourceIndex = (si + 1) % SOURCE_PLAN.length;
          cursor.page = 1;
        } else cursor.page = page + 1;
      } else if (meta.kind === 'wikidata') {
        const offset = (page - 1) * PAGE_SIZE_WD;
        const body = await fetchProductPage(wikidataSparqlUrl(offset), { fetchImpl, delay });
        const bindings = body?.results?.bindings;
        if (!Array.isArray(bindings)) throw Error('No verified Wikidata bindings array');
        records = bindings.map(b => productFromWikidata(b, now())).filter(Boolean);
        const shortPage = bindings.length < PAGE_SIZE_WD;
        if (shortPage) {
          cursor.sourceIndex = (si + 1) % SOURCE_PLAN.length;
          cursor.page = 1;
        } else cursor.page = page + 1;
      }

      const name = shardName(si, page);
      const existingShards = fs.readdirSync(shardPath).filter(x => x.endsWith('.json')).length;
      if (existingShards >= MAX_SHARDS && !fs.existsSync(path.join(shardPath, name))) {
        throw Error(`Git snapshot cap (${MAX_SHARDS} shards) reached; configure external storage before growing further`);
      }
      if (records.length) {
        atomicJSON(path.join(shardPath, name), {
          source: meta.label,
          sourceKey: meta.key,
          page,
          records
        });
      }

      cursor.pagesCompleted = (cursor.pagesCompleted || 0) + 1;
      cursor.lastSuccessAt = now();
      cursor.lastSource = meta.label;
      if (resolvedMode === 'bulk' && si === SOURCE_PLAN.length - 1 && cursor.page === 1 && i > 0) {
        cursor.bulkCompletedAt = now();
      }

      const merged = loadDistinctFromShards(shardPath);
      rebuildIndex(dir, publicDir, cursor, merged.unique, merged.sourceCounts, merged.categoryCounts, merged.shardCount);
      atomicJSON(cursorPath, cursor);
      added += records.length;
      completed++;
    } catch (e) {
      if (!completed) throw Error(`No open product pages verified; state unchanged: ${e.message}`);
      throw Error(`Incomplete open product collection after ${completed} verified pages; partial local state retained: ${e.message}`);
    }
    if (i + 1 < pageBudget) await delay(1200);
  }

  const final = loadDistinctFromShards(shardPath);
  return {
    completed,
    added,
    distinct: final.unique.size,
    mode: resolvedMode,
    cursor: { ...cursor }
  };
}