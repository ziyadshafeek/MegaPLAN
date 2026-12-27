#!/usr/bin/env node
// Bulk Malayalam/Indian music metadata import.
// Default: public MusicBrainz JSON dumps (data.metabrainz.org) + Wikidata SPARQL.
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
const flag = name => args.includes(name);

const mode = value('--mode', 'bulk');
const dumpPath = value('--dump', '');
const dumpTarPath = value('--dump-tar', '');
const fixturePath = value('--fixture', '');
const maxRecords = value('--max-records', '');
const workRoot = value('--root', root);
const entities = value('--entities', '');

if (!['bulk', 'refresh'].includes(mode)) {
  console.error('Usage: node scripts/music-bulk-import.mjs --mode bulk|refresh [--dump-tar path] [--dump path] [--max-records N] [--fixture path] [--entities recording,work,artist,release-group] [--skip-public-dump]');
  process.exit(1);
}

try {
  const result = await runBulkImport({
    mode,
    root: workRoot,
    dumpPath: dumpPath || undefined,
    dumpTarPath: dumpTarPath || undefined,
    fixturePath: fixturePath || undefined,
    maxRecords: maxRecords ? Number(maxRecords) : undefined,
    dumpEntities: entities ? entities.split(',').map(s => s.trim()).filter(Boolean) : undefined,
    skipPublicDump: flag('--skip-public-dump'),
    delay: fixturePath ? async () => {} : undefined
  });
  const langs = Object.entries(result.languages || {}).map(([k, v]) => `${k}=${v}`).join(', ') || 'none';
  console.log(`Music bulk import (${result.mode}): ${result.distinct} distinct records, ${result.shards} shards, ${result.bytes} bytes. Languages: ${langs}. Sources ok: ${result.successes}. Audio files: 0.`);
} catch (e) {
  console.error(e.message || e);
  process.exit(1);
}
