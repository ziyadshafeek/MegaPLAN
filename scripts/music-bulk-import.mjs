#!/usr/bin/env node
// Bulk Malayalam/Indian music metadata import. SPARQL + optional dump JSONL.
// Metadata only. Never invents rows. Offline: --fixture path.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBulkImport } from '../lib/music-bulk-import.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const value = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};

const mode = value('--mode', 'bulk');
const dumpPath = value('--dump', '');
const fixturePath = value('--fixture', '');
const maxRecords = value('--max-records', '');
const workRoot = value('--root', root);

if (!['bulk', 'refresh'].includes(mode)) {
  console.error('Usage: node scripts/music-bulk-import.mjs --mode bulk|refresh [--dump path] [--max-records N] [--fixture path]');
  process.exit(1);
}

try {
  const result = await runBulkImport({
    mode,
    root: workRoot,
    dumpPath: dumpPath || undefined,
    fixturePath: fixturePath || undefined,
    maxRecords: maxRecords ? Number(maxRecords) : undefined,
    delay: fixturePath ? async () => {} : undefined
  });
  const langs = Object.entries(result.languages || {}).map(([k, v]) => `${k}=${v}`).join(', ') || 'none';
  console.log(`Music bulk import (${result.mode}): ${result.distinct} distinct records, ${result.shards} shards, ${result.bytes} bytes. Languages: ${langs}. Queries ok: ${result.successes}. Audio files: 0.`);
} catch (e) {
  console.error(e.message || e);
  process.exit(1);
}
