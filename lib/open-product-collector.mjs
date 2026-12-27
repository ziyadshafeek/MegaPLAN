// Large India-prioritized open-licensed product harvest.
// Bulk mode streams OFF/OBF/OPF CSV dumps (ODbL); refresh uses bounded API pages.
// Open Library + Wikidata fill more CC0 rows. Never retailer HTML or invented prices.
import fs from 'node:fs';
import path from 'node:path';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { fetchWithRetries, isTransientNetworkError, preferIpv4 } from './http-retry.mjs';

const UA = 'MegaPLAN/1.1 (https://mega-plan.vercel.app/)';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export const MAX_SHARDS = 80;
export const SHARD_SIZE = 1000;
export const MAX_PUBLISH_BYTES = 18 * 1024 * 1024; // ~18 MB shard budget
export const MAX_PRODUCTS = 70000;

const PAGE_SIZE_OFF_API = 100;
const PAGE_SIZE_OL = 100;
const PAGE_SIZE_WD = 200;

export const DUMP_SOURCES = [
  {
    key: 'off',
    kind: 'dump',
    label: 'Open Food Facts',
    license: 'ODbL',
    host: 'world.openfoodfacts.org',
    dumpUrl: 'https://openfoodfacts-ds.s3.eu-west-3.amazonaws.com/en.openfoodfacts.org.products.csv.gz',
    apiHost: 'world.openfoodfacts.org'
  },
  {
    key: 'obf',
    kind: 'dump',
    label: 'Open Beauty Facts',
    license: 'ODbL',
    host: 'world.openbeautyfacts.org',
    dumpUrl: 'https://static.openbeautyfacts.org/data/en.openbeautyfacts.org.products.csv.gz',
    apiHost: 'world.openbeautyfacts.org'
  },
  {
    key: 'opf',
    kind: 'dump',
    label: 'Open Products Facts',
    license: 'ODbL',
    host: 'world.openproductsfacts.org',
    dumpUrl: 'https://static.openproductsfacts.org/data/en.openproductsfacts.org.products.csv.gz',
    apiHost: 'world.openproductsfacts.org'
  }
];

export const OL_QUERIES = [
  'subject:India',
  'place:India',
  'subject:"Indian literature"',
  'language:hin',
  'subject:Bollywood',
  'subject:"Indian cuisine"'
];

