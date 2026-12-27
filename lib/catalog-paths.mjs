/**
 * Resolve harvested catalog roots. Prefer public/data (single live copy for CDN + FS)
 * and fall back to data/ for legacy cells / slim indexes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.join(here, '..');

export function catalogCandidates(name, root = REPO_ROOT) {
  return [
    path.join(root, 'public', 'data', name),
    path.join(root, 'data', name)
  ];
}

/** First existing directory for a catalog, preferring public/. */
export function resolveCatalogDir(name, root = REPO_ROOT) {
  for (const dir of catalogCandidates(name, root)) {
    if (fs.existsSync(dir)) return dir;
  }
  return catalogCandidates(name, root)[0];
}

/** Prefer directory that has index.json; public first. */
export function resolveCatalogDirWithIndex(name, root = REPO_ROOT) {
  for (const dir of catalogCandidates(name, root)) {
    if (fs.existsSync(path.join(dir, 'index.json'))) return dir;
  }
  return resolveCatalogDir(name, root);
}

export function readJsonSafe(file, fallback = null) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function readCatalogIndex(name, root = REPO_ROOT) {
  for (const dir of catalogCandidates(name, root)) {
    const idx = readJsonSafe(path.join(dir, 'index.json'));
    if (idx) return { dir, index: idx };
  }
  return { dir: resolveCatalogDir(name, root), index: null };
}
