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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'megaplan-product-'));
try {
  const dir = path.join(root, 'data');
  const publicDir = path.join(root, 'public');
  fs.mkdirSync(dir);
  fs.mkdirSync(publicDir);

  const off = productFromOff({ code: '123', product_name: 'Tea', brands: 'Tata', categories_tags: ['en:teas'] }, { key: 'off', host: 'x', label: 'Open Food Facts', license: 'ODbL' }, '2026-01-01T00:00:00.000Z');
  assert.equal(off.id, 'off:123');
  assert.equal(productFromOpenLibrary({ key: '/works/OL1W', title: 'Book' }, 't').id, 'ol:/works/OL1W');
  assert.equal(productFromWikidata({ brand: { value: 'http://www.wikidata.org/entity/Q1' }, brandLabel: { value: 'Brand' } }, 't').id, 'wd:Q1');

  const seeded = ensureDrySeed({ dir, publicDir });
  assert.equal(seeded.distinct, DRY_SEED_RECORDS.length);
  assert.ok(fs.existsSync(path.join(dir, 'shards', 'seed.json')));

  let calls = 0;
  const fetchImpl = async url => {
    calls++;
    const u = String(url);
    let body = { products: [] };
    if (u.includes('openfoodfacts.org')) {
      body = { products: [{ code: `990${calls}`, product_name: `Snack ${calls}`, brands: 'Test', categories_tags: ['en:snacks'], countries_tags: ['en:india'] }] };
    } else if (u.includes('openlibrary.org')) {
      body = { docs: [{ key: '/works/OL9W', title: `OL ${calls}`, author_name: ['Author'] }] };
    } else if (u.includes('wikidata.org')) {
      body = { results: { bindings: [{ brand: { value: 'http://www.wikidata.org/entity/Q99' }, brandLabel: { value: 'WikiBrand' } }] } };
    }
    return { ok: true, json: async () => body, headers: { get: () => null }, body: { cancel: async () => {} } };
  };

  const first = await collectOpenProducts({ dir, publicDir, fetchImpl, mode: 'bulk', pages: 2, delay: async () => {} });
  assert.equal(first.completed, 2);
  assert.ok(first.distinct >= DRY_SEED_RECORDS.length + 1);
  const index = JSON.parse(fs.readFileSync(path.join(publicDir, 'index.json'), 'utf8'));
  assert.ok(index.totalProducts >= DRY_SEED_RECORDS.length);
  assert.ok(index.attribution);
  assert.equal(index.priceRanges && Object.keys(index.priceRanges).length, 0);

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
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log('Open product collection: seed, paging, dedupe, fail-closed OK');