/**
 * Shared Kerala map-directory loaders: district search shards + legacy cell_*.json.
 * Dedupes by place id (district wins over cells).
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, catalogCandidates, readJsonSafe, readCatalogIndex } from './catalog-paths.mjs';

function placeKey(p) {
  return String(p?.id || p?.osm_id || `${p?.lat},${p?.lng},${p?.name || ''}`);
}

/** Normalize district place, search stub, or legacy cell place into one shape. */
export function normalizePlace(raw, meta = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const stub = raw.n != null && raw.id != null && raw.lat == null && raw.la == null && raw.k != null;
  const lat = Number(raw.lat ?? raw.la);
  const lng = Number(raw.lng ?? raw.lo);
  const kind = raw.kind || raw.k || null;
  const type = raw.type || raw.t || raw.amenity || raw.shop || raw.tourism || raw.leisure || raw.office || null;
  const name = raw.name || raw.n || type || 'Unnamed';
  const amenity = raw.amenity || (kind === 'amenity' ? type : null) || null;
  const shop = raw.shop || (kind === 'shop' ? type : null) || null;
  return {
    id: raw.id || raw.osm_id || null,
    name,
    nameMl: raw.nameMl || raw.ml || null,
    kind,
    type,
    amenity,
    shop,
    tourism: raw.tourism || null,
    leisure: raw.leisure || null,
    office: raw.office || null,
    road: raw.road || null,
    city: raw.city || meta.district || null,
    district: raw.district || meta.district || null,
    lat: Number.isFinite(lat) ? lat : null,
    lng: Number.isFinite(lng) ? lng : null,
    phone: raw.phone || null,
    opening_hours: raw.opening_hours || null,
    cuisine: raw.cuisine || null,
    website: raw.website || null,
    religion: raw.religion || null,
    tags: raw.tags || null,
    source: meta.source || (stub ? 'district-search' : raw.source) || 'place',
    tok: raw.tok || null,
    searchable_text: raw.searchable_text || null
  };
}

function searchable(p) {
  if (p.searchable_text) return String(p.searchable_text).toLowerCase();
  if (Array.isArray(p.tok)) return p.tok.join(' ').toLowerCase();
  return [
    p.name, p.nameMl, p.kind, p.type, p.amenity, p.shop, p.road, p.city, p.district,
    p.cuisine, JSON.stringify(p.tags || {})
  ].filter(Boolean).join(' ').toLowerCase();
}

export function mapRoots(root = REPO_ROOT) {
  return catalogCandidates('map-directory', root);
}

export function readMapIndex(root = REPO_ROOT) {
  const { dir, index } = readCatalogIndex('map-directory', root);
  if (index) return { dir, index };
  return {
    dir,
    index: {
      version: 1,
      center: { lat: 8.524139, lng: 76.936638, name: 'Trivandrum' },
      totalCells: 0,
      totalPlaces: 0,
      totalRoads: 0,
      lastIndex: -1,
      lastScannedAt: null,
      businessTypes: {},
      roadWise: {},
      religious: { mosque: 0, church: 0, temple: 0, other: 0 },
      cells: [],
      districts: {}
    }
  };
}

function listSearchFiles(root = REPO_ROOT) {
  const files = [];
  for (const base of mapRoots(root)) {
    const searchDir = path.join(base, 'search');
    if (!fs.existsSync(searchDir)) continue;
    for (const name of fs.readdirSync(searchDir).filter(f => f.endsWith('.json'))) {
      files.push({ district: name.replace(/\.json$/, ''), file: path.join(searchDir, name) });
    }
  }
  // Prefer public (first candidate) — later duplicates skipped by district key
  const byDistrict = new Map();
  for (const row of files) {
    if (!byDistrict.has(row.district)) byDistrict.set(row.district, row);
  }
  return [...byDistrict.values()];
}

function listCellFiles(root = REPO_ROOT, limit = 200) {
  const out = [];
  const seen = new Set();
  for (const base of mapRoots(root)) {
    if (!fs.existsSync(base)) continue;
    for (const name of fs.readdirSync(base).filter(f => f.startsWith('cell_') && f.endsWith('.json'))) {
      if (seen.has(name)) continue;
      seen.add(name);
      out.push(path.join(base, name));
    }
  }
  return out.slice(-limit);
}

function loadSearchDistrict(file, district) {
  const doc = readJsonSafe(file);
  if (!doc) return [];
  return (doc.items || []).map(item => normalizePlace(item, { district, source: 'district-search' })).filter(Boolean);
}

function loadCellPlaces(file) {
  const cell = readJsonSafe(file);
  if (!cell) return [];
  return (cell.places || []).map(p => normalizePlace(p, { source: 'cell' })).filter(Boolean);
}

