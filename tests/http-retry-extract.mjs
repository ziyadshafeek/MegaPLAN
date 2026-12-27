import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_BACKOFF_MS,
  fetchWithRetries,
  isTransientNetworkError,
  withRetries
} from '../lib/http-retry.mjs';
import { ensureExtract, OSM_EXTRACT_URLS } from '../lib/geofabrik-places.mjs';
import { GEOFABRIK_SOUTHERN_ZONE, OSM_FR_KERALA } from '../lib/kerala-coverage.mjs';

assert.equal(OSM_EXTRACT_URLS[0], GEOFABRIK_SOUTHERN_ZONE);
assert.equal(OSM_EXTRACT_URLS[1], OSM_FR_KERALA);
assert.ok(isTransientNetworkError(Object.assign(Error('fetch failed'), { code: 'ECONNREFUSED' })));
assert.ok(isTransientNetworkError(Object.assign(Error('connect'), { cause: { code: 'ENETUNREACH' } })));
assert.equal(isTransientNetworkError(Error('HTTP 404')), false);

const waits = [];
let n = 0;
const recovered = await withRetries(
  async () => {
    n++;
    if (n < 3) throw Object.assign(Error('fetch failed'), { code: 'ECONNREFUSED' });
    return 'ok';
  },
  { attempts: 4, backoffMs: [1, 2, 3, 4], delay: async ms => waits.push(ms), label: 'test' }
);
assert.equal(recovered, 'ok');
assert.deepEqual(waits, [1, 2]);
assert.deepEqual(DEFAULT_BACKOFF_MS.slice(0, 2), [2000, 5000]);

let fetchCalls = 0;
const okOnThird = await fetchWithRetries(
  'https://example.test/x',
  {},
  {
    attempts: 4,
    backoffMs: [1, 1, 1, 1],
    delay: async () => {},
    preferIpv4: false,
    fetchImpl: async () => {
      fetchCalls++;
      if (fetchCalls < 3) {
        const err = Error('fetch failed');
        err.code = 'ENETUNREACH';
        throw err;
      }
      return { ok: true, status: 200, headers: { get: () => null }, body: { cancel: async () => {} } };
    }
  }
);
assert.equal(okOnThird.status, 200);
assert.equal(fetchCalls, 3);

// Fresh AbortSignal.timeout per attempt — a reused aborted signal would fail retries instantly.
const signals = [];
let timeoutTries = 0;
await fetchWithRetries(
  'https://example.test/timeout',
  { signal: AbortSignal.timeout(1) }, // stale signal must be ignored
  {
    attempts: 3,
    backoffMs: [1, 1, 1],
    delay: async () => {},
    preferIpv4: false,
    timeoutMs: 5000,
    fetchImpl: async (_url, opts = {}) => {
      timeoutTries++;
      assert.ok(opts.signal, 'each attempt must receive a signal');
      assert.notEqual(opts.signal.aborted, true, 'fresh signal must not already be aborted');
      signals.push(opts.signal);
      if (timeoutTries < 3) {
        const err = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        throw err;
      }
      return { ok: true, status: 200, headers: { get: () => null }, body: { cancel: async () => {} } };
    }
  }
);
assert.equal(timeoutTries, 3);
assert.equal(signals.length, 3);
assert.ok(signals[0] !== signals[1] && signals[1] !== signals[2], 'signals must be distinct objects');

const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'osm-extract-'));
try {
  const big = Buffer.alloc(1_000_001, 7);
  let geofabrikTries = 0;
  let osmFrTries = 0;
  const result = await ensureExtract({
    cacheDir,
    force: true,
    delay: async () => {},
    backoffMs: [1, 1, 1, 1],
    fetchImpl: async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('geofabrik')) {
        geofabrikTries++;
        const err = Error('fetch failed');
        err.code = 'ECONNREFUSED';
        throw err;
      }
      if (u.includes('openstreetmap.fr')) {
        osmFrTries++;
        if (opts.method === 'HEAD') {
          return { ok: true, status: 200, headers: { get: k => (k === 'etag' ? '"kerala-1"' : null) }, body: { cancel: async () => {} } };
        }
        return {
          ok: true,
          status: 200,
          headers: { get: k => (k === 'etag' ? '"kerala-1"' : null) },
          arrayBuffer: async () => big,
          body: { cancel: async () => {} }
        };
      }
      throw Error(`unexpected ${u}`);
    }
  });
  assert.equal(result.downloaded, true);
  assert.equal(result.url, OSM_FR_KERALA);
  assert.match(result.source, /openstreetmap\.fr/i);
  assert.ok(geofabrikTries >= 4, 'Geofabrik exhausted retries before fallback');
  assert.equal(osmFrTries, 1);
  assert.ok(fs.existsSync(result.pbfPath));
  assert.equal(fs.statSync(result.pbfPath).size, big.length);

  // Cache hit via matching etag on the fallback URL.
  let headOnly = 0;
  const cached = await ensureExtract({
    cacheDir,
    force: false,
    delay: async () => {},
    fetchImpl: async (url, opts = {}) => {
      if (opts.method === 'HEAD' && String(url).includes('openstreetmap.fr')) {
        headOnly++;
        return { ok: true, status: 200, headers: { get: k => (k === 'etag' ? '"kerala-1"' : null) }, body: { cancel: async () => {} } };
      }
      throw Error(`should not download again: ${url}`);
    }
  });
  assert.equal(cached.downloaded, false);
  assert.ok(headOnly >= 1);
} finally {
  fs.rmSync(cacheDir, { recursive: true, force: true });
}

console.log('HTTP retry + OSM extract fallback (Geofabrik → OSM.fr Kerala PBF) OK');