export const WD_QUERIES = [
  { key: 'brand', types: ['wd:Q431289', 'wd:Q167270'] },
  { key: 'company', types: ['wd:Q4830453', 'wd:Q783794'] },
  { key: 'foodco', types: ['wd:Q56612721', 'wd:Q5159627'] }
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

function shardDir(dir) {
  return path.join(dir, 'shards');
}

function slugCategory(tags) {
  if (Array.isArray(tags) && tags.length) {
    return String(tags[0] || '').replace(/^[^:]+:/, '').slice(0, 80) || 'general';
  }
  if (typeof tags === 'string' && tags.trim()) {
    const first = tags.split(',')[0].trim();
    return first.replace(/^[^:]+:/, '').slice(0, 80) || 'general';
  }
  return 'general';
}

function isIndiaCountries(value) {
  return String(value || '').toLowerCase().includes('india');
}

function isIndiaBarcode(code) {
  return /^890\d+/.test(String(code || '').trim());
}

export function productFromOff(row, meta, now) {
  const code = String(row.code || '').trim();
  const title = String(row.product_name || '').trim();
  if (!code || !title) return null;
  const countries = Array.isArray(row.countries_tags)
    ? row.countries_tags.join(',')
    : String(row.countries_tags || row.countries || '');
  return {
    id: `${meta.key}:${code}`,
    title: title.slice(0, 180),
    brand: String(row.brands || (Array.isArray(row.brands_tags) ? row.brands_tags.join(',') : row.brands_tags) || '').slice(0, 120),
    category: slugCategory(row.categories_tags),
    barcode: code.slice(0, 32),
    countries: (countries || 'en:india').slice(0, 120),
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
  const work = String(key).startsWith('/works/') ? key : String(key).startsWith('/') ? key : `/works/${key}`;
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

export function productFromWikidata(binding, now, category = 'brand') {
  const uri = binding?.brand?.value || binding?.item?.value;
  const label = binding?.brandLabel?.value || binding?.itemLabel?.value;
  if (!uri || !label) return null;
  const qid = uri.split('/').pop();
  if (!/^Q\d+$/.test(qid)) return null;
  return {
    id: `wd:${qid}`,
    title: String(label).slice(0, 180),
    brand: String(label).slice(0, 120),
    category,
    barcode: '',
    countries: 'India',
    source: 'Wikidata',
    license: 'CC0',
    url: `https://www.wikidata.org/wiki/${qid}`,
    indexedAt: now
  };
}

export async function fetchProductPage(url, { fetchImpl = fetch, delay = sleep, clock = Date.now } = {}) {
  preferIpv4();
  const headers = { Accept: 'application/json', 'User-Agent': UA };
  let last = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(45000) });
      if (response.ok) return response.json();
      const retryable = [429, 500, 502, 503, 504].includes(response.status);
      const header = response.headers?.get('retry-after');
      await response.body?.cancel();
      last = Error(`Upstream HTTP ${response.status} for ${url}`);
      if (!retryable || attempt === 3) throw last;
      const seconds = header && /^\d+$/.test(header.trim()) ? Number(header.trim()) : null;
      const date = seconds === null && header ? Date.parse(header) : NaN;
      const requested = seconds !== null ? seconds * 1000 : Number.isFinite(date) ? date - clock() : 0;
      const wait = Math.max(5000 * (attempt + 1), requested);
      if (wait > 90000) throw Error(`Upstream HTTP ${response.status}: Retry-After exceeds bounded retry budget`);
      console.warn(`HTTP ${response.status}; waiting ${wait / 1000}s before retry ${attempt + 1}/3`);
      await delay(wait);
    } catch (error) {
      last = error;
      if (error?.message?.startsWith('Upstream HTTP') && !/HTTP (429|5\d\d)/.test(error.message)) throw error;
      if (!isTransientNetworkError(error) && !/HTTP (429|5\d\d)/.test(String(error.message || ''))) throw error;
      if (attempt === 3) throw error;
      const wait = [2000, 5000, 15000, 30000][attempt];
      console.warn(`Product fetch ${url}: ${error.message || error}; retry in ${wait / 1000}s (${attempt + 1}/4)`);
      await delay(wait);
    }
  }
  throw last || Error(`Upstream failed for ${url}`);
}

function clearShardFiles(dir) {
  const shards = shardDir(dir);
  if (!fs.existsSync(shards)) return;
  for (const name of fs.readdirSync(shards).filter(x => x.endsWith('.json'))) {
    fs.unlinkSync(path.join(shards, name));
  }
}

function clearPublicShards(publicDir) {
  const pubShards = shardDir(publicDir);
  if (!fs.existsSync(pubShards)) return;
  for (const name of fs.readdirSync(pubShards).filter(x => x.endsWith('.json'))) {
    fs.unlinkSync(path.join(pubShards, name));
  }
  try { fs.rmdirSync(pubShards); } catch { /* keep if not empty */ }
}

/** Flush products into numbered minified shards under data/ only (no public copy). */
export function writeShardSet(dir, products) {
  const shards = shardDir(dir);
  fs.mkdirSync(shards, { recursive: true });
  clearShardFiles(dir);
  const files = [];
  let bytes = 0;
  for (let i = 0; i < products.length; i += SHARD_SIZE) {
    if (files.length >= MAX_SHARDS) break;
    const slice = products.slice(i, i + SHARD_SIZE);
    const name = `s${String(files.length).padStart(3, '0')}.json`;
    const payload = JSON.stringify({ records: slice });
    bytes += Buffer.byteLength(payload) + 1;
    if (bytes > MAX_PUBLISH_BYTES && files.length > 0) break;
    fs.writeFileSync(path.join(shards, name), payload + '\n');
    files.push(name);
  }
  return { shardFiles: files, bytes, stored: Math.min(products.length, files.length * SHARD_SIZE) };
}

