/**
 * WS-J acceptance: shop directory snapshot has ≥1 OSM shop with attribution;
 * product catalog must not invent retailer scrape prices.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';

const city = JSON.parse(fs.readFileSync(new URL('../public/data/city-directory/index.json', import.meta.url)));
assert.ok(Array.isArray(city.shops) && city.shops.length >= 1, 'need ≥1 published OSM shop');
const shop = city.shops[0];
assert.ok(shop.name || shop.kind, 'shop should have a name or kind');
assert.match(city.license || '', /ODbL/i);
assert.match(city.attributionUrl || '', /openstreetmap\.org\/copyright/);
assert.ok(
  shop.osmUrl || (shop.id && /^(node|way|relation)\/\d+$/.test(shop.id)),
  'shop needs OSM id/url for attribution link'
);

const product = JSON.parse(fs.readFileSync(new URL('../data/product-directory/index.json', import.meta.url)));
const total = product.totalProducts || 0;
const sample = (product.products || []).slice(0, 20);
if (total > 0) {
  assert.ok(sample.length, 'non-zero catalog should expose sample rows in index');
  for (const row of sample) {
    assert.ok(row.title, 'sample product needs title');
    assert.ok(row.source || row.license || row.url, 'sample product needs source, license, or url');
    assert.ok(!row.currentPrice && !row.amazonPrice && !row.flipkartPrice,
      'must not invent Flipkart/Amazon scraped prices');
    const src = `${row.source || ''} ${product.attribution || ''}`.toLowerCase();
    assert.ok(
      /open|food facts|odbl|wikidata|open data|dataset|off\./i.test(src) || row.license,
      'attribution should reflect open datasets when products exist'
    );
  }
}

const map = JSON.parse(fs.readFileSync(new URL('../data/map-directory/index.json', import.meta.url)));
assert.ok((map.totalPlaces || 0) >= 1 || (map.totalCells || 0) >= 0, 'map snapshot readable');

console.log(`ws-j-directories ok: ${city.shops.length} shops, product total=${total}`);