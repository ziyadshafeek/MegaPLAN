// Build Kerala place shards + compact search stubs from an OSM extract (or fixture).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fetchWithRetries, preferIpv4 } from './http-retry.mjs';
import {
  BULK_DISTRICTS_PER_RUN,
  GEOFABRIK_SOUTHERN_ZONE,
  KERALA_BBOX,
  KERALA_DISTRICTS,
  MAX_DISTRICTS_PER_RUN,
  OSMIUM_TAG_FILTERS,
  OSM_EXTRACT_URLS,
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

export { OSM_EXTRACT_URLS, GEOFABRIK_SOUTHERN_ZONE };

function extractSourceLabel(url = GEOFABRIK_SOUTHERN_ZONE) {
  if (/openstreetmap\.fr/i.test(url)) return 'OpenStreetMap via download.openstreetmap.fr Kerala extract';
  if (/geofabrik/i.test(url)) return 'OpenStreetMap via Geofabrik southern-zone extract';
  return 'OpenStreetMap extract';
}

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

async function headEtag(url, fetchImpl, delay) {
  try {
    const head = await fetchWithRetries(
      url,
      { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(30000) },
      { fetchImpl, attempts: 2, backoffMs: [2000, 5000], delay, label: `OSM HEAD ${url}`, preferIpv4: false }
    );
    if (!head.ok) {
      await head.body?.cancel?.();
      return null;
    }
    return head.headers.get('etag');
  } catch {
    return null;
  }
}

async function downloadExtract(url, pbfPath, fetchImpl, delay, backoffMs = [2000, 5000, 15000, 30000]) {
  const response = await fetchWithRetries(
    url,
    { redirect: 'follow', signal: AbortSignal.timeout(600000) },
    { fetchImpl, attempts: 4, backoffMs, delay, label: `OSM GET ${url}`, preferIpv4: false }
  );
  if (!response.ok) {
    await response.body?.cancel?.();
    throw Error(`OSM extract download HTTP ${response.status} for ${url}`);
  }
  const etag = response.headers.get('etag');
  const tmp = `${pbfPath}.tmp`;
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 1_000_000) {
    throw Error(`OSM extract unexpectedly small (${buffer.length} bytes) from ${url}; refusing to continue`);
  }
  fs.writeFileSync(tmp, buffer);
  fs.renameSync(tmp, pbfPath);
  return { etag, bytes: buffer.length };
}

/**
 * Download a Kerala-covering OSM PBF with IPv4 preference, retries, and mirrors.
 * Primary: Geofabrik southern-zone. Fallback: OpenStreetMap.fr Kerala (same .osm.pbf).
 */
export async function ensureExtract({
  cacheDir,
  extractUrl = null,
  extractUrls = OSM_EXTRACT_URLS,
  fetchImpl = fetch,
  force = false,
  delay = null,
  backoffMs = [2000, 5000, 15000, 30000]
}) {
  preferIpv4();
  const sleepFn = delay || ((ms) => new Promise(r => setTimeout(r, ms)));
  fs.mkdirSync(cacheDir, { recursive: true });
  const pbfPath = path.join(cacheDir, 'southern-zone-latest.osm.pbf');
  const metaPath = path.join(cacheDir, 'extract-meta.json');
  const meta = readJson(metaPath, {});
  const urls = extractUrl ? [extractUrl] : [...extractUrls];

  if (!force && fs.existsSync(pbfPath) && meta.etag) {
    const checkUrls = meta.url && !urls.includes(meta.url) ? [meta.url, ...urls] : urls;
    for (const url of checkUrls) {
      const etag = await headEtag(url, fetchImpl, sleepFn);
      if (etag && etag === meta.etag) {
        return {
          pbfPath,
          etag,
          url: meta.url || url,
          downloaded: false,
          bytes: fs.statSync(pbfPath).size,
          source: extractSourceLabel(meta.url || url)
        };
      }
    }
  }

  const errors = [];
  for (const url of urls) {
    try {
      console.log(`OSM extract: trying ${url}`);
      const { etag, bytes } = await downloadExtract(url, pbfPath, fetchImpl, sleepFn, backoffMs);
      writeJson(metaPath, {
        etag,
        url,
        downloadedAt: new Date().toISOString(),
        bytes,
        source: extractSourceLabel(url)
      });
      return { pbfPath, etag, url, downloaded: true, bytes, source: extractSourceLabel(url) };
    } catch (error) {
      errors.push(`${url}: ${error.message || error}`);
      console.warn(`OSM extract failed for ${url}: ${error.message || error}`);
    }
  }
  throw Error(`All OSM extract sources failed:\n${errors.join('\n')}`);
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
      source: meta.source || extractSourceLabel(meta.extractUrl),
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
    source: `${extractSourceLabel(extract?.url)} (ODbL)`,
    attribution: '© OpenStreetMap contributors',
    extractUrl: extract?.url || GEOFABRIK_SOUTHERN_ZONE,
    extractEtag: extract?.etag || progress.extractEtag || null,
    coverage: {
      kind: completed >= KERALA_DISTRICTS.length ? 'kerala-complete' : 'kerala-in-progress',
      districtsCompleted: completed,
      districtsTotal: KERALA_DISTRICTS.length,
      distinctPlaces: totalPlaces,
      strategy: 'osm-pbf-district-shards',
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
  let extractMeta = { url: progress.extractUrl || GEOFABRIK_SOUTHERN_ZONE, etag: progress.extractEtag };
  if (!featuresFile) {
    const extract = await ensureExtract({ cacheDir, fetchImpl, force: forceExtract || mode === 'refresh' });
    extractMeta = { url: extract.url, etag: extract.etag, source: extract.source };
    progress.extractEtag = extract.etag;
    progress.extractUrl = extract.url;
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
      extractEtag: extractMeta.etag,
      extractUrl: extractMeta.url,
      source: extractMeta.source || extractSourceLabel(extractMeta.url)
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
