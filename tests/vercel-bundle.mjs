import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { nodeFileTrace } from '@vercel/nft';
import {
  dirBytes,
  HOBBY_CATALOG_BUDGET_BYTES,
  PUBLIC_DATA_BUDGET_BYTES,
  MAX_FILE_BYTES,
  INCLUDE_DATASETS_SOFT_LIMIT_BYTES,
  projectedFullCatalogBytes
} from '../lib/data-budget.mjs';
import { expandBraceGlob, listIncludeMatches } from '../lib/vercel-include-glob.mjs';

const root = new URL('..', import.meta.url).pathname;

// Exercise the same Node file tracer Vercel uses instead of merely importing
// handlers locally (a variable import succeeds locally but disappears in /var/task).
const { fileList, warnings } = await nodeFileTrace(['api/index.js'], { base: root });
const bundled = new Set(fileList);
const handlers = fs.readdirSync(new URL('../lib/api/', import.meta.url)).filter(name => name.endsWith('.js'));
for (const name of handlers) assert.ok(bundled.has('lib/api/' + name), `Vercel bundle misses lib/api/${name}`);
for (const name of ['lib/nvidia.js', 'lib/rate-limiter.js', 'public/agent/expression.js']) assert.ok(bundled.has(name), `Vercel bundle misses ${name}`);

// Presentation PPTX stack must stay in the serverless file graph.
for (const name of [
  'lib/presentation-deck.js',
  'lib/presentation-sources.js',
  'lib/presentation-context.js',
  'node_modules/pptxgenjs/package.json',
  'node_modules/jszip/package.json',
]) {
  assert.ok(bundled.has(name), `Vercel bundle misses presentation dependency ${name}`);
}
assert.ok(
  [...bundled].some(p => p.includes('node_modules/pptxgenjs/dist/')),
  'Vercel bundle must include pptxgenjs dist files'
);

assert.equal(warnings.size, 0, [...warnings].map(String).join('\n'));

const dataBytes = dirBytes(path.join(root, 'data'));
const publicDataBytes = dirBytes(path.join(root, 'public/data'));
assert.ok(dataBytes + publicDataBytes < HOBBY_CATALOG_BUDGET_BYTES, `catalog trees exceed hobby budget: ${dataBytes + publicDataBytes}`);
assert.ok(publicDataBytes < PUBLIC_DATA_BUDGET_BYTES, `public/data exceeds budget: ${publicDataBytes}`);

const vercel = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
const includeFiles = String(vercel.functions?.['api/index.js']?.includeFiles || '');
assert.equal(
  includeFiles,
  '{node_modules/{pptxgenjs,jszip,image-size,https}/**,data/{product-directory,trains,music-directory}/**,public/data/{map-directory/{search/**,index.json},kerala-encyclopedia/**,restaurant-directory/**}}',
  'includeFiles must be one brace glob (comma lists are a single invalid pattern)'
);
assert.ok(includeFiles.startsWith('{') && includeFiles.endsWith('}'), 'includeFiles must be wrapped in outer braces');

const expanded = expandBraceGlob(includeFiles);
assert.deepEqual(expanded, [
  'data/music-directory/**',
  'data/product-directory/**',
  'data/trains/**',
  'node_modules/https/**',
  'node_modules/image-size/**',
  'node_modules/jszip/**',
  'node_modules/pptxgenjs/**',
  'public/data/kerala-encyclopedia/**',
  'public/data/map-directory/index.json',
  'public/data/map-directory/search/**',
  'public/data/restaurant-directory/**'
].sort());

const matched = listIncludeMatches(root, includeFiles);
assert.ok(matched.some(f => f.startsWith('data/music-directory/shards/') && f.endsWith('.json')), 'includeFiles glob must match music shards');
assert.ok(matched.some(f => f.startsWith('data/product-directory/shards/') && f.endsWith('.json')), 'includeFiles glob must match product shards');
assert.ok(matched.some(f => f.startsWith('data/trains/') && f.endsWith('.json')), 'includeFiles glob must match train snapshot files');
assert.ok(matched.some(f => f.startsWith('node_modules/pptxgenjs/')), 'includeFiles glob must match pptxgenjs');
assert.ok(
  matched.some(f => f === 'public/data/map-directory/index.json') || matched.some(f => f.startsWith('public/data/map-directory/')),
  'includeFiles should cover map-directory index/search when present'
);

let includeBytes = 0;
for (const rel of matched.filter(f => f.startsWith('data/') || f.startsWith('public/data/'))) {
  includeBytes += fs.statSync(path.join(root, rel)).size;
}
assert.ok(includeBytes < INCLUDE_DATASETS_SOFT_LIMIT_BYTES, `includeFiles datasets too large for Hobby function: ${includeBytes}`);

const projected = projectedFullCatalogBytes();
assert.ok(projected.functionDatasets <= INCLUDE_DATASETS_SOFT_LIMIT_BYTES, `projected full function datasets exceed soft limit: ${projected.functionDatasets}`);
assert.ok(projected.catalogCombined <= HOBBY_CATALOG_BUDGET_BYTES, `projected full catalog exceeds hobby budget: ${projected.catalogCombined}`);

for (const rel of [...bundled].filter(f => f.startsWith('data/'))) {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) continue;
  assert.ok(fs.statSync(abs).size <= MAX_FILE_BYTES, `traced data file exceeds shard cap: ${rel}`);
}

assert.equal(fs.existsSync(path.join(root, 'public/data/music-directory/shards')), false, 'music shards must stay out of public/');
assert.equal(fs.existsSync(path.join(root, 'public/data/product-directory/shards')), false, 'product shards must stay out of public/');
assert.ok(fs.existsSync(path.join(root, 'data/music-directory/shards')), 'music shards live under data/ for serverless search');
assert.ok(fs.existsSync(path.join(root, 'data/product-directory/shards')), 'product shards live under data/ for serverless search');

const musicHandler = (await import('../lib/api/music-directory.js')).default;
const productHandler = (await import('../lib/api/product-directory.js')).default;
function mockRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(k, v) { this.headers[k] = v; },
    end(s) { this.body = s; }
  };
}
{
  const res = mockRes();
  await musicHandler({ method: 'GET', url: '/api/music-directory?action=search&q=a' }, res);
  const body = JSON.parse(res.body);
  assert.equal(res.statusCode, 200);
  assert.ok(body.ok);
  assert.ok((body.results || []).length > 0, 'music search returns shard-backed hits for a short query');
}
{
  const res = mockRes();
  await productHandler({ method: 'GET', url: '/api/product-directory?action=search&q=a' }, res);
  const body = JSON.parse(res.body);
  assert.equal(res.statusCode, 200);
  assert.ok(body.ok);
  assert.ok((body.results || body.products || []).length > 0, 'product search returns shard/index hits');
}

console.log(`Vercel nft bundle ok: ${handlers.length} handlers, includeMatches=${matched.length}, datasets ${includeBytes}B include / ${dataBytes + publicDataBytes}B catalog (projected full ${projected.catalogCombined}B)`);
