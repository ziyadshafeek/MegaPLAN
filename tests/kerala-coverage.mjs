import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  KERALA_DISTRICTS,
  assignDistrict,
  compactPlace,
  coveragePlanDocument,
  shardPlaces
} from '../lib/kerala-coverage.mjs';
import { collectKeralaDistricts, placesFromFeatures } from '../lib/geofabrik-places.mjs';
import { encyclopediaStubForTests } from '../lib/kerala-encyclopedia.mjs';

assert.equal(KERALA_DISTRICTS.length, 14);
assert.equal(assignDistrict(8.5241, 76.9366).slug, 'thiruvananthapuram');
assert.equal(assignDistrict(9.9816, 76.2999).slug, 'ernakulam');
assert.equal(assignDistrict(1, 1), null);

const place = compactPlace({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [76.9366, 8.5241] },
  properties: { '@id': 'node/1', name: 'Sample Cafe', amenity: 'cafe', 'addr:street': 'MG Road' }
});
assert.equal(place.id, 'node/1');
assert.equal(place.kind, 'amenity');
assert.equal(place.road, 'MG Road');
const unnamed = compactPlace({ geometry: { type: 'Point', coordinates: [76.9, 8.5] }, properties: { amenity: 'cafe' } });
assert.equal(unnamed.type, 'cafe');
assert.match(unnamed.name, /Unnamed|cafe/i);

assert.equal(shardPlaces(new Array(12001).fill(0)).length, 5); // FREE_TIER_CAPS.placesPerShard = 3000
const plan = coveragePlanDocument();
assert.equal(plan.scope.region, 'Kerala, India');
assert.equal(plan.timeline.targetDays, 1);

const features = [
  { type: 'Feature', geometry: { type: 'Point', coordinates: [76.9366, 8.5241] }, properties: { '@id': 'node/11', name: 'A', amenity: 'cafe' } },
  { type: 'Feature', geometry: { type: 'Point', coordinates: [76.9367, 8.5242] }, properties: { '@id': 'node/11', name: 'A-dup', amenity: 'cafe' } },
  { type: 'Feature', geometry: { type: 'Point', coordinates: [76.6141, 8.8932] }, properties: { '@id': 'node/33', name: 'Kollam Cafe', amenity: 'cafe' } },
  { type: 'Feature', geometry: { type: 'Point', coordinates: [76.2673, 9.9312] }, properties: { '@id': 'node/22', name: 'B', shop: 'bakery' } }
];
const parsed = placesFromFeatures(features);
assert.equal(parsed.accepted, 3);
assert.equal(parsed.byDistrict.get('thiruvananthapuram').size, 1);
assert.equal(parsed.byDistrict.get('kollam').size, 1);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kerala-cov-'));
const fixture = path.join(root, 'fixture.geojsonl');
fs.writeFileSync(fixture, features.map(f => JSON.stringify(f)).join('\n') + '\n');
for (const prefix of ['data/map-directory', 'public/data/map-directory']) {
  fs.mkdirSync(path.join(root, prefix), { recursive: true });
  fs.writeFileSync(path.join(root, prefix, 'index.json'), JSON.stringify({ version: 1, cells: [], totalPlaces: 0 }));
}
const first = await collectKeralaDistricts({
  root,
  cacheDir: path.join(root, 'cache'),
  workDir: path.join(root, 'work'),
  geojsonlPath: fixture,
  districtsPerRun: 1
});
assert.equal(first.published.length, 1);
assert.equal(first.published[0].slug, 'thiruvananthapuram');
assert.ok(fs.existsSync(path.join(root, 'public/data/map-directory/districts/thiruvananthapuram/part-000.json')));
assert.ok(fs.existsSync(path.join(root, 'public/data/map-directory/search/thiruvananthapuram.json')));
assert.equal(fs.existsSync(path.join(root, 'data/map-directory/districts/thiruvananthapuram')), false, 'district shards are single-copy under public/');
const second = await collectKeralaDistricts({
  root,
  cacheDir: path.join(root, 'cache'),
  workDir: path.join(root, 'work'),
  geojsonlPath: fixture,
  districtsPerRun: 1
});
assert.equal(second.published[0].slug, 'kollam');
const progress = JSON.parse(fs.readFileSync(path.join(root, 'data/map-directory/progress.json'), 'utf8'));
assert.deepEqual(progress.completedDistricts.sort(), ['kollam', 'thiruvananthapuram']);
const encRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kerala-enc-'));
const enc = await encyclopediaStubForTests(encRoot);
assert.ok(enc.kinds.district?.count >= 1);
assert.ok(fs.existsSync(path.join(encRoot, 'public/data/kerala-encyclopedia/index.json')));
assert.ok(fs.existsSync(path.join(encRoot, 'data/kerala-encyclopedia/index.json')), 'slim data index for source-status');
assert.ok(fs.existsSync(path.join(encRoot, 'public/data/kerala-encyclopedia/district')));
fs.rmSync(encRoot, { recursive: true, force: true });
fs.rmSync(root, { recursive: true, force: true });
console.log('Kerala coverage: district assignment, compact places, resumable Geofabrik shard publish, encyclopedia stub OK');
