// Build Kerala place shards + compact search stubs from a Geofabrik extract (or fixture).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  BULK_DISTRICTS_PER_RUN,
  GEOFABRIK_SOUTHERN_ZONE,
  KERALA_BBOX,
  KERALA_DISTRICTS,
  MAX_DISTRICTS_PER_RUN,
  OSMIUM_TAG_FILTERS,
  assignDistrict,
  compactPlace,
  coveragePlanDocument,
  defaultProgress,
  readJson,
  searchTokens,
  shardPlaces,
  writeCompactJson,
  writeJson
} from './kerala-coverage.mjs';

function run(cmd, args, opts = {}) {
  const result = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...opts });
  if (result.status !== 0) {
    throw Error(`${cmd} ${args.join(' ')} failed: ${(result.stderr || result.stdout || '').slice(0, 500)}`);
  }
  return result;
}

export function parseGeoJSONSeq(text) {
  const features = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\u001e/, '').trim();
    if (!line) continue;
    features.push(JSON.parse(line));
  }
  return features;
}

export function placesFromFeatures(features, now = new Date().toISOString()) {
  const byDistrict = new Map(KERALA_DISTRICTS.map(d => [d.slug, new Map()]));
  let accepted = 0;
  let skipped = 0;
  for (const feature of features) {
    const place = compactPlace(feature, now);
    if (!place) {
      skipped++;
      continue;
    }
    const district = assignDistrict(place.lat, place.lng);
    if (!district) {
      skipped++;
      continue;
    }
    const bucket = byDistrict.get(district.slug);
    const wasNew = !bucket.has(place.id);
    bucket.set(place.id, place);
    if (wasNew) accepted++;
  }
  return { byDistrict, accepted, skipped };
}

export async function ensureExtract({
  cacheDir,
  extractUrl = GEOFABRIK_SOUTHERN_ZONE,
  fetchImpl = fetch,
  force = false
}) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const pbfPath = path.join(cacheDir, 'southern-zone-latest.osm.pbf');
  const metaPath = path.join(cacheDir, 'extract-meta.json');
  const meta = readJson(metaPath, {});
  if (!force && fs.existsSync(pbfPath) && meta.etag) {
    const head = await fetchImpl(extractUrl, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(30000) });
    const etag = head.headers.get('etag');
    if (head.ok && etag && etag === meta.etag) {
      return { pbfPath, etag, downloaded: false, bytes: fs.statSync(pbfPath).size };
    }
  }
  const response = await fetchImpl(extractUrl, { redirect: 'follow', signal: AbortSignal.timeout(600000) });
  if (!response.ok) throw Error(`Geofabrik download HTTP ${response.status}`);
  const etag = response.headers.get('etag');
  const tmp = `${pbfPath}.tmp`;
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 1_000_000) throw Error('Geofabrik extract unexpectedly small; refusing to continue');
  fs.writeFileSync(tmp, buffer);
  fs.renameSync(tmp, pbfPath);
  writeJson(metaPath, { etag, url: extractUrl, downloadedAt: new Date().toISOString(), bytes: buffer.length });
  return { pbfPath, etag, downloaded: true, bytes: buffer.length };
}

export function buildKeralaPlacesGeoJSONL(pbfPath, workDir, { osmium = 'osmium' } = {}) {
  fs.mkdirSync(workDir, { recursive: true });
  const keralaPbf = path.join(workDir, 'kerala.osm.pbf');
  const placesPbf = path.join(workDir, 'kerala-places.osm.pbf');
  const geojsonl = path.join(workDir, 'kerala-places.geojsonl');
  const { lngMin, latMin, lngMax, latMax } = KERALA_BBOX;
  run(osmium, ['extract', '-b', `${lngMin},${latMin},${lngMax},${latMax}`, '-o', keralaPbf, '--overwrite', pbfPath]);
  run(osmium, ['tags-filter', '-o', placesPbf, '--overwrite', keralaPbf, ...OSMIUM_TAG_FILTERS]);
  run(osmium, ['export', '-f', 'geojsonseq', '-o', geojsonl, '--overwrite', placesPbf]);
  return geojsonl;
}

export function loadPlacesFromGeoJSONL(file) {
  return placesFromFeatures(parseGeoJSONSeq(fs.readFileSync(file, 'utf8')));
}

