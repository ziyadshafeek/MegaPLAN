// Free-tier size budget for Vercel Hobby + GitHub.
// Hobby static upload limit: 100 MB. We keep committed catalog data well under that.
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';

/**
 * Soft ceiling for all catalog trees under public/data + data.
 * Full bulk: music ≤15MB (data only) + products ≤18MB (data only) + Kerala places
 * mirrored (~12MB×2) + search (~5MB×2) + encyclopedia (~1.5MB×2) + trains (~0.7MB×2)
 * sits near ~70MB; keep headroom under Hobby's 100MB static upload.
 */
export const HOBBY_CATALOG_BUDGET_BYTES = 85 * 1024 * 1024;
/** Prefer staying under this for public/data alone (browser static assets). */
export const PUBLIC_DATA_BUDGET_BYTES = 40 * 1024 * 1024;
/** Serverless includeFiles datasets soft cap (music+product+trains) with node_modules margin. */
export const INCLUDE_DATASETS_SOFT_LIMIT_BYTES = 45 * 1024 * 1024;
/** Max uncompressed JSON before we require gzip on disk. */
export const GZIP_THRESHOLD_BYTES = 120_000;
/** Max single shard (compressed or not) — stay under GitHub 50MB soft limit with margin. */
export const MAX_FILE_BYTES = 8 * 1024 * 1024;

/** Byte caps used by bulk importers (authoritative for free-tier planning). */
export const MUSIC_SHARD_BUDGET_BYTES = 15 * 1024 * 1024;
export const PRODUCT_SHARD_BUDGET_BYTES = 18 * 1024 * 1024;

export const FREE_TIER_CAPS = {
  musicRecords: 50000,
  productRecords: 70000,
  encyclopediaSummaries: 60,
  encyclopediaEntitiesPerKind: 400,
  placesPerShard: 3000,
  searchTokensPerItem: 4,
  restaurantRecords: 8000
};

/** Worst-case committed catalog + function dataset sizes after full bulk imports. */
export function projectedFullCatalogBytes() {
  const placesData = 12 * 1024 * 1024;
  const placesPublic = 12 * 1024 * 1024;
  const searchData = 5 * 1024 * 1024;
  const searchPublic = 5 * 1024 * 1024;
  const encyclopediaData = 1.5 * 1024 * 1024;
  const encyclopediaPublic = 1.5 * 1024 * 1024;
  const trainsData = 0.7 * 1024 * 1024;
  const trainsPublic = 0.7 * 1024 * 1024;
  const musicData = MUSIC_SHARD_BUDGET_BYTES;
  const productData = PRODUCT_SHARD_BUDGET_BYTES;
  const slimPublicIndexes = 0.2 * 1024 * 1024;
  return {
    functionDatasets: musicData + productData + trainsData,
    catalogCombined:
      placesData + placesPublic + searchData + searchPublic +
      encyclopediaData + encyclopediaPublic +
      trainsData + trainsPublic +
      musicData + productData + slimPublicIndexes,
    musicData,
    productData,
    notes: 'Music/product shards are data/-only; places+encyclopedia still mirror to public/ for static fallback.'
  };
}

export function dirBytes(root) {
  if (!fs.existsSync(root)) return 0;
  let total = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const st = fs.statSync(full);
      if (st.isDirectory()) stack.push(full);
      else total += st.size;
    }
  }
  return total;
}

export function writeJsonGz(file, object, { pretty = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = pretty ? JSON.stringify(object, null, 2) + '\n' : JSON.stringify(object) + '\n';
  const raw = Buffer.from(text);
  if (raw.length >= GZIP_THRESHOLD_BYTES || file.endsWith('.gz')) {
    const out = file.endsWith('.gz') ? file : `${file}.gz`;
    const gz = gzipSync(raw, { level: 9 });
    if (gz.length > MAX_FILE_BYTES) throw Error(`Gzipped shard exceeds ${MAX_FILE_BYTES} bytes: ${out}`);
    fs.writeFileSync(out, gz);
    if (!file.endsWith('.gz') && fs.existsSync(file)) fs.unlinkSync(file);
    return { file: out, bytes: gz.length, gzip: true, rawBytes: raw.length };
  }
  if (raw.length > MAX_FILE_BYTES) throw Error(`Shard exceeds ${MAX_FILE_BYTES} bytes: ${file}`);
  fs.writeFileSync(file, raw);
  return { file, bytes: raw.length, gzip: false, rawBytes: raw.length };
}

export function readJsonFlexible(file) {
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const gz = file.endsWith('.gz') ? file : `${file}.gz`;
  if (fs.existsSync(gz)) return JSON.parse(gunzipSync(fs.readFileSync(gz)).toString('utf8'));
  throw Error(`Missing ${file}`);
}

export function assertCatalogBudget(repoRoot, { fail = true } = {}) {
  const publicData = dirBytes(path.join(repoRoot, 'public', 'data'));
  const data = dirBytes(path.join(repoRoot, 'data'));
  const report = {
    publicDataBytes: publicData,
    dataBytes: data,
    combinedBytes: publicData + data,
    publicBudgetBytes: PUBLIC_DATA_BUDGET_BYTES,
    combinedBudgetBytes: HOBBY_CATALOG_BUDGET_BYTES,
    vercelHobbyStaticUploadMB: 100,
    okPublic: publicData <= PUBLIC_DATA_BUDGET_BYTES,
    okCombined: publicData + data <= HOBBY_CATALOG_BUDGET_BYTES
  };
  if (fail && (!report.okPublic || !report.okCombined)) {
    throw Error(`Catalog exceeds free-tier budget: public=${publicData} combined=${publicData + data}`);
  }
  return report;
}

export function expectedSizeReport() {
  const projected = projectedFullCatalogBytes();
  return {
    vercelHobbyStaticUploadLimitMB: 100,
    githubSoftFileLimitMB: 50,
    targetPublicDataMB: PUBLIC_DATA_BUDGET_BYTES / (1024 * 1024),
    targetCombinedCatalogMB: HOBBY_CATALOG_BUDGET_BYTES / (1024 * 1024),
    functionIncludeSoftLimitMB: INCLUDE_DATASETS_SOFT_LIMIT_BYTES / (1024 * 1024),
    projectedFullCatalogMB: +(projected.catalogCombined / (1024 * 1024)).toFixed(1),
    projectedFunctionDatasetsMB: +(projected.functionDatasets / (1024 * 1024)).toFixed(1),
    estimates: {
      keralaPlacesGzippedMB: '8–12 (all mapped POIs, compact+gzip; mirrored data+public)',
      placeSearchGzippedMB: '3–5',
      encyclopediaMB: '≤1.5',
      musicShardsMB: '≤15 (data/ only; slim public index)',
      productShardsMB: '≤18 (data/ only; slim public index)',
      trainsMB: '≤1',
      headroomForSiteCodeMB: '≥20 under Hobby 100MB upload after full bulk'
    }
  };
}
