import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { looksSecretPath, ALLOWED } from '../scripts/publish-collection.mjs';
import { expandBraceGlob, listIncludeMatches } from '../lib/vercel-include-glob.mjs';
import { projectedFullCatalogBytes, HOBBY_CATALOG_BUDGET_BYTES, INCLUDE_DATASETS_SOFT_LIMIT_BYTES } from '../lib/data-budget.mjs';

assert.ok(ALLOWED.map.includes('data/restaurant-directory/'));
assert.ok(ALLOWED.map.includes('public/data/restaurant-directory/'));
const publishSrc = fs.readFileSync(new URL('../scripts/publish-collection.mjs', import.meta.url), 'utf8');
assert.match(publishSrc, /rebase', '--autostash'/);

assert.equal(looksSecretPath('data/product-directory/shards/seed.json'), false);
assert.equal(looksSecretPath('data/music-directory/shards/bulk-ml-000.json'), false);
assert.equal(looksSecretPath('public/data/map-directory/search/kollam.json'), false);
assert.equal(looksSecretPath('data/image-links/candidates.json'), false);
assert.equal(looksSecretPath('.cache/osm/file.pbf'), true);
assert.equal(looksSecretPath('secrets/api.txt'), true);
assert.equal(looksSecretPath('lib/.env'), true);
assert.equal(looksSecretPath('config/token.json'), true);
assert.equal(looksSecretPath('docs/tokenizer-notes.md'), false);

const projected = projectedFullCatalogBytes();
assert.ok(projected.functionDatasets <= INCLUDE_DATASETS_SOFT_LIMIT_BYTES);
assert.ok(projected.catalogCombined <= HOBBY_CATALOG_BUDGET_BYTES);

const patterns = expandBraceGlob('{node_modules/{pptxgenjs,jszip}/**,data/{product-directory,trains}/**}');
assert.deepEqual(patterns, [
  'data/product-directory/**',
  'data/trains/**',
  'node_modules/jszip/**',
  'node_modules/pptxgenjs/**'
].sort());

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const matched = listIncludeMatches(root, '{data/{product-directory,music-directory}/**}');
assert.ok(matched.some(f => f.includes('/shards/')));

// Missing allowed directory must not crash publish (restaurants may be absent).
const script = path.join(root, 'scripts/publish-collection.mjs');
const r = spawnSync(process.execPath, [script, 'restaurants'], { cwd: root, encoding: 'utf8' });
assert.equal(r.status, 0, r.stderr || r.stdout);
assert.match(r.stdout + r.stderr, /No allowed paths exist yet|nothing to publish/i);

console.log('publish-collection: secret filter, brace globs, missing-path skip, budget projection OK');
