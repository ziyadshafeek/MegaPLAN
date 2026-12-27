// Read-only open-licensed product catalog snapshot (Open Food Facts and similar).
// Shards live once under data/product-directory/shards; public/ only has a slim index.
// No Amazon/Flipkart HTML scraping; prices are not invented here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ingestionError } from '../ingest-auth.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const indexFile = path.join(root, 'data/product-directory/index.json');
const shardsDir = path.join(root, 'data/product-directory/shards');

const SOURCE_NOTE =
  'Read-only repository snapshot from open-licensed product metadata (for example Open Food Facts). Not a retailer price scrape.';

/** Process-local cache so browse/search stay fast across warm invocations. */
let catalogCache = null;

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.end(JSON.stringify(body));
}

function readIndex() {
  try {
    return JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  } catch {
    return {
      totalProducts: 0,
      categories: {},
      products: [],
      sources: [],
      lastIndexedAt: null,
      lastScannedAt: null
    };
  }
}

function compactFields(p) {
  return {
    id: p.id,
    title: p.title,
    brand: p.brand,
    category: p.category,
    barcode: p.barcode,
    countries: p.countries,
    source: p.source,
    license: p.license,
    url: p.url,
    indexedAt: p.indexedAt
  };
}

function searchableText(p) {
  return `${p.title || ''} ${p.brand || ''} ${p.category || ''} ${p.barcode || ''} ${p.source || ''}`
    .toLowerCase()
    .trim();
}

function loadCatalog() {
  const index = readIndex();
  const stamp = `${index.lastScannedAt || ''}:${index.totalProducts || 0}:${(index.shardFiles || []).join(',')}`;
  if (catalogCache && catalogCache.stamp === stamp) return catalogCache;

  const byId = new Map();
  for (const item of index.products || []) {
    if (item?.id) byId.set(item.id, compactFields(item));
  }
  try {
    const names = fs
      .readdirSync(shardsDir)
      .filter(x => /^(s\d{3}|seed)\.json$/i.test(x))
      .sort()
      .slice(0, 120);
    for (const shardName of names) {
      const shard = JSON.parse(fs.readFileSync(path.join(shardsDir, shardName), 'utf8'));
      for (const item of shard.records || shard.products || []) {
        if (!item?.id && !item?.title) continue;
        const key = item.id || `${shardName}:${byId.size}`;
        byId.set(key, compactFields(item));
      }
    }
  } catch {
    /* No shards yet. */
  }

  const list = [...byId.values()];
  catalogCache = { stamp, index, list, byId };
  return catalogCache;
}

function defaultSources(index) {
  if (Array.isArray(index.sources) && index.sources.length) return index.sources;
  if (index.sources && typeof index.sources === 'object') {
    return Object.entries(index.sources).map(([name, count]) => ({
      id: name.toLowerCase().replace(/\s+/g, '-'),
      name,
      count: typeof count === 'number' ? count : undefined,
      license:
        /food facts|beauty facts|products facts/i.test(name)
          ? 'Open Database License (ODbL)'
          : /wikidata|open library/i.test(name)
            ? 'CC0'
            : undefined
    }));
  }
  return [
    {
      id: 'open-food-facts',
      name: 'Open Food Facts',
      license: 'Open Database License (ODbL)',
      url: 'https://world.openfoodfacts.org/',
      note: 'Primary open product metadata; India rows prioritized when the collector runs.'
    }
  ];
}

function filterList(list, { q, cat, src }) {
  return list.filter(p => {
    if (q && !searchableText(p).includes(q)) return false;
    if (cat && !String(p.category || '').toLowerCase().includes(cat)) return false;
    if (src && !String(p.source || '').toLowerCase().includes(src)) return false;
    return true;
  });
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Data-Ingest-Token');
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method === 'POST') {
    const denied = ingestionError(req);
    if (denied) return json(res, denied.status, { error: denied.error });
    return json(res, 405, {
      error: 'Bulk product ingestion is disabled. Published catalog rows are built in scheduled open-data jobs.'
    });
  }

  if (req.method !== 'GET') {
    return json(res, 405, { error: 'Method not allowed' });
  }

  const url = new URL(req.url, 'https://megaplan.invalid');
  const action = url.searchParams.get('action') || 'stats';
  const index = readIndex();

  if (action === 'stats') {
    return json(res, 200, {
      ok: true,
      index: {
        totalProducts: index.totalProducts || 0,
        categories: index.categories || {},
        sources: defaultSources(index),
        lastIndexedAt: index.lastIndexedAt || index.lastScannedAt || null,
        publishedBytes: index.publishedBytes || null,
        license: index.license || null,
        attribution: index.attribution || null,
        storage: index.storage || null
      },
      source: SOURCE_NOTE
    });
  }

  if (action === 'sources') {
    return json(res, 200, {
      ok: true,
      sources: defaultSources(index),
      attribution:
        index.attribution ||
        'Open-licensed product metadata (Open Food Facts and related open datasets). No Amazon or Flipkart scrape.',
      source: SOURCE_NOTE
    });
  }

  const q = String(url.searchParams.get('q') || '')
    .toLowerCase()
    .trim()
    .slice(0, 100);
  const cat = String(url.searchParams.get('category') || '')
    .toLowerCase()
    .trim()
    .slice(0, 80);
  const src = String(url.searchParams.get('source') || '')
    .toLowerCase()
    .trim()
    .slice(0, 80);

  if (action === 'browse') {
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0) || 0);
    const limit = Math.max(1, Math.min(60, Number(url.searchParams.get('limit') || 40) || 40));
    const { list } = loadCatalog();
    const matched = filterList(list, { q, cat, src });
    const results = matched.slice(offset, offset + limit);
    return json(res, 200, { ok: true, total: matched.length, count: results.length, offset, results });
  }

  if (action === 'search') {
    if (!q) return json(res, 400, { error: 'Provide a query.' });
    const { list } = loadCatalog();
    const results = filterList(list, { q, cat, src }).slice(0, 50);
    return json(res, 200, { ok: true, q, count: results.length, results });
  }

  if (action === 'category') {
    if (!cat) {
      return json(res, 200, { ok: true, categories: index.categories || {} });
    }
    const { list } = loadCatalog();
    const results = filterList(list, { q: '', cat, src: '' }).slice(0, 50);
    return json(res, 200, { ok: true, category: cat, count: results.length, results });
  }

  return json(res, 400, { error: 'Unknown action.' });
}
