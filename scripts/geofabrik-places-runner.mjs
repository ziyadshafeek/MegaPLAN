#!/usr/bin/env node
// Kerala OSM places: bulk first-run or light incremental/refresh.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectKeralaDistricts } from '../lib/geofabrik-places.mjs';
import { BULK_DISTRICTS_PER_RUN, MAX_DISTRICTS_PER_RUN } from '../lib/kerala-coverage.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cacheDir = process.env.OSM_CACHE_DIR || path.join(root, '.cache', 'osm');
const workDir = process.env.OSM_WORK_DIR || path.join(cacheDir, 'work');
const geojsonlPath = process.env.KERALA_PLACES_GEOJSONL || null;
const mode = process.env.KERALA_COLLECT_MODE || 'incremental';
const requested = Number(process.env.DISTRICTS_PER_RUN || (mode === 'bulk' || mode === 'refresh' ? BULK_DISTRICTS_PER_RUN : MAX_DISTRICTS_PER_RUN));

if (!geojsonlPath) {
  const osmium = spawnSync('osmium', ['--version'], { encoding: 'utf8' });
  if (osmium.status !== 0) {
    console.error('osmium-tool is required for Geofabrik imports (apt install osmium-tool).');
    process.exit(1);
  }
}

const result = await collectKeralaDistricts({
  root,
  cacheDir,
  workDir,
  geojsonlPath,
  mode,
  districtsPerRun: Number.isInteger(requested) && requested > 0 ? Math.min(requested, 14) : MAX_DISTRICTS_PER_RUN,
  forceExtract: process.env.FORCE_EXTRACT === '1' || mode === 'refresh'
});

console.log(JSON.stringify({
  scope: 'Kerala, India',
  mode,
  published: result.published,
  acceptedPlaces: result.accepted,
  skippedFeatures: result.skipped,
  complete: result.complete,
  districtsCompleted: result.progress.completedDistricts.length,
  districtsTotal: 14,
  extractEtag: result.extract?.etag || result.progress.extractEtag || null
}, null, 2));

if (!result.published.length && !result.complete) {
  throw Error('No districts published and coverage incomplete');
}

const restaurants = spawnSync(process.execPath, ['scripts/extract-restaurants-from-places.mjs'], { cwd: root, encoding: 'utf8' });
if (restaurants.status === 0) console.log(restaurants.stdout.trim());
else console.warn('Restaurant extract deferred:', restaurants.stderr || restaurants.stdout);
