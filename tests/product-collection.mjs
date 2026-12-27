import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import {
  collectOpenProducts,
  ensureDrySeed,
  harvestDump,
  productFromOff,
  productFromOpenLibrary,
  productFromWikidata,
  DRY_SEED_RECORDS,
  DUMP_SOURCES
} from '../lib/open-product-collector.mjs';
import productApi from '../lib/api/product-directory.js';

function gzipTsv(header, rows) {
  const body = [header.join('\t'), ...rows.map(r => r.join('\t'))].join('\n') + '\n';
  return gzipSync(Buffer.from(body, 'utf8'));
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'megaplan-product-'));
try {
  const dir = path.join(root, 'data');
  const publicDir = path.join(root, 'public');
  fs.mkdirSync(dir);
  fs.mkdirSync(publicDir);

  assert.equal(productFromOff({ code: '123', product_name: 'Tea', brands: 'Tata', categories_tags: ['en:teas'] }, { key: 'off', host: 'x', label: 'Open Food Facts', license: 'ODbL' }, 't').id, 'off:123');
  assert.equal(productFromOpenLibrary({ key: '/works/OL1W', title: 'Book' }, 't').category, 'books');
  assert.equal(productFromWikidata({ item: { value: 'http://www.wikidata.org/entity/Q1' }, itemLabel: { value: 'Brand' } }, 't').id, 'wd:Q1');

  const seeded = ensureDrySeed({ dir, publicDir, overwriteSeed: true });
  assert.equal(seeded.distinct, DRY_SEED_RECORDS.length);
  assert.ok(fs.existsSync(path.join(dir, 'shards', 'seed.json')));
  assert.ok(!fs.existsSync(path.join(publicDir, 'shards')), 'public must not mirror shards');
  const pubIndex = JSON.parse(fs.readFileSync(path.join(publicDir, 'index.json'), 'utf8'));
  assert.ok((pubIndex.products || []).length <= 24, 'public index stays slim');
  assert.equal(seeded.cursor.bulkCompletedAt, null);

  // Tiny gzip dump fixture for India filtering (no network).
  const header = ['code', 'url', 'product_name', 'brands', 'categories_tags', 'countries_tags'];
  const dumpBuf = gzipTsv(header, [
    ['890111', 'https://example/1', 'India Snack', 'BrandA', 'en:snacks', 'en:india'],
    ['000001', 'https://example/2', 'US Only', 'BrandB', 'en:snacks', 'en:united-states'],
    ['890222', 'https://example/3', 'Barcode India', 'BrandC', 'en:drinks', '']
  ]);
  const dumpMeta = { ...DUMP_SOURCES[0] };
  const dumpFetch = async () => ({
    ok: true,
    body: Readable.toWeb(Readable.from([dumpBuf])),
    headers: { get: () => null }
  });
  const harvested = await harvestDump({ meta: dumpMeta, fetchImpl: dumpFetch, now: () => '2026-01-01T00:00:00.000Z' });
  assert.equal(harvested.kept, 2, 'dump keeps india tag or 890 barcode only');
  assert.ok(harvested.records.every(r => r.id.startsWith('off:')));

  // Mocked bulk path: inject dumpHarvest + API fetchImpl for OL/WD
  let olCalls = 0;
  let wdCalls = 0;
  const fetchImpl = async url => {
    const u = String(url);
    if (u.includes('openlibrary.org')) {
      olCalls++;
      return {
        ok: true,
        json: async () => ({ docs: [{ key: `/works/OL${olCalls}W`, title: `Book ${olCalls}`, author_name: ['A'] }] }),
        headers: { get: () => null },
        body: { cancel: async () => {} }
      };
    }
    if (u.includes('wikidata.org')) {
      wdCalls++;
      return {
        ok: true,
        json: async () => ({
          results: {
            bindings: [{ item: { value: `http://www.wikidata.org/entity/Q${wdCalls}` }, itemLabel: { value: `Brand ${wdCalls}` } }]
          }
        }),
        headers: { get: () => null },
        body: { cancel: async () => {} }
      };
    }
    throw Error(`unexpected fetch ${u}`);
  };

  const fakeDump = async ({ meta }) => ({
    records: [
      {
        id: `${meta.key}:bulk1`,
        title: `${meta.label} item`,
        brand: 'X',
        category: 'snacks',
        barcode: '890999',
        countries: 'en:india',
        source: meta.label,
        license: 'ODbL',
        url: `https://example/${meta.key}`,
        indexedAt: '2026-01-01T00:00:00.000Z'
      }
    ],
    kept: 1,
    scanned: 10,
    source: meta.label
  });

  const bulk = await collectOpenProducts({
    dir,
    publicDir,
    fetchImpl,
    mode: 'bulk',
    pages: 2,
    delay: async () => {},
    dumpHarvest: fakeDump
  });
  assert.equal(bulk.mode, 'bulk');
  assert.ok(bulk.cursor.bulkCompletedAt);
  // Bulk rewrites shards (seed is replaced), so expect dump + OL + WD rows only.
  assert.ok(bulk.distinct >= 5, `bulk should include dump + OL + WD rows, got ${bulk.distinct}`);
  assert.ok(!fs.existsSync(path.join(publicDir, 'shards')), 'still no public shard mirror after bulk');
  assert.ok(fs.readdirSync(path.join(dir, 'shards')).some(x => /^s\d{3}\.json$/.test(x)));
  assert.ok(!fs.existsSync(path.join(dir, 'shards', 'seed.json')), 'bulk replaces seed shard');

  const refresh = await collectOpenProducts({
    dir,
    publicDir,
    fetchImpl: async url => {
      const u = String(url);
      if (u.includes('/api/v2/search')) {
        return {
          ok: true,
          json: async () => ({
            count: 1,
            page: 1,
            page_count: 1,
            page_size: 100,
            products: [{ code: '890777', product_name: 'Refresh Item', brands: 'R', categories_tags: ['en:snacks'], countries_tags: ['en:india'] }]
          }),
          headers: { get: () => null },
          body: { cancel: async () => {} }
        };
      }
      return fetchImpl(url);
    },
    mode: 'auto',
    pages: 2,
    delay: async () => {}
  });
  assert.equal(refresh.mode, 'refresh', 'second auto run must be light refresh');

  await assert.rejects(
    collectOpenProducts({ dir, publicDir, fetchImpl: async () => { throw Error('offline'); }, pages: 1, mode: 'refresh' }),
    /state unchanged/
  );

  // Live API against committed repo seed
  const callApi = async url => {
    const res = { statusCode: 200, setHeader() {}, end(x) { this.body = JSON.parse(x); } };
    await productApi({ method: 'GET', url, headers: {} }, res);
    return res;
  };
  const browse = await callApi('/api/product-directory?action=browse&limit=20');
  assert.equal(browse.statusCode, 200);
  assert.ok(browse.body.count >= 1);
  const search = await callApi('/api/product-directory?action=search&q=amul');
  assert.ok(search.body.results.some(p => /amul/i.test(p.title)));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log('Open product collection: dump filter, single-copy shards, auto bulk→refresh, API browse, fail-closed OK');
