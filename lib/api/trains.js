/**
 * Kerala train snapshot search + optional live running status proxy.
 * Reads published JSON under data/trains/ (fallback public/data/trains/).
 * Live status is only proxied when RAIL_LIVE_STATUS_API_URL is set.
 * MegaPLAN does not scrape IRCTC or NTES.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BUNDLED_DATA = {
  'meta.json': new URL('../../data/trains/meta.json', import.meta.url),
  'stations.json': new URL('../../data/trains/stations.json', import.meta.url),
  'routes.json': new URL('../../data/trains/routes.json', import.meta.url),
  'timetables.json': new URL('../../data/trains/timetables.json', import.meta.url),
  'status.json': new URL('../../data/trains/status.json', import.meta.url)
};
const SEARCH_LIMIT = 40;
const LIVE_UNCONFIGURED = 'Live running status is not configured. Set RAIL_LIVE_STATUS_API_URL (and optional RAIL_LIVE_STATUS_API_KEY) to an official or licensed API. MegaPLAN does not scrape IRCTC or NTES.';
const hits = [];

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function rateLimited() {
  const now = Date.now();
  while (hits.length && now - hits[0] > 60_000) hits.shift();
  if (hits.length >= 60) return true;
  hits.push(now);
  return false;
}

function snapshotDirs() {
  const dirs = [];
  if (process.env.TRAINS_SNAPSHOT_DIR) dirs.push(process.env.TRAINS_SNAPSHOT_DIR);
  dirs.push(path.join(ROOT, 'data/trains'), path.join(ROOT, 'public/data/trains'));
  return dirs;
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function firstExisting(names) {
  if (process.env.TRAINS_SNAPSHOT_DIR) {
    const dir = process.env.TRAINS_SNAPSHOT_DIR;
    for (const name of names) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) {
        const data = readJsonFile(file);
        if (data != null) return { dir, name, data };
      }
    }
    return null;
  }
  for (const name of names) {
    if (BUNDLED_DATA[name]) {
      const data = readJsonFile(BUNDLED_DATA[name]);
      if (data != null) return { dir: path.join(ROOT, 'data/trains'), name, data };
    }
  }
  for (const dir of snapshotDirs()) {
    for (const name of names) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) {
        const data = readJsonFile(file);
        if (data != null) return { dir, name, data };
      }
    }
  }
  return null;
}

function asArray(value, keys) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    for (const key of keys) {
      if (Array.isArray(value[key])) return value[key];
    }
  }
  return [];
}

function stationCode(row) {
  return String(row?.code || row?.stationCode || row?.stn || row?.id || '').trim();
}

function stationName(row) {
  return String(row?.name || row?.stationName || row?.station || '').trim();
}

function trainNumber(row) {
  return String(row?.number || row?.trainNumber || row?.trainNo || row?.no || row?.id || '').trim();
}

function trainName(row) {
  return String(row?.name || row?.trainName || row?.train || '').trim();
}

function normalizeStation(row) {
  if (!row || typeof row !== 'object') return null;
  const code = stationCode(row);
  const name = stationName(row);
  if (!code && !name) return null;
  return {
    code,
    name,
    district: row.district || row.city || '',
    state: row.state || '',
    lat: row.lat ?? row.latitude ?? null,
    lon: row.lon ?? row.lng ?? row.longitude ?? null
  };
}

function normalizeStop(row, index, stationMap) {
  if (Array.isArray(row)) {
    const code = String(row[0] || '').trim();
    if (!code) return null;
    const station = stationMap?.get(code);
    return {
      seq: index + 1,
      code,
      name: station?.name || '',
      arrival: row[1] == null ? '' : String(row[1]),
      departure: row[2] == null ? '' : String(row[2]),
      day: row[3] == null ? '' : String(row[3])
    };
  }
  if (!row || typeof row !== 'object') {
    const label = String(row || '').trim();
    if (!label) return null;
    const station = stationMap?.get(label);
    if (station || /^[A-Z0-9-]{2,8}$/.test(label)) {
      return { seq: index + 1, code: label, name: station?.name || '', arrival: '', departure: '', day: '' };
    }
    return { seq: index + 1, code: '', name: label, arrival: '', departure: '', day: '' };
  }
  const code = stationCode(row);
  const station = code ? stationMap?.get(code) : null;
  return {
    seq: row.seq ?? row.stop ?? row.sno ?? index + 1,
    code,
    name: stationName(row) || String(row.stopName || '') || station?.name || '',
    arrival: String(row.arrival || row.arr || row.sta || ''),
    departure: String(row.departure || row.dep || row.std || ''),
    day: row.day == null && row.dayCount == null ? '' : String(row.day ?? row.dayCount)
  };
}

function hasScheduleTimes(stops) {
  return stops.some(stop => stop.arrival || stop.departure);
}

function normalizeRoute(row, stationMap, timetables) {
  if (!row || typeof row !== 'object') return null;
  const number = trainNumber(row);
  const name = trainName(row);
  if (!number && !name) return null;
  const inlineStops = asArray(row.stops || row.stations || row.schedule, ['stops', 'stations'])
    .map((s, i) => normalizeStop(s, i, stationMap)).filter(Boolean);
  const timedStops = timetableStops(timetables, number, stationMap);
  const stops = (timedStops.length && !hasScheduleTimes(inlineStops)) ? timedStops : (inlineStops.length ? inlineStops : timedStops);
  const fromCode = String(row.from || row.source || row.origin || stops[0]?.code || stops[0]?.name || '');
  const toCode = String(row.to || row.dest || row.destination || stops.at(-1)?.code || stops.at(-1)?.name || '');
  return {
    number,
    name,
    from: fromCode,
    to: toCode,
    type: String(row.type || row.trainType || ''),
    stops
  };
}

function timetableStops(timetables, number, stationMap) {
  if (!timetables || !number) return [];
  const key = String(number);
  const mapRow = (row, idx) => normalizeStop(row, idx, stationMap);
  if (Array.isArray(timetables)) {
    const row = timetables.find(item => trainNumber(item) === key || String(item?.train || '') === key);
    return asArray(row?.stops || row?.stations || row, ['stops', 'stations']).map(mapRow).filter(Boolean);
  }
  if (typeof timetables === 'object') {
    const direct = timetables[key] || timetables.trains?.[key] || timetables.timetables?.[key];
    if (direct) return asArray(direct.stops || direct.stations || direct, ['stops', 'stations']).map(mapRow).filter(Boolean);
    const list = asArray(timetables, ['timetables', 'trains', 'routes']);
    const row = list.find(item => trainNumber(item) === key);
    if (row) return asArray(row.stops || row.stations, ['stops', 'stations']).map(mapRow).filter(Boolean);
  }
  return [];
}

export function loadSnapshot() {
  const indexHit = firstExisting(['index.json']);
  const metaHit = firstExisting(['meta.json']);
  const stationsHit = firstExisting(['stations.json']);
  const routesHit = firstExisting(['routes.json', 'trains.json']);
  const tablesHit = firstExisting(['timetables.json', 'schedules.json']);

  const index = indexHit?.data && typeof indexHit.data === 'object' ? indexHit.data : {};
  const metaRaw = metaHit?.data || index.meta || index;
  const stations = asArray(stationsHit?.data ?? index.stations, ['stations', 'rows', 'items']).map(normalizeStation).filter(Boolean);
  const stationMap = new Map(stations.filter(row => row.code).map(row => [row.code, row]));
  const timetables = tablesHit?.data ?? index.timetables ?? index.schedules ?? {};
  const routes = asArray(routesHit?.data ?? index.routes ?? index.trains, ['routes', 'trains', 'rows', 'items'])
    .map(row => normalizeRoute(row, stationMap, timetables)).filter(Boolean);

  const licenses = [];
  const pushLicense = value => {
    if (!value) return;
    if (Array.isArray(value)) value.forEach(pushLicense);
    else if (typeof value === 'object') licenses.push(value);
    else licenses.push({ name: String(value) });
  };
  pushLicense(metaRaw?.licenses);
  pushLicense(metaRaw?.license);
  pushLicense(index.licenses);
  pushLicense(index.license);

  const sources = asArray(metaRaw?.sources || index.sources, ['sources']);
  for (const src of sources) {
    if (src && typeof src === 'object' && src.license) {
      if (!licenses.some(l => l.name === src.license || l.license === src.license)) {
        licenses.push({ id: src.id || '', license: src.license, attribution: src.attribution || '' });
      }
    }
  }
  const attribution = metaRaw?.attribution || metaRaw?.attributionText || index.attribution ||
    sources.map(s => (typeof s === 'object' ? (s.attribution || s.id || '') : String(s))).filter(Boolean).join('; ');
  const indexedAt = metaRaw?.indexedAt || metaRaw?.generatedAt || metaRaw?.updatedAt || index.indexedAt || null;
  const dir = stationsHit?.dir || routesHit?.dir || metaHit?.dir || indexHit?.dir || tablesHit?.dir || null;

  return {
    dir,
    files: {
      index: Boolean(indexHit),
      meta: Boolean(metaHit),
      stations: Boolean(stationsHit),
      routes: Boolean(routesHit),
      timetables: Boolean(tablesHit)
    },
    meta: {
      attribution: typeof attribution === 'string' ? attribution : JSON.stringify(attribution),
      licenses,
      sources,
      indexedAt,
      note: metaRaw?.note || metaRaw?.notes || index.note || index.notes || '',
      timetableVintage: metaRaw?.timetableVintage || index.timetableVintage || null
    },
    stations,
    stationMap,
    routes,
    timetables
  };
}

function hay(parts) {
  return parts.filter(Boolean).join(' ').toLowerCase();
}

export function searchSnapshot(snapshot, query, limit = SEARCH_LIMIT) {
  const q = String(query || '').toLowerCase().trim();
  if (!q) return { stations: [], trains: [] };
  const stations = snapshot.stations.filter(row => hay([row.code, row.name, row.district, row.state]).includes(q)).slice(0, limit);
  const matchedCodes = new Set(stations.map(row => row.code).filter(Boolean));
  const trains = snapshot.routes.filter(row => {
    if (hay([row.number, row.name, row.from, row.to, row.type]).includes(q)) return true;
    return row.stops.some(stop => (stop.code && matchedCodes.has(stop.code)) || hay([stop.code, stop.name]).includes(q));
  }).slice(0, limit)
    // Search rows are summaries: full stop lists made one query ~384KB.
    // Detail (with stops) stays available via action=train&number=…
    .map(({ stops, ...row }) => ({ ...row, stopCount: stops?.length || 0 }));
  return { stations, trains };
}

export function findTrain(snapshot, number) {
  const key = String(number || '').trim();
  if (!key) return null;
  const route = snapshot.routes.find(row => row.number === key || row.number.replace(/^0+/, '') === key.replace(/^0+/, ''));
  if (!route) {
    const stops = timetableStops(snapshot.timetables, key, snapshot.stationMap);
    if (!stops.length) return null;
    return { number: key, name: '', from: stops[0]?.code || stops[0]?.name || '', to: stops.at(-1)?.code || stops.at(-1)?.name || '', type: '', stops };
  }
  const stops = route.stops.length ? route.stops : timetableStops(snapshot.timetables, route.number, snapshot.stationMap);
  return { ...route, stops };
}

function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const p = host.split('.').map(Number);
    if (p[0] === 10 || p[0] === 127 || p[0] === 0) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
  }
  return false;
}

function blockedLiveHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return /(^|\.)irctc\.co\.in$|(^|\.)irctc\.com$|(^|\.)indianrail\.gov\.in$|(^|\.)ntes\./i.test(host) || /enquiry\.indianrail/.test(host);
}

export function buildLiveRequest(train) {
  const base = String(process.env.RAIL_LIVE_STATUS_API_URL || '').trim();
  const key = String(process.env.RAIL_LIVE_STATUS_API_KEY || '').trim();
  if (!base) return { error: LIVE_UNCONFIGURED, status: 503 };
  let href = base.replaceAll('{train}', encodeURIComponent(train));
  if (key) href = href.replaceAll('{key}', encodeURIComponent(key));
  let url;
  try { url = new URL(href); } catch { return { error: 'RAIL_LIVE_STATUS_API_URL is not a valid URL.', status: 503 }; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { error: 'RAIL_LIVE_STATUS_API_URL must be an http(s) official or licensed API.', status: 503 };
  }
  if (blockedLiveHost(url.hostname)) {
    return { error: LIVE_UNCONFIGURED, status: 503 };
  }
  if (isPrivateHost(url.hostname) && process.env.TRAINS_ALLOW_PRIVATE_LIVE !== '1') {
    return { error: 'Live status URL must be a public official or licensed API host.', status: 503 };
  }
  if (!base.includes('{train}') && !url.searchParams.has('train') && !url.searchParams.has('trainNo') && !url.searchParams.has('train_number')) {
    url.searchParams.set('train', train);
  }
  const headers = { Accept: 'application/json, text/plain;q=0.8' };
  if (key) {
    const queryKey = base.includes('{key}') || url.searchParams.has('key') || process.env.RAIL_LIVE_STATUS_API_KEY_IN === 'query';
    if (queryKey) url.searchParams.set('key', key);
    else headers.Authorization = `Bearer ${key}`;
  }
  return { url: url.toString(), headers };
}

async function liveStatus(train) {
  const built = buildLiveRequest(train);
  if (built.error) return built;
  const fetchImpl = globalThis.fetch;
  if (typeof fetchImpl !== 'function') return { error: 'Live status fetch is unavailable on this server.', status: 503 };
  try {
    const response = await fetchImpl(built.url, {
      method: 'GET',
      headers: built.headers,
      signal: AbortSignal.timeout(8000)
    });
    const text = await response.text();
    let payload = null;
    try { payload = JSON.parse(text); } catch { payload = { text: text.slice(0, 4000) }; }
    if (!response.ok) {
      return { error: `Licensed live status API returned HTTP ${response.status}.`, status: 502, live: payload };
    }
    return { ok: true, train, source: 'configured official or licensed live status API', live: payload };
  } catch (error) {
    return { error: `Live status request failed: ${error.message || 'network error'}. No status was invented.`, status: 502 };
  }
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'GET only' });
  if (rateLimited()) return json(res, 429, { ok: false, error: 'Too many train snapshot requests. Retry in a minute.' });

  const url = new URL(req.url || '/api/trains', 'https://megaplan.invalid');
  const action = url.searchParams.get('action') || 'stats';
  const snapshot = loadSnapshot();

  if (action === 'stats') {
    return json(res, 200, {
      ok: true,
      stations: snapshot.stations.length,
      routes: snapshot.routes.length,
      files: snapshot.files,
      indexedAt: snapshot.meta.indexedAt,
      attribution: snapshot.meta.attribution,
      licenses: snapshot.meta.licenses,
      sources: snapshot.meta.sources,
      timetableVintage: snapshot.meta.timetableVintage,
      liveConfigured: Boolean(String(process.env.RAIL_LIVE_STATUS_API_URL || '').trim()),
      source: snapshot.dir
        ? 'Read-only published Kerala train snapshot from open sources. Not live IRCTC status.'
        : 'No published train snapshot is on this deployment yet.'
    });
  }

  if (action === 'search') {
    const q = String(url.searchParams.get('q') || '').trim().slice(0, 80);
    if (q.length < 1) return json(res, 400, { ok: false, error: 'Provide a station name, station code, train number, or train name.' });
    const results = searchSnapshot(snapshot, q);
    return json(res, 200, {
      ok: true,
      q,
      stations: results.stations,
      trains: results.trains,
      count: results.stations.length + results.trains.length,
      attribution: snapshot.meta.attribution,
      licenses: snapshot.meta.licenses
    });
  }

  if (action === 'train') {
    const number = String(url.searchParams.get('number') || url.searchParams.get('train') || '').trim().slice(0, 20);
    if (!number) return json(res, 400, { ok: false, error: 'Provide a train number.' });
    const train = findTrain(snapshot, number);
    if (!train) return json(res, 404, { ok: false, error: 'That train is not in the published snapshot.' });
    return json(res, 200, {
      ok: true,
      train,
      attribution: snapshot.meta.attribution,
      licenses: snapshot.meta.licenses,
      indexedAt: snapshot.meta.indexedAt,
      note: 'Published timetable snapshot. Times may be stale. Not a booking tool.'
    });
  }

  if (action === 'live') {
    const train = String(url.searchParams.get('train') || url.searchParams.get('number') || '').trim().slice(0, 20);
    if (!/^[A-Za-z0-9-]{1,20}$/.test(train)) return json(res, 400, { ok: false, error: 'Provide a train number.' });
    if (!String(process.env.RAIL_LIVE_STATUS_API_URL || '').trim()) {
      return json(res, 503, { ok: false, error: LIVE_UNCONFIGURED });
    }
    const result = await liveStatus(train);
    if (result.ok) return json(res, 200, result);
    return json(res, result.status || 503, { ok: false, error: result.error, live: result.live });
  }

  return json(res, 400, { ok: false, error: 'Unknown action.' });
}
