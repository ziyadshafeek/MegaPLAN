#!/usr/bin/env node
// Build restaurant/cafe directory from published Kerala OSM place shards (ODbL).
// Single live copy under public/data/restaurant-directory; slim index also under data/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonFlexible } from '../lib/data-budget.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const food = new Set(['restaurant', 'cafe', 'fast_food', 'food_court', 'ice_cream', 'bakery', 'bar', 'pub', 'biergarten']);
const bases = [
  path.join(root, 'public', 'data', 'map-directory', 'districts'),
  path.join(root, 'data', 'map-directory', 'districts')
];
const out = new Map();
for (const base of bases) {
  if (!fs.existsSync(base)) continue;
  for (const slug of fs.readdirSync(base)) {
    const dir = path.join(base, slug);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const file of fs.readdirSync(dir).filter(f => /\.json(\.gz)?$/.test(f))) {
      const doc = readJsonFlexible(path.join(dir, file.replace(/\.gz$/, '')));
      for (const p of doc.places || []) {
        if (p.kind === 'amenity' && food.has(p.type)) {
          out.set(p.id, {
            ...p,
            district: slug,
            listingType: 'restaurant',
            la: p.lat,
            lo: p.lng
          });
        }
      }
    }
  }
  if (out.size) break; // prefer public
}
const rows = [...out.values()];
const pub = path.join(root, 'public', 'data', 'restaurant-directory');
const dataDir = path.join(root, 'data', 'restaurant-directory');
fs.mkdirSync(path.join(pub, 'shards'), { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
const MAX = 4000;
const files = [];
fs.rmSync(path.join(pub, 'shards'), { recursive: true, force: true });
fs.mkdirSync(path.join(pub, 'shards'), { recursive: true });
for (let i = 0; i < Math.max(rows.length, 1); i += MAX) {
  const chunk = rows.slice(i, Math.min(rows.length, i + MAX));
  if (!chunk.length && rows.length === 0 && i > 0) break;
  const name = `part-${String(Math.floor(i / MAX)).padStart(3, '0')}.json`;
  fs.writeFileSync(path.join(pub, 'shards', name), JSON.stringify({
    source: 'OSM Kerala places',
    license: 'ODbL-1.0',
    attribution: '© OpenStreetMap contributors',
    count: chunk.length,
    places: chunk
  }) + '\n');
  files.push(name);
  if (rows.length === 0) break;
}
const index = {
  version: 1,
  source: 'OSM restaurants/cafes from Kerala place harvest (not Swiggy/Zomato)',
  license: 'ODbL-1.0',
  attribution: '© OpenStreetMap contributors',
  totalPlaces: rows.length,
  shards: files,
  search: 'search.json',
  lastScannedAt: new Date().toISOString()
};
const search = {
  count: rows.length,
  shards: files,
  items: rows.map((p, i) => ({
    id: p.id,
    n: p.name,
    t: p.type,
    d: p.district,
    la: p.lat,
    lo: p.lng,
    s: Math.floor(i / MAX),
    tok: `${p.name} ${p.type} ${p.district}`.toLowerCase().split(/[^a-z0-9\u0d00-\u0d7f]+/).filter(Boolean).slice(0, 10)
  }))
};
fs.writeFileSync(path.join(pub, 'index.json'), JSON.stringify(index, null, 2) + '\n');
fs.writeFileSync(path.join(pub, 'search.json'), JSON.stringify(search) + '\n');
// Slim data/ copy for source-status / includeFiles fallback (index + search only).
fs.writeFileSync(path.join(dataDir, 'index.json'), JSON.stringify(index, null, 2) + '\n');
fs.writeFileSync(path.join(dataDir, 'search.json'), JSON.stringify(search) + '\n');
const legacyShards = path.join(dataDir, 'shards');
if (fs.existsSync(legacyShards)) fs.rmSync(legacyShards, { recursive: true, force: true });
console.log(JSON.stringify({ restaurants: rows.length, shards: files.length }, null, 2));
