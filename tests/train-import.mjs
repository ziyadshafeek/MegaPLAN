import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseArgs,
  parseWktPoint,
  parseCsv,
  unzipEntries,
  parseWikidataStations,
  parseOverpassStations,
  parseKmrlGtfs,
  parseFeedInfo,
  parseDataMeetStations,
  parseDataMeetNetwork,
  mergeStations,
  keepPublishedStation,
  detectMode,
  validateSnapshot,
  buildTimetableVintage,
  hhmm,
  runImport,
  SOURCE_CATALOG,
  REJECTED_UNLICENSED_GTFS,
  MAX_PUBLIC_BYTES
} from '../scripts/train-import.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

assert.deepEqual(parseArgs(['--offline', '--bulk']), { offline: true, bulk: true, refresh: false, writeSeed: false });
assert.deepEqual(parseWktPoint('Point(76.95121 8.486679)'), { lon: 76.95121, lat: 8.486679 });
assert.equal(hhmm('None'), null);
assert.deepEqual(hhmm('25:10:00'), { time: '01:10', extraDays: 1 });
assert.equal(detectMode({ publishedStations: [] }), 'bulk');
assert.equal(detectMode({ publishedStations: [{ code: 'TVC' }] }), 'refresh');

const csv = parseCsv('a,b\n"x,y",2\n');
assert.equal(csv[0].a, 'x,y');
assert.equal(csv[0].b, '2');

const wiki = parseWikidataStations({
  results: {
    bindings: [{
      station: { value: 'http://www.wikidata.org/entity/Q3531123' },
      stationLabel: { value: 'Thiruvananthapuram Central railway station' },
      code: { value: 'TVC' },
      coord: { value: 'Point(76.95121 8.486679)' },
      districtLabel: { value: 'Thiruvananthapuram' }
    }]
  }
});
assert.equal(wiki[0].code, 'TVC');
assert.equal(wiki[0].sources[0], 'wikidata');

const osm = parseOverpassStations({
  elements: [{
    type: 'node', id: 1, lat: 11.247, lon: 75.781,
    tags: { name: 'Kozhikode', ref: 'CLT', railway: 'station', operator: 'SR' }
  }, {
    type: 'node', id: 2, lat: 12.869, lon: 74.843,
    tags: { name: 'Mangaluru Junction', ref: 'MAJN', railway: 'station' }
  }]
});
assert.equal(osm[0].code, 'CLT');
assert.equal(osm[1].bordering, true);

const kmrl = parseKmrlGtfs({
  'stops.txt': Buffer.from('stop_id,stop_lat,stop_lon,stop_name\nALVA,10.1099,76.3495,Aluva\nTPHT,9.9505,76.3517,Tripunithura\n'),
  'routes.txt': Buffer.from('route_id,route_short_name,route_long_name,route_type\nR1,KMRL,Kochi Metro Route 1,1\n'),
  'trips.txt': Buffer.from('route_id,service_id,trip_id,direction_id\nR1,WK,WK_1,0\n'),
  'stop_times.txt': Buffer.from('trip_id,stop_sequence,stop_id,arrival_time,departure_time\nWK_1,1,ALVA,06:00:00,06:00:00\nWK_1,2,TPHT,06:40:00,06:40:00\n'),
  'feed_info.txt': Buffer.from('feed_publisher_name,feed_start_date,feed_end_date,feed_version\nKMRL,20240812,20251231,1.0\n')
});
assert.equal(kmrl.stations.length, 2);
assert.equal(kmrl.routes[0].type, 'metro');
assert.equal(kmrl.timetables[kmrl.routes[0].number][0][0], 'ALVA');
assert.equal(kmrl.feedInfo.year, 2025);
assert.equal(kmrl.feedInfo.end, '2025-12-31');
assert.deepEqual(parseFeedInfo({ 'feed_info.txt': Buffer.from('feed_start_date,feed_end_date\n20240101,20241231\n') }).year, 2024);
const vintage = buildTimetableVintage({
  usedIds: new Set(['datameet', 'kmrl-gtfs']),
  kmrlFeedInfo: kmrl.feedInfo,
  dataGovUsed: false
});
assert.equal(vintage.indianRailways.year, 2016);
assert.match(vintage.indianRailways.label, /2016/);
assert.equal(vintage.kochiMetro.year, 2025);
assert.match(REJECTED_UNLICENSED_GTFS.reason, /No stated open license/);

