import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { nodeFileTrace } from '@vercel/nft';
import {
  dirBytes,
  HOBBY_CATALOG_BUDGET_BYTES,
  PUBLIC_DATA_BUDGET_BYTES,
  MAX_FILE_BYTES
} from '../lib/data-budget.mjs';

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
  [...bundled].some(path => path.includes('node_modules/pptxgenjs/dist/')),
  'Vercel bundle must include pptxgenjs dist files'
);

assert.equal(warnings.size, 0, [...warnings].map(String).join('\n'));

// Catalog trees + explicitly included serverless datasets must stay on free-tier budgets.
const dataBytes = dirBytes(path.join(root, 'data'));
const publicDataBytes = dirBytes(path.join(root, 'public/data'));
assert.ok(dataBytes + publicDataBytes < HOBBY_CATALOG_BUDGET_BYTES, `catalog trees exceed hobby budget: ${dataBytes + publicDataBytes}`);
assert.ok(publicDataBytes < PUBLIC_DATA_BUDGET_BYTES, `public/data exceeds budget: ${publicDataBytes}`);

const includeDirs = [
  'data/product-directory',
  'data/trains',
  'data/music-directory'
];
let includeBytes = 0;
for (const rel of includeDirs) {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs)) continue;
  includeBytes += dirBytes(abs);
}
// AWS/Vercel serverless unzipped limit is 250MB; keep included datasets well under 45MB with margin for node_modules.
const INCLUDE_SOFT_LIMIT = 45 * 1024 * 1024;
assert.ok(includeBytes < INCLUDE_SOFT_LIMIT, `includeFiles datasets too large for Hobby function: ${includeBytes}`);

for (const rel of [...bundled].filter(f => f.startsWith('data/'))) {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) continue;
  assert.ok(fs.statSync(abs).size <= MAX_FILE_BYTES, `traced data file exceeds shard cap: ${rel}`);
}

const vercel = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
const includeFiles = String(vercel.functions?.['api/index.js']?.includeFiles || '');
assert.match(includeFiles, /data\/product-directory/);
assert.match(includeFiles, /data\/trains/);
assert.match(includeFiles, /data\/music-directory/);

// Slim public indexes: shards must not be mirrored under public/ (search goes through /api + data/).
assert.equal(fs.existsSync(path.join(root, 'public/data/music-directory/shards')), false, 'music shards must stay out of public/');
assert.equal(fs.existsSync(path.join(root, 'public/data/product-directory/shards')), false, 'product shards must stay out of public/');
assert.ok(fs.existsSync(path.join(root, 'data/music-directory/shards')), 'music shards live under data/ for serverless search');
assert.ok(fs.existsSync(path.join(root, 'data/product-directory/shards')), 'product shards live under data/ for serverless search');

// Live handlers can resolve shard-backed search without loading public mirrors.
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
  assert.ok((body.count || 0) > 0 || (body.results || []).length >= 0, 'music search responds from data/shards');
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

console.log(`Vercel nft bundle ok: ${handlers.length} handlers, pptxgenjs, datasets ${includeBytes}B include / ${dataBytes + publicDataBytes}B catalog (${bundled.size} files)`);
