import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  parseWikidataBindings,
  importMusicBrainzJsonl,
  writeShards,
  runBulkImport,
  applyCaps,
  fetchWikidata,
  WIKIDATA_QUERIES,
  CAPS
} from '../lib/music-bulk-import.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = path.join(rootDir, 'tests/fixtures/music-bulk');
const malayalam = JSON.parse(fs.readFileSync(path.join(fixtures, 'wikidata-malayalam.json'), 'utf8'));
const indian = JSON.parse(fs.readFileSync(path.join(fixtures, 'wikidata-indian.json'), 'utf8'));

assert.ok(WIKIDATA_QUERIES.length >= 6, 'named SPARQL queries cover Malayalam and Indian music');
assert.ok(WIKIDATA_QUERIES.some(q => /Q36236/.test(q.sparql)), 'Malayalam language Q36236 is queried');
assert.ok(WIKIDATA_QUERIES.some(q => /Q668/.test(q.sparql)), 'India Q668 is queried');
assert.ok(WIKIDATA_QUERIES.some(q => /P434/.test(q.sparql)), 'MusicBrainz artist IDs requested');
assert.ok(WIKIDATA_QUERIES.some(q => /P435/.test(q.sparql)), 'MusicBrainz work IDs requested');
assert.ok(WIKIDATA_QUERIES.some(q => /P4404/.test(q.sparql)), 'MusicBrainz recording IDs requested');
assert.ok(WIKIDATA_QUERIES.some(q => /P436/.test(q.sparql)), 'MusicBrainz release-group IDs requested');