/** Load places from district search indexes, then legacy cells; district wins on id. */
export function loadAllPlaces(root = REPO_ROOT, { cellLimit = 200 } = {}) {
  const byId = new Map();
  // Cells first so districts overwrite
  for (const file of listCellFiles(root, cellLimit)) {
    for (const p of loadCellPlaces(file)) {
      const key = placeKey(p);
      if (!byId.has(key)) byId.set(key, p);
    }
  }
  for (const { district, file } of listSearchFiles(root)) {
    for (const p of loadSearchDistrict(file, district)) {
      byId.set(placeKey(p), p);
    }
  }
  return [...byId.values()];
}

export function searchPlaces(root, q, { limit = 100, district = null, kind = null, type = null } = {}) {
  const needle = String(q || '').trim().toLowerCase();
  if (!needle && !kind && !type && !district) return [];
  const results = [];
  const seen = new Set();
  const districtIds = new Set();

  const matchesFilters = (p) => {
    if (!p) return false;
    if (district && p.district && p.district !== district) return false;
    if (kind && String(p.kind || '').toLowerCase() !== String(kind).toLowerCase()) return false;
    if (type) {
      const t = String(type).toLowerCase();
      const hit = [p.type, p.amenity, p.shop, p.tourism, p.leisure, p.office].some(x => String(x || '').toLowerCase().includes(t));
      if (!hit) return false;
    }
    if (needle && !searchable(p).includes(needle)) return false;
    return true;
  };

  for (const row of listSearchFiles(root)) {
    if (district && row.district !== district) continue;
    for (const p of loadSearchDistrict(row.file, row.district)) {
      const key = placeKey(p);
      districtIds.add(key);
      if (!matchesFilters(p) || seen.has(key)) continue;
      seen.add(key);
      results.push(p);
      if (results.length >= limit) return results;
    }
  }
  for (const file of listCellFiles(root, 200)) {
    for (const p of loadCellPlaces(file)) {
      const key = placeKey(p);
      // District harvest wins: never surface a legacy cell for the same id.
      if (districtIds.has(key) || seen.has(key)) continue;
      if (!matchesFilters(p)) continue;
      seen.add(key);
      results.push(p);
      if (results.length >= limit) return results;
    }
  }
  return results.slice(0, limit);
}

export function nearbyPlaces(root, lat, lng, { radiusM = 1000, type = null, limit = 50 } = {}) {
  const all = loadAllPlaces(root);
  const typeNeedle = type ? String(type).toLowerCase() : '';
  const scored = [];
  for (const p of all) {
    if (p.lat == null || p.lng == null) continue;
    const distKm = haversine(lat, lng, p.lat, p.lng);
    if (distKm * 1000 > radiusM) continue;
    if (typeNeedle) {
      const blob = searchable(p);
      if (!blob.includes(typeNeedle)) continue;
    }
    scored.push({ ...p, distance_km: Number(distKm.toFixed(3)) });
  }
  scored.sort((a, b) => a.distance_km - b.distance_km);
  return scored.slice(0, limit);
}

export function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function loadCellRoads(root = REPO_ROOT, limit = 100) {
  const roads = [];
  for (const file of listCellFiles(root, limit)) {
    const cell = readJsonSafe(file);
    if (cell?.roads) roads.push(...cell.roads);
  }
  return roads;
}

export function statsFromIndex(index) {
  const districts = index.districts || {};
  const districtCount = Object.keys(districts).length;
  const districtPlaces = index.coverage?.distinctPlaces ??
    index.totalPlaces ??
    Object.values(districts).reduce((s, d) => s + (d.places || 0), 0);
  return {
    ...index,
    totalDistricts: districtCount,
    totalPlaces: districtPlaces || index.totalPlaces || 0,
    totalCells: index.totalCells || (index.cells?.length || 0),
    coverage: index.coverage || null,
    districts
  };
}

export function listDistrictSummaries(root = REPO_ROOT) {
  const { index } = readMapIndex(root);
  const districts = index.districts || {};
  return Object.entries(districts).map(([slug, meta]) => ({
    slug,
    name: meta.name || slug,
    places: meta.places || 0,
    shards: meta.shards || [],
    search: meta.search || `search/${slug}.json`,
    lastScannedAt: meta.lastScannedAt || null
  }));
}

/** Load full places for one district from public/data shards (optional; may be large). */
export function loadDistrictPlaces(root, slug, { limit = 500 } = {}) {
  const out = [];
  for (const base of mapRoots(root)) {
    const dir = path.join(base, 'districts', slug);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
      const doc = readJsonSafe(path.join(dir, name));
      for (const p of doc?.places || []) {
        out.push(normalizePlace(p, { district: slug, source: 'district-shard' }));
        if (out.length >= limit) return out;
      }
    }
    if (out.length) return out;
  }
  return out;
}
