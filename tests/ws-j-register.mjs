/**
 * WS-J: register() modules expose replacement titles and keep legacy mounts.
 */
import assert from 'node:assert/strict';
import { register as registerWeb } from '../public/js/web-tools-extra.js';
import { register as registerProduct } from '../public/js/product-directory.js';
import { register as registerMap } from '../public/js/map-directory.js';
import { register as registerKerala } from '../public/js/kerala-directory-full.js';
import { register as registerMaps } from '../public/js/maps-tool.js';
import { register as registerOsint } from '../public/js/osint-advanced.js';
import { register as registerCity } from '../public/js/city-directory.js';
import { register as registerMusic } from '../public/js/music-directory.js';
import { register as registerStatus } from '../public/js/source-status-tool.js';
import { KERALA_DISTRICTS } from '../public/js/kerala-directory-full.js';

const handlers = {};
for (const reg of [
  registerWeb, registerProduct, registerMap, registerKerala,
  registerMaps, registerOsint, registerCity, registerMusic, registerStatus
]) {
  reg(handlers);
}

const required = [
  'Connection Information',
  'Public Page Text Extractor',
  'Network Speed Test Interface',
  'Webpage Asset Saver',
  'Price List CSV Cleaner',
  'Product Catalog',
  'Product Directory — Nationwide (Limited)',
  'Saved Map Scans',
  'Map Auto Scraper — Background',
  'Kerala District Lookup',
  'Kerala Expansion — 10 Day Sprint',
  'Maps',
  'OSINT Advanced',
  'Trivandrum Shop Directory',
  'Trivandrum Music Places Directory',
  'Music Directory — Worldwide Open Search',
  'Data Sources — Coverage & Health'
];

for (const title of required) {
  assert.equal(typeof handlers[title], 'function', `missing handler for ${title}`);
}

assert.equal(KERALA_DISTRICTS.length, 14);
assert.ok(KERALA_DISTRICTS.some(d => /Thiruvananthapuram/i.test(d.name)));

console.log(`ws-j-register ok: ${required.length} titles registered`);