/** Single live copy under public/data (CDN + serverless includeFiles for search). */
function districtDir(root, slug) {
  return path.join(root, 'public', 'data', 'map-directory', 'districts', slug);
}

export function writeDistrictSearchIndex(root, slug, places, shardFiles) {
  const stubs = places.map((p, i) => ({
    id: p.id,
    n: p.name,
    ml: p.nameMl || undefined,
    k: p.kind,
    t: p.type,
    la: p.lat,
    lo: p.lng,
    s: Math.floor(i / 3000),
    tok: searchTokens(p)
  }));
  const byKind = {};
  for (const p of places) byKind[p.kind] = (byKind[p.kind] || 0) + 1;
  const payload = {
    district: slug,
    count: places.length,
    shards: shardFiles,
    kinds: byKind,
    items: stubs,
    license: 'ODbL-1.0',
    attribution: '© OpenStreetMap contributors'
  };
  // One copy: public/data (served statically and included in the function bundle for search).
  const pubDir = path.join(root, 'public', 'data', 'map-directory', 'search');
  fs.mkdirSync(pubDir, { recursive: true });
  const written = writeCompactJson(path.join(pubDir, `${slug}.json`), payload);
  // Remove legacy dual-copy under data/ if present so catalogs stay within budget.
  const legacy = path.join(root, 'data', 'map-directory', 'search', `${slug}.json`);
  if (fs.existsSync(legacy)) fs.rmSync(legacy, { force: true });
  return written.file;
}

export function writeDistrictShards(root, slug, placeMap, meta = {}) {
  const places = [...placeMap.values()].sort((a, b) => a.id.localeCompare(b.id));
  const dir = districtDir(root, slug);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const shards = shardPlaces(places);
  const files = [];
  shards.forEach((chunk, i) => {
    const name = `part-${String(i).padStart(3, '0')}.json`;
    writeCompactJson(path.join(dir, name), {
      district: slug,
      source: 'OpenStreetMap via Geofabrik southern-zone',
      license: 'ODbL-1.0',
      attribution: '© OpenStreetMap contributors',
      count: chunk.length,
      places: chunk,
      ...meta
    });
    files.push(name);
  });
  // Drop legacy data/districts mirror (prefer one copy under public/).
  const legacyDir = path.join(root, 'data', 'map-directory', 'districts', slug);
  if (fs.existsSync(legacyDir)) fs.rmSync(legacyDir, { recursive: true, force: true });
  writeDistrictSearchIndex(root, slug, places, files);
  return { count: places.length, shards: files };
}

export function updateMapIndex(root, { districtsMeta, progress, extract }) {
  const indexPath = path.join(root, 'data', 'map-directory', 'index.json');
  const index = readJson(indexPath, {});
  const totalPlaces = Object.values(districtsMeta).reduce((sum, d) => sum + (d.places || 0), 0);
  const completed = (progress.completedDistricts || []).length;
  const updated = {
    ...index,
    version: Math.max(4, Number(index.version) || 0),
    scope: 'Kerala, India',
    source: 'OpenStreetMap via Geofabrik southern-zone extract (ODbL)',
    attribution: '© OpenStreetMap contributors',
    extractUrl: extract?.url || GEOFABRIK_SOUTHERN_ZONE,
    extractEtag: extract?.etag || progress.extractEtag || null,
    coverage: {
      kind: completed >= KERALA_DISTRICTS.length ? 'kerala-complete' : 'kerala-in-progress',
      districtsCompleted: completed,
      districtsTotal: KERALA_DISTRICTS.length,
      distinctPlaces: totalPlaces,
      strategy: 'geofabrik-district-shards',
      targetDays: 1,
      includesUnnamedPois: true
    },
    districts: districtsMeta,
    search: Object.fromEntries(Object.entries(districtsMeta).map(([slug, meta]) => [slug, `search/${slug}.json`])),
    totalPlaces,
    lastScannedAt: new Date().toISOString(),
    complete: completed >= KERALA_DISTRICTS.length
  };
  writeJson(indexPath, updated);
  writeJson(path.join(root, 'public', 'data', 'map-directory', 'index.json'), updated);
  return updated;
}

