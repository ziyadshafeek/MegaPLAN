import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  collectOpenProducts,
  ensureDrySeed,
  productFromOff,
  productFromOpenLibrary,
  productFromWikidata,
  DRY_SEED_RECORDS
} from '../lib/open-product-collector.mjs';
import productApi from '../lib/api/product-directory.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'megaplan-product-'));
try {
  const dir = path.join(root, 'data');
  const publicDir = path.join(root, 'public');
  fs.mkdirSync(dir);
  fs.mkdirSync(publicDir);

  const off = productFromOff({ code: '123', product_name: 'Tea', brands: 'Tata', categories_tags: ['en:teas'] }, { key: 'off', host: 'x', label: 'Open Food Facts', license: 'ODbL' }, '2026-01-01T00:00:00.000Z');
  assert.equal(off.id, 'off:123');
  assert.equal(off.category, 'teas');
  const ol = productFromOpenLibrary({ key: '/works/OL1W', title: 'Book', author_name: ['A'] }, 't');
  assert.equal(ol.id, 'ol:/works/OL1W');
  assert.equal(ol.category, 'books');
  assert.equal(productFromWikidata({ brand: { value: 'http://www.wikidata.org/entity/Q1' }, brandLabel: { value: 'Brand' } }, 't').id, 'wd:Q1');

  const seeded = ensureDrySeed({ dir, publicDir });
  assert.equal(seeded.distinct, DRY_SEED_RECORDS.length);
  assert.ok(fs.existsSync(path.join(dir, 'shards', 'seed.json')));
  assert.ok(fs.existsSync(path.join(publicDir, 'shards', 'seed.json')));
  assert.equal(seeded.cursor.bulkCompletedAt, null);

  let calls = 0;
  const seenHosts = new Set();
  const fetchImpl = async url => {
    calls++;
    const u = String(url);
    seenHosts.add(new URL(u).hostname);
    let body = { products: [] };
    if (u.includes('openfoodfacts.org')) {
      body = { products: [{ code: `990${calls}`, product_name: `Snack ${calls}`, brands: 'Test', categories_tags: ['en:snacks'], countries_tags: ['en:india'] }] };
    } else if (u.includes('openbeautyfacts.org')) {
      body = { products: [{ code: `880${calls}`, product_name: `Soap ${calls}`, brands: 'Herb', categories_tags: ['en:soaps'], countries_tags: ['en:india'] }] };
    } else if (u.includes('openproductsfacts.org')) {
      body = { products: [{ code: `770${calls}`, product_name: `Flask ${calls}`, brands: 'Steel', categories_tags: ['en:kitchenware'], countries_tags: ['en:india'] }] };
    } else if (u.includes('openlibrary.org')) {
      body = { docs: [{ key: `/works/OL${calls}W`, title: `OL ${calls}`, author_name: ['Author'] }] };
    } else if (u.includes('wikidata.org')) {
      body = { results: { bindings: [{ brand: { value: `http://www.wikidata.org/entity/Q${calls}` }, brandLabel: { value: `WikiBrand ${calls}` } }] } };
    }
    return { ok: true, json: async () => body, headers: { get: () => null }, body: { cancel: async () => {} } };
  };

  // First auto run even with seed present must execute one-time bulk across all 5 sources
  const first = await collectOpenProducts({ dir, publicDir, fetchImpl, mode: 'auto', delay: async () => {} });
  assert.equal(first.mode, 'bulk', 'first auto run must execute bulk');
  assert.ok(first.cursor.bulkCompletedAt, 'bulk run marks bulkCompletedAt');
  for (const host of ['world.openfoodfacts.org', 'world.openbeautyfacts.org', 'world.openproductsfacts.org', 'openlibrary.org', 'query.wikidata.org']) {
    assert.ok(seenHosts.has(host), `bulk sweep should query ${host}`);
  }
  assert.ok(first.distinct >= DRY_SEED_RECORDS.length + 5);
  const index = JSON.parse(fs.readFileSync(path.join(publicDir, 'index.json'), 'utf8'));
  assert.ok(index.totalProducts >= DRY_SEED_RECORDS.length + 5);
  assert.ok(index.attribution);
  assert.ok(index.shardFiles.length >= 2);
  for (const shard of index.shardFiles) {
    assert.ok(fs.existsSync(path.join(publicDir, 'shards', shard)), `public mirror missing ${shard}`);
  }
  assert.equal(index.priceRanges && Object.keys(index.priceRanges).length, 0);

  // Subsequent auto run switches to light refresh
  const second = await collectOpenProducts({ dir, publicDir, fetchImpl, mode: 'auto', pages: 2, delay: async () => {} });
  assert.equal(second.mode, 'refresh', 'second auto run must execute light refresh');
  assert.equal(second.completed, 2);

  // Fail closed when all upstreams fail
  await assert.rejects(
    collectOpenProducts({ dir, publicDir, fetchImpl: async () => { throw Error('offline'); }, pages: 1, mode: 'refresh' }),
    /state unchanged/
  );

  let partial = 0;
  await assert.rejects(
    collectOpenProducts({
      dir,
      publicDir,
      pages: 2,
      mode: 'refresh',
      delay: async () => {},
      fetchImpl: async () => {
        if (++partial === 2) throw Error('page two down');
        return { ok: true, json: async () => ({ products: [{ code: '555', product_name: 'X', brands: 'Y', categories_tags: [] }] }), headers: { get: () => null }, body: { cancel: async () => {} } };
      }
    }),
    /Incomplete open product collection/
  );

  // Exercise live read-only API actions against committed repo snapshot
  const callApi = async url => {
    const res = { statusCode: 200, setHeader() {}, end(x) { this.body = JSON.parse(x); } };
    await productApi({ method: 'GET', url, headers: {} }, res);
    return res;
  };
  const browse = await callApi('/api/product-directory?action=browse&limit=20');
  assert.equal(browse.statusCode, 200);
  assert.ok(browse.body.count >= 1, 'browse returns published seed products');
  const search = await callApi('/api/product-directory?action=search&q=amul');
  assert.equal(search.statusCode, 200);
  assert.ok(search.body.results.some(p => /amul/i.test(p.title)));
  const sources = await callApi('/api/product-directory?action=sources');
  assert.equal(sources.statusCode, 200);
  assert.ok(sources.body.sources.some(s => s.name === 'Open Library' && s.license === 'CC0'));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log('Open product collection: seed, auto bulk→refresh, 5-source sweep, mirror shards, API browse/search, fail-closed OK');
