import assert from 'node:assert/strict';
import fs from 'node:fs';
import { nodeFileTrace } from '@vercel/nft';

// Exercise the same Node file tracer Vercel uses instead of merely importing
// handlers locally (a variable import succeeds locally but disappears in /var/task).
const { fileList, warnings } = await nodeFileTrace(['api/index.js'], { base: new URL('..', import.meta.url).pathname });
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
console.log(`Vercel nft bundle ok: ${handlers.length} handlers, pptxgenjs, and shared dependencies traced (${bundled.size} files)`);