export function nextDistricts(progress, limit = MAX_DISTRICTS_PER_RUN) {
  const completed = new Set(progress.completedDistricts || []);
  const ordered = [...KERALA_DISTRICTS].sort((a, b) => a.priority - b.priority || a.slug.localeCompare(b.slug));
  return ordered.filter(d => !completed.has(d.slug)).slice(0, limit);
}

export async function collectKeralaDistricts({
  root,
  cacheDir,
  workDir,
  geojsonlPath = null,
  districtsPerRun = MAX_DISTRICTS_PER_RUN,
  mode = 'incremental',
  fetchImpl = fetch,
  osmium = 'osmium',
  forceExtract = false,
  now = () => new Date().toISOString()
}) {
  const progressPath = path.join(root, 'data', 'map-directory', 'progress.json');
  const planPath = path.join(root, 'data', 'map-directory', 'coverage-plan.json');
  writeJson(planPath, coveragePlanDocument(now()));
  writeJson(path.join(root, 'public', 'data', 'map-directory', 'coverage-plan.json'), coveragePlanDocument(now()));

  let progress = { ...defaultProgress(), ...readJson(progressPath, {}) };
  if (!progress.startedAt) progress.startedAt = now();
  progress.mode = mode;

  const limit = mode === 'bulk' ? Math.max(districtsPerRun, BULK_DISTRICTS_PER_RUN) : districtsPerRun;

  // Refresh mode rewrites every district from the latest extract.
  if (mode === 'refresh' || mode === 'bulk') {
    progress.completedDistricts = [];
    progress.nextDistrictIndex = 0;
  }

  let featuresFile = geojsonlPath;
  let extractMeta = { url: GEOFABRIK_SOUTHERN_ZONE, etag: progress.extractEtag };
  if (!featuresFile) {
    const extract = await ensureExtract({ cacheDir, fetchImpl, force: forceExtract || mode === 'refresh' });
    extractMeta = { url: GEOFABRIK_SOUTHERN_ZONE, etag: extract.etag };
    progress.extractEtag = extract.etag;
    progress.extractDownloadedAt = now();
    featuresFile = buildKeralaPlacesGeoJSONL(extract.pbfPath, workDir, { osmium });
  }

  const { byDistrict, accepted, skipped } = loadPlacesFromGeoJSONL(featuresFile);
  const todo = nextDistricts(progress, limit);
  if (!todo.length) {
    writeJson(progressPath, { ...progress, lastSuccessAt: now(), note: 'All Kerala districts already published; waiting for extract refresh.' });
    return { published: [], accepted, skipped, complete: true, progress };
  }

  const districtsMeta = mode === 'bulk' || mode === 'refresh'
    ? {}
    : { ...(readJson(path.join(root, 'data', 'map-directory', 'index.json'), {}).districts || {}) };
  const published = [];
  for (const district of todo) {
    const placeMap = byDistrict.get(district.slug) || new Map();
    if (!placeMap.size) throw Error(`District ${district.slug} produced zero verified places; refusing empty publication`);
    const written = writeDistrictShards(root, district.slug, placeMap, {
      districtName: district.name,
      scannedAt: now(),
      extractEtag: extractMeta.etag
    });
    districtsMeta[district.slug] = {
      name: district.name,
      places: written.count,
      shards: written.shards,
      search: `search/${district.slug}.json`,
      complete: true,
      lastScannedAt: now()
    };
    if (!progress.completedDistricts.includes(district.slug)) progress.completedDistricts.push(district.slug);
    progress.failedDistricts = (progress.failedDistricts || []).filter(x => x !== district.slug);
    published.push({ slug: district.slug, places: written.count, shards: written.shards.length });
  }

  progress.nextDistrictIndex = Math.min(KERALA_DISTRICTS.length, progress.completedDistricts.length);
  progress.lastSuccessAt = now();
  writeJson(progressPath, progress);
  writeJson(path.join(root, 'public', 'data', 'map-directory', 'progress.json'), progress);
  const index = updateMapIndex(root, { districtsMeta, progress, extract: extractMeta });
  return {
    published,
    accepted,
    skipped,
    complete: progress.completedDistricts.length >= KERALA_DISTRICTS.length,
    progress,
    index,
    extract: extractMeta
  };
}
