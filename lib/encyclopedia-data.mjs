/**
 * Kerala encyclopedia loaders (Wikidata + Wikipedia extracts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, catalogCandidates, readJsonSafe, readCatalogIndex } from './catalog-paths.mjs';

export function readEncyclopediaIndex(root = REPO_ROOT) {
  return readCatalogIndex('kerala-encyclopedia', root);
}

function kindDirs(root, kind) {
  const dirs = [];
  for (const base of catalogCandidates('kerala-encyclopedia', root)) {
    const dir = path.join(base, kind);
    if (fs.existsSync(dir)) dirs.push(dir);
  }
  return dirs;
}

export function loadKindEntities(root, kind, { limit = 500 } = {}) {
  const byId = new Map();
  for (const dir of kindDirs(root, kind)) {
    for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
      const doc = readJsonSafe(path.join(dir, name));
      for (const e of doc?.entities || []) {
        if (!e?.id) continue;
        const prev = byId.get(e.id) || {};
        // Prefer entity that already has a summary when merging preserve refreshes
        byId.set(e.id, e.summary ? { ...prev, ...e } : { ...e, ...prev, ...e });
      }
      if (byId.size >= limit) break;
    }
    if (byId.size) break; // prefer first catalog root (public)
  }
  return [...byId.values()].slice(0, limit);
}

export function loadAllEntities(root = REPO_ROOT, { limit = 2000 } = {}) {
  const { index } = readEncyclopediaIndex(root);
  const kinds = Object.keys(index?.kinds || {});
  const out = [];
  for (const kind of kinds) {
    out.push(...loadKindEntities(root, kind, { limit: Math.max(100, Math.floor(limit / Math.max(1, kinds.length))) }));
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

export function searchEncyclopedia(root, q, { kind = null, limit = 50 } = {}) {
  const needle = String(q || '').trim().toLowerCase();
  const { index } = readEncyclopediaIndex(root);
  const kinds = kind ? [kind] : Object.keys(index?.kinds || {});
  const results = [];
  for (const k of kinds) {
    for (const e of loadKindEntities(root, k, { limit: 800 })) {
      if (needle) {
        const blob = `${e.name || ''} ${e.summary || ''} ${e.kind || ''}`.toLowerCase();
        if (!blob.includes(needle)) continue;
      }
      results.push(e);
      if (results.length >= limit) return results;
    }
  }
  return results;
}

export function getEntity(root, id) {
  if (!id) return null;
  for (const e of loadAllEntities(root, { limit: 5000 })) {
    if (e.id === id || e.name === id) return e;
  }
  return null;
}
