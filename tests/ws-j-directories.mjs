/**
 * WS-J acceptance: shop directory snapshot has ≥1 OSM shop with attribution;
 * product tool must not invent prices (empty feed stays empty).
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
assert.equal(product.totalProducts || 0, 0, 'product index must stay empty without an authorized feed');
assert.ok(!(product.products || []).length, 'must not invent product rows');

const map = JSON.parse(fs.readFileSync(new URL('../data/map-directory/index.json', import.meta.url)));
assert.ok((map.totalPlaces || 0) >= 1 || (map.totalCells || 0) >= 0, 'map snapshot readable');

console.log(`ws-j-directories ok: ${city.shops.length} shops, product empty=${!(product.totalProducts)}`);