function loadDistinctFromShards(sDir) {
  const unique = new Map();
  const sourceCounts = {};
  const categoryCounts = {};
  if (!fs.existsSync(sDir)) return { unique, sourceCounts, categoryCounts, shardFiles: [], bytes: 0 };
  const shardFiles = fs.readdirSync(sDir).filter(x => /^s\d{3}\.json$|^seed\.json$/.test(x)).sort();
  let bytes = 0;
  for (const name of shardFiles) {
    const full = path.join(sDir, name);
    bytes += fs.statSync(full).size;
    const shard = read(full, {});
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
  return { unique, sourceCounts, categoryCounts, shardFiles, bytes };
}

function slimIndex(cursor, unique, sourceCounts, categoryCounts, shardFiles, bytes) {
  const sample = [...unique.values()].slice(0, 24);
  return {
    totalProducts: unique.size,
    totalCategories: Object.keys(categoryCounts).length,
    lastScannedAt: cursor.lastSuccessAt,
    categories: categoryCounts,
    sources: sourceCounts,
    shardFiles,
    publishedBytes: bytes,
    products: sample,
    source: 'Open-licensed product metadata (Open Food/Beauty/Products Facts ODbL dumps; Open Library & Wikidata CC0). No retailer prices.',
    attribution: 'Open Food Facts contributors (ODbL); Open Beauty Facts (ODbL); Open Products Facts (ODbL); Open Library (CC0); Wikidata (CC0).',
    storage: {
      shards: 'data/product-directory/shards only (single copy)',
      publicIndex: 'public/data/product-directory/index.json stats+sample only'
    },
    coverage: {
      kind: 'bounded-open-bulk',
      distinctRecords: unique.size,
      shards: shardFiles.length,
      maxShards: MAX_SHARDS,
      publishBudgetBytes: MAX_PUBLISH_BYTES,
      mode: cursor.lastMode || 'auto',
      bulkCompletedAt: cursor.bulkCompletedAt || null,
      pagesCompleted: cursor.pagesCompleted || 0
    }
  };
}

function writeIndexes(dir, publicDir, cursor, unique, sourceCounts, categoryCounts, shardFiles, bytes) {
  const index = slimIndex(cursor, unique, sourceCounts, categoryCounts, shardFiles, bytes);
  atomicJSON(path.join(dir, 'index.json'), index);
  // Public gets the same slim stats file only — never a shard mirror.
  fs.mkdirSync(publicDir, { recursive: true });
  clearPublicShards(publicDir);
  atomicJSON(path.join(publicDir, 'index.json'), index);
  return index;
}

function normalizeCursor(raw) {
  return {
    sourceIndex: Number.isInteger(raw?.sourceIndex) ? raw.sourceIndex : 0,
    page: Number.isInteger(raw?.page) && raw.page >= 1 ? raw.page : 1,
    apiPages: raw?.apiPages || {},
    olQueryIndex: raw?.olQueryIndex || 0,
    olPage: raw?.olPage || 1,
    wdQueryIndex: raw?.wdQueryIndex || 0,
    wdOffset: raw?.wdOffset || 0,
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
  clearPublicShards(publicDir);
  const records = DRY_SEED_RECORDS.map(r => ({ ...r, indexedAt: r.indexedAt || now() }));
  if (overwriteSeed || !fs.existsSync(path.join(shards, 'seed.json'))) {
    clearShardFiles(dir);
    atomicJSON(path.join(shards, 'seed.json'), {
      source: 'MegaPLAN compact open-licensed dev seed (no network)',
      page: 0,
      records
    }, { compact: true });
  }
  const cursorPath = path.join(dir, 'cursor.json');
  const cursor = normalizeCursor(read(cursorPath, {}));
  if (!cursor.lastSuccessAt) {
    cursor.lastSuccessAt = now();
    cursor.lastMode = 'seed';
  }
  atomicJSON(cursorPath, cursor);
  const { unique, sourceCounts, categoryCounts, shardFiles, bytes } = loadDistinctFromShards(shards);
  writeIndexes(dir, publicDir, cursor, unique, sourceCounts, categoryCounts, shardFiles, bytes);
  return { distinct: unique.size, seeded: true, mode: 'seed', completed: 0, added: records.length, cursor: { ...cursor } };
}

function parseDumpHeader(line) {
  const cols = line.split('\t');
  const idx = {};
  cols.forEach((name, i) => { idx[name] = i; });
  for (const need of ['code', 'product_name', 'countries_tags']) {
    if (idx[need] == null) throw Error(`Dump missing required column ${need}`);
  }
  return idx;
}

function rowFromDump(parts, idx) {
  const get = name => (idx[name] != null && idx[name] < parts.length ? parts[idx[name]] : '');
  return {
    code: get('code'),
    product_name: get('product_name'),
    brands: get('brands') || get('brands_tags'),
    categories_tags: get('categories_tags'),
    countries_tags: get('countries_tags') || get('countries'),
    url: get('url')
  };
}

/** Stream a gzipped OFF-family TSV dump and keep India-sold rows (countries or 890 barcode). */
export async function harvestDump({
  meta,
  fetchImpl = fetch,
  now = () => new Date().toISOString(),
  maxRecords = MAX_PRODUCTS,
  onBatch = null
}) {
  preferIpv4();
  const response = await fetchWithRetries(
    meta.dumpUrl,
    {
      headers: { 'User-Agent': UA, Accept: 'application/gzip, application/octet-stream, */*' },
      signal: AbortSignal.timeout(30 * 60 * 1000),
      redirect: 'follow'
    },
    {
      fetchImpl,
      attempts: 4,
      backoffMs: [2000, 5000, 15000, 30000],
      label: `${meta.label} dump`,
      preferIpv4: false
    }
  );
  if (!response.ok || !response.body) throw Error(`${meta.label} dump HTTP ${response.status}`);

  const nodeReadable = Readable.fromWeb(response.body);
  const gunzip = createGunzip();
  nodeReadable.pipe(gunzip);
  const rl = createInterface({ input: gunzip, crlfDelay: Infinity });

  let header = null;
  let kept = 0;
  let scanned = 0;
  const batch = [];
  const out = [];

  try {
    for await (const line of rl) {
      if (!header) {
        header = parseDumpHeader(line);
        continue;
      }
      scanned++;
      const parts = line.split('\t');
      const row = rowFromDump(parts, header);
      const code = String(row.code || '').trim();
      if (!code || !String(row.product_name || '').trim()) continue;
      if (!isIndiaCountries(row.countries_tags) && !isIndiaBarcode(code)) continue;
      const product = productFromOff(row, meta, now());
      if (!product) continue;
      out.push(product);
      batch.push(product);
      kept++;
      if (onBatch && batch.length >= 500) {
        await onBatch(batch.splice(0, batch.length), { kept, scanned });
      }
      if (kept >= maxRecords) break;
    }
  } finally {
    rl.close();
    gunzip.destroy();
    nodeReadable.destroy();
  }
  if (onBatch && batch.length) await onBatch(batch, { kept, scanned });
  if (!kept) throw Error(`${meta.label} dump yielded 0 India-tagged products after scanning ${scanned} rows`);
  return { records: out, kept, scanned, source: meta.label };
}

function offApiUrl(apiHost, page) {
  const q = new URLSearchParams({
    countries_tags_en: 'india',
    page_size: String(PAGE_SIZE_OFF_API),
    page: String(page),
    fields: 'code,product_name,brands,brands_tags,categories_tags,countries_tags,url'
  });
  return `https://${apiHost}/api/v2/search?${q}`;
}

export async function harvestOffApiPages({
  meta,
  startPage = 1,
  pages = 20,
  fetchImpl = fetch,
  delay = sleep,
  now = () => new Date().toISOString()
}) {
  const records = [];
  let page = startPage;
  let completed = 0;
  for (let i = 0; i < pages; i++) {
    const body = await fetchProductPage(offApiUrl(meta.apiHost, page), { fetchImpl, delay });
    const products = Array.isArray(body.products) ? body.products : [];
    for (const row of products) {
      const product = productFromOff(row, meta, now());
      if (product) records.push(product);
    }
    completed++;
    const pageCount = Number(body.page_count) || 0;
    if (!products.length || page >= pageCount || page >= 100) {
      page = 1;
      break;
    }
    page += 1;
    if (i + 1 < pages) await delay(350);
  }
  return { records, nextPage: page, completed };
}

export async function harvestOpenLibrary({
  startQueryIndex = 0,
  startPage = 1,
  pages = 40,
  fetchImpl = fetch,
  delay = sleep,
  now = () => new Date().toISOString(),
  maxRecords = 20000
}) {
  const records = [];
  let qi = startQueryIndex % OL_QUERIES.length;
  let page = startPage;
  let completed = 0;
  for (let i = 0; i < pages && records.length < maxRecords; i++) {
    const query = OL_QUERIES[qi];
    const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=${PAGE_SIZE_OL}&page=${page}`;
    const body = await fetchProductPage(url, { fetchImpl, delay });
    const docs = Array.isArray(body.docs) ? body.docs : [];
    for (const doc of docs) {
      const product = productFromOpenLibrary(doc, now());
      if (product) records.push(product);
      if (records.length >= maxRecords) break;
    }
    completed++;
    if (!docs.length || docs.length < PAGE_SIZE_OL || page >= 100) {
      qi = (qi + 1) % OL_QUERIES.length;
      page = 1;
    } else page += 1;
    if (i + 1 < pages) await delay(400);
  }
  return { records, nextQueryIndex: qi, nextPage: page, completed };
}

function wikidataSparqlUrl(types, offset) {
  const values = types.join(' ');
  const query = `
SELECT ?item ?itemLabel WHERE {
  ?item wdt:P17 wd:Q668 .
  ?item wdt:P31/wdt:P279* ?type .
  VALUES ?type { ${values} }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY ?item
LIMIT ${PAGE_SIZE_WD}
OFFSET ${offset}
`.trim();
  return `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`;
}

export async function harvestWikidata({
  startQueryIndex = 0,
  startOffset = 0,
  pages = 25,
  fetchImpl = fetch,
  delay = sleep,
  now = () => new Date().toISOString(),
  maxRecords = 8000
}) {
  const records = [];
  let qi = startQueryIndex % WD_QUERIES.length;
  let offset = startOffset;
  let completed = 0;
  for (let i = 0; i < pages && records.length < maxRecords; i++) {
    const spec = WD_QUERIES[qi];
    const body = await fetchProductPage(wikidataSparqlUrl(spec.types, offset), { fetchImpl, delay });
    const bindings = body?.results?.bindings;
    if (!Array.isArray(bindings)) throw Error('No verified Wikidata bindings array');
    for (const b of bindings) {
      const product = productFromWikidata(b, now(), spec.key === 'brand' ? 'brand' : 'company');
      if (product) records.push(product);
      if (records.length >= maxRecords) break;
    }
    completed++;
    if (bindings.length < PAGE_SIZE_WD || offset >= 5000) {
      qi = (qi + 1) % WD_QUERIES.length;
      offset = 0;
    } else offset += PAGE_SIZE_WD;
    if (i + 1 < pages) await delay(500);
  }
  return { records, nextQueryIndex: qi, nextOffset: offset, completed };
}

function mergeUnique(mapsOrLists) {
  const unique = new Map();
  for (const part of mapsOrLists) {
    const list = part instanceof Map ? part.values() : part;
    for (const item of list) {
      if (item?.id) unique.set(item.id, item);
    }
  }
  return unique;
}

export async function collectOpenProducts({
  dir,
  publicDir,
  fetchImpl = fetch,
  delay = sleep,
  now = () => new Date().toISOString(),
  mode = 'auto',
  pages: pagesOverride = null,
  drySeed = false,
  dumpHarvest = harvestDump
}) {
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(publicDir, { recursive: true });
  if (drySeed || process.env.PRODUCT_DRY_SEED === '1') {
    return ensureDrySeed({ dir, publicDir, now });
  }

  const cursorPath = path.join(dir, 'cursor.json');
  const cursor = normalizeCursor(read(cursorPath, {}));
  let resolvedMode = mode;
  if (resolvedMode === 'auto') {
    resolvedMode = cursor.bulkCompletedAt ? 'refresh' : 'bulk';
  }
  cursor.lastMode = resolvedMode;
  const warnings = [];
  let completed = 0;
  let added = 0;

  const envPages = process.env.PRODUCT_PAGES ? Number(process.env.PRODUCT_PAGES) : null;
  const pageBudget = pagesOverride ?? (Number.isFinite(envPages) && envPages > 0 ? envPages : null);

  if (resolvedMode === 'bulk') {
    const collected = [];
    // 1) Stream dumps for OFF family — full India coverage beyond API's ~10k page cap.
    for (const meta of DUMP_SOURCES) {
      try {
        console.log(`Bulk dump harvest: ${meta.label}`);
        const result = await dumpHarvest({
          meta,
          fetchImpl,
          now,
          maxRecords: MAX_PRODUCTS - collected.length
        });
        collected.push(...result.records);
        added += result.kept;
        completed += 1;
        cursor.lastSource = meta.label;
        cursor.pagesCompleted = (cursor.pagesCompleted || 0) + 1;
        cursor.lastSuccessAt = now();
        console.log(`${meta.label}: kept ${result.kept} / scanned ${result.scanned}`);
      } catch (e) {
        warnings.push(`${meta.label} dump: ${e.message}`);
        console.warn(warnings[warnings.length - 1]);
        // Fallback to API pages if dump fails
        try {
          const apiPages = pageBudget || 40;
          const api = await harvestOffApiPages({ meta, startPage: 1, pages: apiPages, fetchImpl, delay, now });
          collected.push(...api.records);
          added += api.records.length;
          completed += api.completed;
          cursor.lastSource = `${meta.label} (API fallback)`;
          cursor.lastSuccessAt = now();
        } catch (e2) {
          warnings.push(`${meta.label} API fallback: ${e2.message}`);
        }
      }
      if (collected.length >= MAX_PRODUCTS) break;
    }

    // 2) Open Library — many subject/place pages
    try {
      const olPages = pageBudget || 80;
      const ol = await harvestOpenLibrary({
        startQueryIndex: 0,
        startPage: 1,
        pages: olPages,
        fetchImpl,
        delay,
        now,
        maxRecords: Math.min(25000, MAX_PRODUCTS - collected.length)
      });
      collected.push(...ol.records);
      added += ol.records.length;
      completed += ol.completed;
      cursor.olQueryIndex = ol.nextQueryIndex;
      cursor.olPage = ol.nextPage;
      cursor.lastSource = 'Open Library';
      cursor.lastSuccessAt = now();
    } catch (e) {
      warnings.push(`Open Library: ${e.message}`);
    }

    // 3) Wikidata brands/companies
    try {
      const wdPages = pageBudget || 40;
      const wd = await harvestWikidata({
        startQueryIndex: 0,
        startOffset: 0,
        pages: wdPages,
        fetchImpl,
        delay,
        now,
        maxRecords: Math.min(10000, MAX_PRODUCTS - collected.length)
      });
      collected.push(...wd.records);
      added += wd.records.length;
      completed += wd.completed;
      cursor.wdQueryIndex = wd.nextQueryIndex;
      cursor.wdOffset = wd.nextOffset;
      cursor.lastSource = 'Wikidata';
      cursor.lastSuccessAt = now();
    } catch (e) {
      warnings.push(`Wikidata: ${e.message}`);
    }

    if (!completed && !collected.length) {
      throw Error(`No open product pages verified; state unchanged: ${warnings.join('; ') || 'empty'}`);
    }

    const unique = mergeUnique([collected]);
    const trimmed = [...unique.values()].slice(0, MAX_PRODUCTS);
    const { shardFiles, bytes, stored } = writeShardSet(dir, trimmed);
    // Rebuild unique from what was actually stored under the byte budget
    const storedUnique = new Map(trimmed.slice(0, stored).map(p => [p.id, p]));
    const sourceCounts = {};
    const categoryCounts = {};
    for (const item of storedUnique.values()) {
      sourceCounts[item.source] = (sourceCounts[item.source] || 0) + 1;
      categoryCounts[item.category || 'general'] = (categoryCounts[item.category || 'general'] || 0) + 1;
    }
    cursor.bulkCompletedAt = now();
    cursor.lastWarnings = warnings;
    cursor.pagesCompleted = (cursor.pagesCompleted || 0) + completed;
    atomicJSON(cursorPath, cursor);
    writeIndexes(dir, publicDir, cursor, storedUnique, sourceCounts, categoryCounts, shardFiles, bytes);
    return {
      completed,
      added,
      distinct: storedUnique.size,
      mode: resolvedMode,
      warnings,
      publishedBytes: bytes,
      cursor: { ...cursor }
    };
  }

  // Refresh: light API + OL/WD resume; merge into existing shards.
  const existing = loadDistinctFromShards(shardDir(dir));
  const incoming = [];
  const refreshPages = pageBudget || 8;

  for (const meta of DUMP_SOURCES) {
    try {
      const startPage = Number(cursor.apiPages?.[meta.key]) || 1;
      const api = await harvestOffApiPages({
        meta,
        startPage,
        pages: Math.max(2, Math.floor(refreshPages / 3)),
        fetchImpl,
        delay,
        now
      });
      incoming.push(...api.records);
      cursor.apiPages[meta.key] = api.nextPage;
      completed += api.completed;
      added += api.records.length;
      cursor.lastSource = meta.label;
      cursor.lastSuccessAt = now();
    } catch (e) {
      warnings.push(`${meta.label} refresh: ${e.message}`);
    }
  }

  try {
    const ol = await harvestOpenLibrary({
      startQueryIndex: cursor.olQueryIndex || 0,
      startPage: cursor.olPage || 1,
      pages: Math.max(3, refreshPages),
      fetchImpl,
      delay,
      now,
      maxRecords: 3000
    });
    incoming.push(...ol.records);
    cursor.olQueryIndex = ol.nextQueryIndex;
    cursor.olPage = ol.nextPage;
    completed += ol.completed;
    added += ol.records.length;
    cursor.lastSuccessAt = now();
  } catch (e) {
    warnings.push(`Open Library refresh: ${e.message}`);
  }

  try {
    const wd = await harvestWikidata({
      startQueryIndex: cursor.wdQueryIndex || 0,
      startOffset: cursor.wdOffset || 0,
      pages: Math.max(2, Math.floor(refreshPages / 2)),
      fetchImpl,
      delay,
      now,
      maxRecords: 2000
    });
    incoming.push(...wd.records);
    cursor.wdQueryIndex = wd.nextQueryIndex;
    cursor.wdOffset = wd.nextOffset;
    completed += wd.completed;
    added += wd.records.length;
    cursor.lastSuccessAt = now();
  } catch (e) {
    warnings.push(`Wikidata refresh: ${e.message}`);
  }

  if (!completed) {
    throw Error(`No open product pages verified; state unchanged: ${warnings.join('; ') || 'empty'}`);
  }

  const unique = mergeUnique([existing.unique, incoming]);
  const trimmed = [...unique.values()].slice(0, MAX_PRODUCTS);
  const { shardFiles, bytes, stored } = writeShardSet(dir, trimmed);
  const storedUnique = new Map(trimmed.slice(0, stored).map(p => [p.id, p]));
  const sourceCounts = {};
  const categoryCounts = {};
  for (const item of storedUnique.values()) {
    sourceCounts[item.source] = (sourceCounts[item.source] || 0) + 1;
    categoryCounts[item.category || 'general'] = (categoryCounts[item.category || 'general'] || 0) + 1;
  }
  cursor.lastWarnings = warnings;
  cursor.pagesCompleted = (cursor.pagesCompleted || 0) + completed;
  atomicJSON(cursorPath, cursor);
  writeIndexes(dir, publicDir, cursor, storedUnique, sourceCounts, categoryCounts, shardFiles, bytes);
  return {
    completed,
    added,
    distinct: storedUnique.size,
    mode: resolvedMode,
    warnings,
    publishedBytes: bytes,
    cursor: { ...cursor }
  };
}