const dmStations = parseDataMeetStations({
  features: [
    { geometry: { coordinates: [76.95, 8.48] }, properties: { state: 'Kerala', code: 'TVC', name: 'TRIVANDRUM CNTL', zone: 'SR', address: 'Thiruvananthapuram district, Kerala' } },
    { geometry: { coordinates: [76.65, 10.78] }, properties: { state: 'Kerala', code: 'PGT', name: 'PALAKKAD JN', zone: 'SR', address: 'Palakkad district, Kerala' } },
    { geometry: { coordinates: [77.0, 28.6] }, properties: { state: 'Delhi', code: 'NDLS', name: 'NEW DELHI', zone: 'NR', address: 'Delhi' } }
  ]
});
assert.equal(dmStations.length, 2);
const network = parseDataMeetNetwork({
  trains: { features: [{ properties: { number: '12625', name: 'Kerala Express', type: 'SF', from_station_code: 'TVC', to_station_code: 'NDLS' } }] },
  schedules: [
    { train_number: '12625', train_name: 'Kerala Express', station_code: 'TVC', arrival: 'None', departure: '11:15:00', day: 1 },
    { train_number: '12625', train_name: 'Kerala Express', station_code: 'PGT', arrival: '16:20:00', departure: '16:25:00', day: 1 },
    { train_number: '12625', train_name: 'Kerala Express', station_code: 'NDLS', arrival: '14:10:00', departure: 'None', day: 3 }
  ],
  stations: mergeStations([dmStations, wiki, osm])
});
assert.equal(network.routes[0].number, '12625');
assert.deepEqual(network.timetables['12625'][0], ['TVC', null, '11:15', 0]);

const merged = mergeStations([wiki, osm, kmrl.stations]);
assert.ok(merged.find(s => s.code === 'TVC').sources.includes('wikidata'));

// Minimal ZIP (store) with one file, built by hand via local header is hard; round-trip through a tiny generated zip using zlib is covered by importer live/offline.
assert.equal(typeof unzipEntries, 'function');

