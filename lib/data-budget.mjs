// Free-tier size budget for Vercel Hobby + GitHub.
// Hobby static upload limit: 100 MB. We keep committed catalog data well under that.
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';

/** Soft ceiling for all catalog trees under public/data + data (duplicated mirrors). */
export const HOBBY_CATALOG_BUDGET_BYTES = 55 * 1024 * 1024;
/** Prefer staying under this for public/data alone (browser static assets). */
export const PUBLIC_DATA_BUDGET_BYTES = 35 * 1024 * 1024;
/** Max uncompressed JSON before we require gzip on disk. */
export const GZIP_THRESHOLD_BYTES = 120_000;
/** Max single shard (compressed or not) — stay under GitHub 50MB soft limit with margin. */
export const MAX_FILE_BYTES = 8 * 1024 * 1024;

export const FREE_TIER_CAPS = {
  musicRecords: 6000,
  productRecords: 2500,
  encyclopediaSummaries: 24,
  encyclopediaEntitiesPerKind: 400,
  placesPerShard: 3000,
  searchTokensPerItem: 4,
  restaurantRecords: 8000
};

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
  return {
    vercelHobbyStaticUploadLimitMB: 100,
    githubSoftFileLimitMB: 50,
    targetPublicDataMB: 35,
    targetCombinedCatalogMB: 55,
    estimates: {
      keralaPlacesGzippedMB: '8–12 (all mapped POIs, compact+gzip)',
      placeSearchGzippedMB: '3–5',
      encyclopediaMB: '≤1.5',
      restaurantsMB: '≤1.0',
      expectedPlacesPlusEncyclopediaMB: '10–15 public/data places+search+encyclopedia',
      headroomForSiteCodeMB: '≥45 under Hobby 100MB upload'
    }
  };
}
