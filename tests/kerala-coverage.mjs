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
import {
  collectKeralaEncyclopedia,
  encyclopediaStubForTests,
  isUnlabeledQid
} from '../lib/kerala-encyclopedia.mjs';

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
assert.equal(isUnlabeledQid('Q123'), true);
assert.equal(isUnlabeledQid('Queen\'s Park'), false);
assert.equal(isUnlabeledQid('Qutub Minar'), false);

const encRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kerala-enc-'));
const enc = await encyclopediaStubForTests(encRoot);
assert.ok(enc.kinds.district?.count >= 1);
assert.ok(fs.existsSync(path.join(encRoot, 'public/data/kerala-encyclopedia/index.json')));
assert.ok(fs.existsSync(path.join(encRoot, 'data/kerala-encyclopedia/index.json')), 'slim data index for source-status');
assert.ok(fs.existsSync(path.join(encRoot, 'public/data/kerala-encyclopedia/district')));

// One kind failing must not wipe siblings; only total failure refuses publish.
const partialRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kerala-enc-partial-'));
let wikiSummaryCalls = 0;
const partial = await collectKeralaEncyclopedia({
  root: partialRoot,
  kinds: ['district', 'river'],
  summaryLimit: 5,
  now: () => '2026-12-27T00:00:00.000Z',
  fetchImpl: async url => {
    const href = String(url);
    if (href.includes('query.wikidata.org')) {
      const q = decodeURIComponent(href);
      if (q.includes('Q4022')) throw Object.assign(Error('Wikidata HTTP 504'), { status: 504 });
      return new Response(JSON.stringify({
        results: {
          bindings: [
            {
              item: { value: 'http://www.wikidata.org/entity/Q162612' },
              itemLabel: { value: 'Thiruvananthapuram district' },
              wiki: { value: 'https://en.wikipedia.org/wiki/Thiruvananthapuram_district' }
            },
            {
              item: { value: 'http://www.wikidata.org/entity/Q9' },
              itemLabel: { value: 'Queen of Kerala Hills' },
              wiki: { value: null }
            },
            {
              item: { value: 'http://www.wikidata.org/entity/Q1' },
              itemLabel: { value: 'Q1' }
            }
          ]
        }
      }), { status: 200 });
    }
    wikiSummaryCalls++;
    return new Response(JSON.stringify({
      title: 'Thiruvananthapuram district',
      extract: 'A district of Kerala.',
      content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Thiruvananthapuram_district' } }
    }), { status: 200 });
  }
});
assert.ok(partial.kinds.district?.count >= 1, 'district kind kept after river failure');
assert.equal(partial.kinds.river, undefined);
assert.ok(partial.kindErrors?.river, 'river failure recorded');
assert.equal(wikiSummaryCalls, 1, 'summary only for entities with a Wikipedia sitelink');
const districtShard = JSON.parse(fs.readFileSync(
  path.join(partialRoot, 'public/data/kerala-encyclopedia/district/part-000.json'),
  'utf8'
));
assert.ok(districtShard.entities.some(e => e.name === 'Queen of Kerala Hills'), 'labels starting with Q but not Q-ids are kept');
assert.ok(!districtShard.entities.some(e => e.name === 'Q1'), 'bare Q-id labels dropped');
assert.ok(!districtShard.entities.find(e => e.name === 'Queen of Kerala Hills')?.summary, 'no wiki link → no summary');

fs.rmSync(partialRoot, { recursive: true, force: true });
fs.rmSync(encRoot, { recursive: true, force: true });
fs.rmSync(root, { recursive: true, force: true });
console.log('Kerala coverage: district assignment, compact places, resumable Geofabrik shard publish, encyclopedia stub OK');