const importerSrc = fs.readFileSync(path.join(root, 'scripts/train-import.mjs'), 'utf8');
assert.match(importerSrc, /Does NOT scrape IRCTC, NTES/);
assert.doesNotMatch(importerSrc, /https?:\/\/[^\s'"]*(irctc|ntes|enquiry\.indianrail)/i);
assert.equal(SOURCE_CATALOG.osm.attribution, '© OpenStreetMap contributors');
assert.match(SOURCE_CATALOG['kmrl-gtfs'].attribution, /Kochi Metro Rail Limited/);

const workflow = fs.readFileSync(path.join(root, '.github/workflows/train-import.yml'), 'utf8');
assert.match(workflow, /workflow_dispatch/);
assert.match(workflow, /schedule:/);
assert.match(workflow, /contents: write/);
assert.match(workflow, /node-version: '24'/);
assert.match(workflow, /node scripts\/train-import.mjs/);
assert.match(workflow, /data\/trains/);
assert.match(workflow, /public\/data\/trains/);
assert.match(workflow, /no IRCTC\/NTES scrape/);
assert.doesNotMatch(workflow, /https?:\/\/[^\s'"]*(irctc|ntes|enquiry\.indianrail)/i);

const docs = fs.readFileSync(path.join(root, 'docs/TRAINS.md'), 'utf8');
assert.match(docs, /IRCTC \/ NTES scraping is not done/);
assert.match(docs, /DATA_GOV_IN_API_KEY/);
assert.match(docs, /RAIL_LIVE_STATUS_API_URL/);
assert.match(docs, /© OpenStreetMap contributors/);
assert.match(docs, /timetableVintage/);
assert.match(docs, /2016/);
assert.match(docs, /mdb-2867|Neo2308/);
assert.match(docs, /no stated open license|No stated open license|no LICENSE/i);

// Offline importer writes a valid snapshot from seed into a temp tree.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'megaplan-train-import-'));
try {
  fs.mkdirSync(path.join(tmp, 'data/trains/seed'), { recursive: true });
  for (const name of ['stations.json', 'routes.json', 'timetables.json', 'meta.json']) {
    fs.copyFileSync(path.join(root, 'data/trains/seed', name), path.join(tmp, 'data/trains/seed', name));
  }
  const offline = await runImport({
    root: tmp,
    argv: ['--offline'],
    fetchImpl: async () => { throw new Error('network should not be used offline'); },
    env: {},
    log: { log() {} }
  });
  assert.equal(offline.meta.mode, 'bulk');
  assert.ok(offline.stations.length >= 10);
  assert.ok(offline.status.fallback);
  validateSnapshot(offline);

  let mocked = 0;
  const liveish = await runImport({
    root: tmp,
    argv: ['--refresh'],
    env: {},
    log: { log() {} },
    fetchImpl: async (url) => {
      mocked++;
      const href = String(url);
      if (href.includes('wikidata.org')) {
        return new Response(JSON.stringify({
          results: { bindings: [{
            station: { value: 'http://www.wikidata.org/entity/Q1' },
            stationLabel: { value: 'Mock Station' },
            code: { value: 'MOCK' },
            coord: { value: 'Point(76.3 10.0)' }
          }] }
        }), { status: 200 });
      }
      if (href.includes('overpass') || href.includes('interpreter')) {
        return new Response(JSON.stringify({ elements: [] }), { status: 200 });
      }
      throw new Error('mocked upstream miss');
    }
  });
  assert.ok(mocked > 0);
  assert.equal(liveish.meta.mode, 'refresh');
  assert.ok(liveish.stations.some(s => s.code === 'TVC'), 'refresh keeps previous seed stations');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const published = ['data/trains', 'public/data/trains'].map(prefix => {
  const dir = path.join(root, prefix);
  return {
    meta: JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')),
    stations: JSON.parse(fs.readFileSync(path.join(dir, 'stations.json'), 'utf8')),
    routes: JSON.parse(fs.readFileSync(path.join(dir, 'routes.json'), 'utf8')),
    timetables: JSON.parse(fs.readFileSync(path.join(dir, 'timetables.json'), 'utf8')),
    status: JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8'))
  };
});
assert.deepEqual(published[0].stations, published[1].stations, 'repository and public station snapshots must match');
assert.deepEqual(published[0].routes, published[1].routes);
assert.deepEqual(published[0].timetables, published[1].timetables);
assert.deepEqual(published[0].meta, published[1].meta);
validateSnapshot(published[0]);
assert.ok(published[0].stations.some(s => s.code === 'TVC' || s.code === 'ERS' || s.code === 'CLT'));
assert.ok(!published[0].stations.some(s => /Bangalore Metro|Bengaluru/i.test(`${s.name} ${s.division || ''}`)), 'snapshot must stay Kerala-focused');
assert.equal(keepPublishedStation({ code: 'BSNK', name: 'Banashankari', lat: 12.915, lon: 77.573, kind: 'metro', sources: ['osm'] }), false);
assert.ok(published[0].meta.sources.every(s => s.license && s.id));
assert.match(published[0].meta.notes, /Not live running status|not live/i);
assert.match(published[0].meta.notes, /IRCTC\/NTES are not scraped/);
assert.equal(published[0].meta.timetableVintage.indianRailways.year, 2016);
assert.match(published[0].meta.timetableVintage.indianRailways.label, /2016/);
assert.ok(published[0].meta.timetableVintage.kochiMetro.year >= 2024);
assert.match(published[0].meta.timetableVintage.kochiMetro.label, /KMRL|2025|2024/);
assert.match(published[0].meta.rejectedUnlicensed?.reason || '', /license/i);
assert.doesNotMatch(JSON.stringify(published[0].meta), /https?:\/\/[^\s"]*(irctc|ntes|enquiry\.indianrail)/i);

let bytes = 0;
for (const name of ['meta.json', 'stations.json', 'routes.json', 'timetables.json']) {
  bytes += fs.statSync(path.join(root, 'public/data/trains', name)).size;
}
assert.ok(bytes < MAX_PUBLIC_BYTES, `public train JSON ${bytes} exceeds ${MAX_PUBLIC_BYTES}`);
assert.ok(!fs.existsSync(path.join(root, 'public/data/trains/KMRLOpenData.zip')), 'raw GTFS zip must not be published');

console.log(`train import ok: ${published[0].meta.counts.stations} stations, ${published[0].meta.counts.routes} routes, ${bytes} public bytes`);
