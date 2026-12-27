#!/usr/bin/env node
// Build restaurant/cafe directory from published Kerala OSM place shards (ODbL).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonFlexible } from '../lib/data-budget.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const food = new Set(['restaurant', 'cafe', 'fast_food', 'food_court', 'ice_cream', 'bakery', 'bar', 'pub', 'biergarten']);
const base = path.join(root, 'data', 'map-directory', 'districts');
const out = new Map();
if (fs.existsSync(base)) {
  for (const slug of fs.readdirSync(base)) {
    const dir = path.join(base, slug);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const file of fs.readdirSync(dir).filter(f => /\.json(\.gz)?$/.test(f))) {
      const doc = readJsonFlexible(path.join(dir, file.replace(/\.gz$/, '')));
      for (const p of doc.places || []) {
        if (p.kind === 'amenity' && food.has(p.type)) out.set(p.id, { ...p, district: slug, listingType: 'restaurant' });
      }
    }
  }
}
const rows = [...out.values()];
const dir = path.join(root, 'data', 'restaurant-directory');
const pub = path.join(root, 'public', 'data', 'restaurant-directory');
fs.mkdirSync(path.join(dir, 'shards'), { recursive: true });
fs.mkdirSync(pub, { recursive: true });
const shard = 'part-000.json';
const MAX = 4000;
const files = [];
for (let i = 0; i < Math.max(rows.length, 1); i += MAX) {
  const chunk = rows.slice(i, i + MAX);
  const name = `part-${String(Math.floor(i / MAX)).padStart(3, '0')}.json`;
  fs.writeFileSync(path.join(dir, 'shards', name), JSON.stringify({
    source: 'OSM Kerala places',
    license: 'ODbL-1.0',
    attribution: '© OpenStreetMap contributors',
    count: chunk.length,
    places: chunk
  }) + '\n');
  files.push(name);
}
fs.rmSync(path.join(pub, 'shards'), { recursive: true, force: true });
fs.cpSync(path.join(dir, 'shards'), path.join(pub, 'shards'), { recursive: true });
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
    s: Math.floor(i / MAX),
    tok: `${p.name} ${p.type} ${p.district}`.toLowerCase().split(/[^a-z0-9\u0d00-\u0d7f]+/).filter(Boolean).slice(0, 10)
  }))
};
fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index, null, 2) + '\n');
fs.writeFileSync(path.join(dir, 'search.json'), JSON.stringify(search) + '\n');
fs.writeFileSync(path.join(pub, 'index.json'), JSON.stringify(index, null, 2) + '\n');
fs.writeFileSync(path.join(pub, 'search.json'), JSON.stringify(search) + '\n');
console.log(JSON.stringify({ restaurants: rows.length, shards: files.length }, null, 2));