const parsedMl = parseWikidataBindings(malayalam.results.bindings, { now: '2026-12-27T00:00:00.000Z', language: 'malayalam' });
assert.equal(parsedMl[0].id, 'e5e7c80a-8c4a-4d0e-9c0a-1f2e3d4c5b6a');
assert.equal(parsedMl[0].name, 'K. J. Yesudas');
assert.equal(parsedMl[0].license, 'CC0');
assert.match(parsedMl[0].source, /Wikidata CC0/);
assert.match(parsedMl[0].musicbrainzUrl, /musicbrainz\.org\/artist\//);
assert.equal(parsedMl[1].id, 'wd:Q1234567');
assert.equal(parsedMl[1].artists, 'K. S. Chithra');
assert.equal(parsedMl[1].album, 'Naadan Paattu');
assert.equal(parsedMl[1].wikidataUrl, 'https://www.wikidata.org/wiki/Q1234567');
assert.equal(parsedMl[2].id, 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
assert.equal(parsedMl[2].role, 'soundtrack');

const parsedIn = parseWikidataBindings(indian.results.bindings, { now: '2026-12-27T00:00:00.000Z', language: 'indian' });
assert.equal(parsedIn.find(r => r.name === 'Jai Ho').id, 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff');
assert.equal(parsedIn.find(r => r.name === 'Lata Mangeshkar').id, 'wd:Q1357');
assert.equal(parsedIn.find(r => r.name === 'A. R. Rahman').language, 'tamil');

const dumped = await importMusicBrainzJsonl({ path: path.join(fixtures, 'recording-sample.jsonl'), now: '2026-12-27T00:00:00.000Z' });
const dumpNames = dumped.map(r => r.name).sort();
assert.deepEqual(dumpNames, ['Chinna Chinna Aasai', 'Harivarasanam', 'Nagumo', 'Tum Hi Ho', 'Why This Kolaveri Di']);
assert.ok(dumped.every(r => r.license === 'CC0' && r.source === 'MusicBrainz CC0'));
assert.ok(!dumped.some(r => /Shape of You|Lemon|Bohemian/.test(r.name)), 'unrelated dump rows must be dropped');

const cappedDump = await importMusicBrainzJsonl({ path: path.join(fixtures, 'recording-sample.jsonl'), maxRecords: 2 });
assert.equal(cappedDump.length, 2);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'megaplan-music-bulk-'));
try {
  const dir = path.join(tmp, 'data/music-directory');
  const publicDir = path.join(tmp, 'public/data/music-directory');
  fs.mkdirSync(path.join(dir, 'shards'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'shards', '00-00000.json'), JSON.stringify({ records: [{ id: 'old', name: 'Old sample' }] }));
  const duped = [
    parsedMl[0],
    { ...parsedMl[0], album: 'Updated album' },
    parsedMl[1],
    parsedIn[0]
  ];
  const written = writeShards({ dir, publicDir, records: duped, mode: 'bulk', now: '2026-12-27T00:00:00.000Z' });
  assert.equal(written.index.totalTracks, 3, 'writeShards dedupes by id');
  const publicIndex = JSON.parse(fs.readFileSync(path.join(publicDir, 'index.json'), 'utf8'));
  assert.equal(publicIndex.totalTracks, 3);
  assert.ok(!fs.existsSync(path.join(publicDir, 'browse.json')), 'public tree stays slim — no browse duplicate');
  assert.ok(!fs.existsSync(path.join(publicDir, 'shards')), 'public tree does not mirror shards');
  assert.match(publicIndex.note || '', /slim index/i);
  assert.ok(!fs.existsSync(path.join(dir, 'shards', '00-00000.json')), 'bulk mode replaces search-sample shards');
  const shardFiles = fs.readdirSync(path.join(dir, 'shards')).filter(x => x.endsWith('.json'));
  assert.ok(shardFiles.some(n => n.startsWith('bulk-ml-')));
  const shardRaw = fs.readFileSync(path.join(dir, 'shards', shardFiles[0]), 'utf8');
  assert.equal(shardRaw.includes('\n  '), false, 'shards are compact JSON');
  const cursorlessIndex = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  assert.ok(Array.isArray(cursorlessIndex.shardManifest) && cursorlessIndex.shardManifest.length >= 1);
  assert.ok(cursorlessIndex.languages);

  const many = Array.from({ length: 52000 }, (_, i) => ({
    id: `wd:Q${i + 1}`,
    name: `Track ${i + 1}`,
    artists: 'Artist',
    album: '',
    language: i < 100 ? 'malayalam' : 'hindi',
    role: 'song',
    external_url: `https://www.wikidata.org/wiki/Q${i + 1}`,
    musicbrainzUrl: '',
    wikidataUrl: `https://www.wikidata.org/wiki/Q${i + 1}`,
    source: 'Wikidata CC0',
    license: 'CC0',
    indexedAt: '2026-12-27T00:00:00.000Z'
  }));
  const capped = applyCaps(many);
  assert.equal(capped.records.length, CAPS.maxRecords);
  assert.ok(capped.shards.length <= CAPS.maxShards);
  assert.ok(capped.bytes <= CAPS.maxShardBytes);
  const capWrite = writeShards({
    dir: path.join(tmp, 'cap-data'),
    publicDir: path.join(tmp, 'cap-public'),
    records: many,
    mode: 'bulk',
    now: '2026-12-27T00:00:00.000Z'
  });
  assert.equal(capWrite.index.totalTracks, CAPS.maxRecords);
  assert.ok(capWrite.shards <= CAPS.maxShards);
  assert.ok(capWrite.bytes <= CAPS.maxShardBytes);

  const bulkRoot = path.join(tmp, 'bulk-root');
  const bulk = await runBulkImport({
    mode: 'bulk',
    root: bulkRoot,
    fixturePath: fixtures,
    delay: async () => {},
    now: () => '2026-12-27T01:00:00.000Z'
  });
  assert.ok(bulk.distinct >= 5, 'fixture bulk import writes verified records');
  assert.ok(bulk.shards >= 1);
  const bulkIndex = JSON.parse(fs.readFileSync(path.join(bulkRoot, 'public/data/music-directory/index.json'), 'utf8'));
  assert.equal(bulkIndex.totalTracks, bulk.distinct);
  assert.match(bulkIndex.source, /Wikidata CC0|MusicBrainz CC0/);
  assert.ok(!fs.existsSync(path.join(bulkRoot, 'public/data/music-directory/browse.json')));
  const bulkCursor = JSON.parse(fs.readFileSync(path.join(bulkRoot, 'data/music-directory/cursor.json'), 'utf8'));
  assert.equal(bulkCursor.mode, 'bulk');
  assert.ok(bulkCursor.lastBulkAt);
  const names = new Set();
  for (const shard of fs.readdirSync(path.join(bulkRoot, 'data/music-directory/shards'))) {
    for (const rec of JSON.parse(fs.readFileSync(path.join(bulkRoot, 'data/music-directory/shards', shard), 'utf8')).records) names.add(rec.name);
  }
  assert.ok(names.has('Harivarasanam') || names.has('K. J. Yesudas'), 'fixture dump or Wikidata rows merge into bulk shards');
  assert.ok(names.has('K. J. Yesudas'));

  const refresh = await runBulkImport({
    mode: 'refresh',
    root: bulkRoot,
    fixturePath: fixtures,
    delay: async () => {},
    now: () => '2026-12-27T02:00:00.000Z'
  });
  assert.ok(refresh.distinct >= bulk.distinct);
  const refreshCursor = JSON.parse(fs.readFileSync(path.join(bulkRoot, 'data/music-directory/cursor.json'), 'utf8'));
  assert.equal(refreshCursor.mode, 'refresh');
  assert.ok(refreshCursor.lastRefreshAt);
  assert.notEqual(refreshCursor.queryCursor, bulkCursor.queryCursor);

  await assert.rejects(runBulkImport({
    mode: 'bulk',
    root: path.join(tmp, 'fail-root'),
    fetchImpl: async () => ({ ok: false, status: 503, headers: { get: () => null }, body: { cancel: async () => {} } }),
    delay: async () => {},
    maxQueries: 1,
    skipPublicDump: true
  }), /failed closed/);

  const keepRoot = path.join(tmp, 'keep-root');
  await runBulkImport({ mode: 'bulk', root: keepRoot, fixturePath: fixtures, delay: async () => {}, now: () => '2026-12-27T03:00:00.000Z' });
  await assert.rejects(runBulkImport({
    mode: 'refresh',
    root: keepRoot,
    fetchImpl: async () => ({ ok: false, status: 500, headers: { get: () => null }, body: { cancel: async () => {} } }),
    delay: async () => {},
    maxQueries: 1,
    skipPublicDump: true
  }), /Refresh failed/);
  assert.ok(JSON.parse(fs.readFileSync(path.join(keepRoot, 'data/music-directory/index.json'), 'utf8')).totalTracks > 0, 'failed refresh leaves prior snapshot');

  // Tiny local dump tar (no network): streams mbdump/recording and filters Indian keywords.
  const { importMusicBrainzDumpArchive } = await import('../lib/musicbrainz-dump.mjs');
  const tarFixture = path.join(fixtures, 'recording-sample.tar.xz');
  assert.ok(fs.existsSync(tarFixture));
  const fromTar = await importMusicBrainzDumpArchive({ archivePath: tarFixture, entity: 'recording', maxRecords: 50, now: '2026-12-27T00:00:00.000Z' });
  assert.ok(fromTar.records.length >= 1, 'local dump tar yields filtered CC0 rows');
  assert.ok(fromTar.records.every(r => r.license === 'CC0' && r.source === 'MusicBrainz CC0'));
  assert.ok(!fromTar.records.some(r => /bohemian|shape of you/i.test(r.name)), 'unrelated dump rows stay filtered out');

  let calls = 0;
  const waits = [];
  const recovered = await fetchWikidata('SELECT ?item WHERE { ?item ?p ?o } LIMIT 1', {
    delay: async ms => waits.push(ms),
    fetchImpl: async () => {
      calls++;
      if (calls < 3) return { ok: false, status: 503, headers: { get: () => null }, body: { cancel: async () => {} } };
      return { ok: true, json: async () => malayalam };
    }
  });
  assert.equal(recovered.results.bindings.length, malayalam.results.bindings.length);
  assert.deepEqual(waits, [10000, 20000]);

  const cliRoot = path.join(tmp, 'cli-root');
  const cli = spawnSync(process.execPath, [
    path.join(rootDir, 'scripts/music-bulk-import.mjs'),
    '--mode', 'bulk',
    '--fixture', fixtures,
    '--root', cliRoot
  ], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr || cli.stdout);
  assert.match(cli.stdout, /distinct records/);
  const cliFail = spawnSync(process.execPath, [
    path.join(rootDir, 'scripts/music-bulk-import.mjs'),
    '--mode', 'nope'
  ], { encoding: 'utf8' });
  assert.notEqual(cliFail.status, 0);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('Music bulk import: SPARQL parse, dump filter, shard caps, fixture bulk/refresh, fail-closed OK');
