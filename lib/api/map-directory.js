import { ingestionError } from '../ingest-auth.js';
/**
 * Map Directory API — district search shards + legacy cell_*.json (deduped).
 * GET /api/map-directory?action=stats|search|road|business|religious|grid|districts|restaurants
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readMapIndex,
  searchPlaces,
  statsFromIndex,
  listDistrictSummaries,
  loadDistrictPlaces
} from '../map-directory-data.mjs';
import { readCatalogIndex } from '../catalog-paths.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '../..');
const dirPath = path.join(root, 'data', 'map-directory');

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.end(JSON.stringify(body));
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return {};
}

function ensureDir() {
  if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
}

function writeIndex(idx) {
  ensureDir();
  fs.writeFileSync(path.join(dirPath, 'index.json'), JSON.stringify(idx, null, 2));
  try {
    const pubDir = path.join(root, 'public', 'data', 'map-directory');
    fs.mkdirSync(pubDir, { recursive: true });
    fs.writeFileSync(path.join(pubDir, 'index.json'), JSON.stringify(idx, null, 2));
  } catch { /* ignore */ }
}

function searchRestaurants(q, limit = 80) {
  const { dir, index } = readCatalogIndex('restaurant-directory', root);
  if (!index) return { results: [], total: 0 };
  const needle = String(q || '').toLowerCase();
  const searchPath = path.join(dir, index.search || 'search.json');
  let items = [];
  try {
    const doc = JSON.parse(fs.readFileSync(searchPath, 'utf8'));
    items = doc.items || [];
  } catch {
    return { results: [], total: 0, index };
  }
  const filtered = needle
    ? items.filter(it => {
      const blob = `${it.n || ''} ${it.t || ''} ${it.d || ''} ${(it.tok || []).join(' ')}`.toLowerCase();
      return blob.includes(needle);
    })
    : items;
  return {
    index,
    total: filtered.length,
    results: filtered.slice(0, limit).map(it => ({
      id: it.id,
      name: it.n,
      type: it.t,
      district: it.d,
      listingType: 'restaurant'
    }))
  };
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.statusCode = 204;
    res.end();
    return;
  }

  const url = new URL(req.url, 'http://localhost');
  const action = url.searchParams.get('action') || 'stats';
  const q = (url.searchParams.get('q') || '').toLowerCase();

  if (req.method === 'GET') {
    const { index } = readMapIndex(root);

    if (action === 'stats') {
      return json(res, 200, { ok: true, index: statsFromIndex(index) });
    }

    if (action === 'districts') {
      return json(res, 200, { ok: true, districts: listDistrictSummaries(root), coverage: index.coverage || null });
    }

    if (action === 'district') {
      const slug = url.searchParams.get('slug') || '';
      if (!slug) return json(res, 400, { error: 'Enter slug' });
      const limit = Math.min(500, Number(url.searchParams.get('limit') || 100));
      const places = loadDistrictPlaces(root, slug, { limit });
      if (!places.length) {
        // Fall back to search stubs for the district
        const stubs = searchPlaces(root, '', { limit, district: slug });
        return json(res, stubs.length ? 200 : 404, {
          ok: stubs.length > 0,
          slug,
          count: stubs.length,
          places: stubs,
          source: 'search-stubs'
        });
      }
      return json(res, 200, { ok: true, slug, count: places.length, places, source: 'district-shards' });
    }

    if (action === 'grid') {
      const idx = Number(url.searchParams.get('index') || 0);
      const file = path.join(dirPath, `cell_${idx}.json`);
      const pub = path.join(root, 'public', 'data', 'map-directory', `cell_${idx}.json`);
      const target = fs.existsSync(file) ? file : (fs.existsSync(pub) ? pub : null);
      if (!target) return json(res, 404, { error: 'Cell not found', index: idx });
      const data = JSON.parse(fs.readFileSync(target, 'utf8'));
      return json(res, 200, { ok: true, cell: data });
    }

    if (action === 'search') {
      if (!q) return json(res, 400, { error: 'Enter q' });
      const district = url.searchParams.get('district') || null;
      const kind = url.searchParams.get('kind') || null;
      const type = url.searchParams.get('type') || null;
      const results = searchPlaces(root, q, { limit: 100, district, kind, type });
      return json(res, 200, { ok: true, q, count: results.length, results });
    }

    if (action === 'restaurants') {
      const hit = searchRestaurants(q, 100);
      return json(res, 200, {
        ok: true,
        q: q || null,
        count: hit.total,
        results: hit.results,
        source: hit.index?.source || 'restaurant-directory',
        license: hit.index?.license || 'ODbL-1.0',
        attribution: hit.index?.attribution || '© OpenStreetMap contributors'
      });
    }

    if (action === 'road') {
      const roadName = url.searchParams.get('road') || '';
      if (!roadName) {
        return json(res, 200, { ok: true, roads: index.roadWise || {} });
      }
      const places = searchPlaces(root, roadName, { limit: 200 }).filter(p =>
        (p.road || '').toLowerCase().includes(roadName.toLowerCase()) ||
        searchableBlob(p).includes(roadName.toLowerCase())
      );
      return json(res, 200, { ok: true, road: roadName, count: places.length, places: places.slice(0, 200) });
    }

    if (action === 'business') {
      const type = url.searchParams.get('type') || '';
      if (!type) {
        return json(res, 200, { ok: true, businessTypes: index.businessTypes || kindsFromDistricts(index) });
      }
      const places = searchPlaces(root, '', { limit: 200, type });
      return json(res, 200, { ok: true, type, count: places.length, places });
    }

    if (action === 'religious') {
      return json(res, 200, { ok: true, religious: index.religious || {} });
    }

    return json(res, 400, { error: 'Unknown action' });
  }

  if (req.method === 'POST') {
    const denied = ingestionError(req);
    if (denied) return json(res, denied.status, { error: denied.error });
    const body = readBody(req);
    const cell = body.cell || body;
    if (!cell || typeof cell.current === 'undefined') {
      if (!body.places) return json(res, 400, { error: 'Invalid cell data' });
    }

    ensureDir();
    const idx = cell.current?.index ?? cell.index ?? 0;
    const file = path.join(dirPath, `cell_${idx}.json`);

    const toSave = {
      index: idx,
      lat: cell.current?.lat ?? cell.lat,
      lng: cell.current?.lng ?? cell.lng,
      scannedAt: new Date().toISOString(),
      places: cell.places || [],
      roads: cell.roads || [],
      classification: cell.classification || {},
      stats: cell.stats || {}
    };

    fs.writeFileSync(file, JSON.stringify(toSave, null, 2));

    const { index: base } = readMapIndex(root);
    const index = { ...base };
    if (!index.cells) index.cells = [];
    if (!index.cells.includes(idx)) index.cells.push(idx);
    index.totalCells = index.cells.length;
    index.lastIndex = Math.max(index.lastIndex || -1, idx);
    index.lastScannedAt = new Date().toISOString();
    index.totalPlaces = (index.totalPlaces || 0) + (toSave.places.length || 0);
    index.totalRoads = (index.totalRoads || 0) + (toSave.roads.length || 0);

    if (!index.businessTypes) index.businessTypes = {};
    for (const [k, v] of Object.entries(toSave.classification?.businessWise || {})) {
      index.businessTypes[k] = (index.businessTypes[k] || 0) + (Array.isArray(v) ? v.length : 0);
    }
    if (!index.roadWise) index.roadWise = {};
    for (const [k, v] of Object.entries(toSave.classification?.roadWise || {})) {
      index.roadWise[k] = (index.roadWise[k] || 0) + (Array.isArray(v) ? v.length : 0);
    }
    if (!index.religious) index.religious = { mosque: 0, church: 0, temple: 0, other: 0 };
    for (const [k, v] of Object.entries(toSave.classification?.religious || {})) {
      if (index.religious[k] !== undefined) {
        index.religious[k] += Array.isArray(v) ? v.length : 0;
      }
    }

    writeIndex(index);

    try {
      const pubDir = path.join(root, 'public', 'data', 'map-directory');
      fs.mkdirSync(pubDir, { recursive: true });
      fs.writeFileSync(path.join(pubDir, `cell_${idx}.json`), JSON.stringify(toSave, null, 2));
    } catch { /* ignore */ }

    return json(res, 200, { ok: true, saved: idx, index });
  }

  return json(res, 405, { error: 'Method not allowed' });
}

function searchableBlob(p) {
  return [p.name, p.road, p.amenity, p.shop, p.district].filter(Boolean).join(' ').toLowerCase();
}

function kindsFromDistricts(index) {
  const out = {};
  for (const meta of Object.values(index.districts || {})) {
    // kinds live on search files; surface place counts per district name as a coarse fallback
    if (meta.name) out[meta.name] = meta.places || 0;
  }
  return out;
}
