#!/usr/bin/env node
// Kerala / Indian Railways open-data importer.
// Sources: Wikidata (CC0), OpenStreetMap (ODbL), KMRL GTFS, optional data.gov.in,
// DataMeet railways (CC0). Does NOT scrape IRCTC, NTES, or enquiry.indianrail.gov.in.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..');

export const KERALA_BBOX = { south: 8.17, west: 74.85, north: 12.8, east: 77.42 };
export const KEY_BORDER_CODES = new Set(['MAJN', 'MAQ', 'MAO', 'CBE', 'SA', 'ED', 'JTJ']);
export const USER_AGENT = 'MegaPLAN-TrainImport/1.0 (https://github.com/ziyadshafeek/MegaPLAN; open-data snapshot)';
export const MAX_PUBLIC_BYTES = 2 * 1024 * 1024;

export const SOURCE_CATALOG = {
  wikidata: {
    id: 'wikidata',
    license: 'CC0',
    url: 'https://query.wikidata.org/sparql',
    attribution: 'Wikidata contributors'
  },
  osm: {
    id: 'osm',
    license: 'ODbL',
    url: 'https://www.openstreetmap.org/copyright',
    attribution: '© OpenStreetMap contributors'
  },
  'kmrl-gtfs': {
    id: 'kmrl-gtfs',
    license: 'KMRL open data',
    url: 'https://kochimetro.org/opendata/KMRLOpenData.zip',
    attribution: 'Contains data provided by Kochi Metro Rail Limited'
  },
  datameet: {
    id: 'datameet',
    license: 'CC0',
    url: 'https://github.com/datameet/railways',
    attribution: 'DataMeet Indian Railways community dataset (CC0; timetable year 2016, not live)',
    timetableYear: 2016
  },
  'data-gov-in': {
    id: 'data-gov-in',
    license: 'NDSAP / Government Open Data License – India',
    url: 'https://www.data.gov.in/catalog/indian-railways-train-time-table',
    attribution: 'Ministry of Railways via data.gov.in (historical catalog files, 2015/2017)',
    timetableYear: 2017
  },
  seed: {
    id: 'seed',
    license: 'mixed open (see seed files)',
    url: 'data/trains/seed/',
    attribution: 'Curated openly attributable fallback sample'
  }
};

/** Newer community IR GTFS (Mobility Database mdb-2867) — evaluated and NOT used: no LICENSE / urls.license. */
export const REJECTED_UNLICENSED_GTFS = {
  id: 'neo2308-ir-gtfs',
  url: 'https://github.com/Neo2308/indianrailways-gtfs/raw/refs/heads/main/gtfs/gtfs.zip',
  mobilityDatabase: 'https://mobilitydatabase.org/feeds/gtfs/mdb-2867',
  feedVersionSeen: '2026-08-30',
  reason: 'No stated open license (GitHub LICENSE 404; Mobility Database urls.license empty). MegaPLAN only publishes clearly licensed timetable sources.'
};

const WIKIDATA_STATIONS_QUERY = `
SELECT ?station ?stationLabel ?code ?coord ?districtLabel WHERE {
  ?station wdt:P31 wd:Q55488 .
  ?station wdt:P131* wd:Q1186 .
  OPTIONAL { ?station wdt:P5696 ?code. }
  OPTIONAL { ?station wdt:P625 ?coord. }
  OPTIONAL { ?station wdt:P131 ?district. }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}`.trim();

const OVERPASS_QUERY = `[out:json][timeout:60];
(
  node["railway"~"^(station|halt)$"](${KERALA_BBOX.south},${KERALA_BBOX.west},${KERALA_BBOX.north},${KERALA_BBOX.east});
  way["railway"~"^(station|halt)$"](${KERALA_BBOX.south},${KERALA_BBOX.west},${KERALA_BBOX.north},${KERALA_BBOX.east});
  node["station"="subway"](${KERALA_BBOX.south},${KERALA_BBOX.west},${KERALA_BBOX.north},${KERALA_BBOX.east});
  node["railway"="station"]["ref"~"^(MAJN|MAQ|MAO|CBE|SA|ED|JTJ)$"];
);
out center tags;`;

const OVERPASS_MIRRORS = [
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter'
];

const KMRL_URLS = [
  'https://kochimetro.org/opendata/KMRLOpenData.zip',
  'http://kochimetro.org/opendata/KMRLOpenData.zip'
];

const DATAMEET_BASE = 'https://raw.githubusercontent.com/datameet/railways/master';

export function parseArgs(argv = process.argv.slice(2)) {
  const out = { offline: false, bulk: false, refresh: false, writeSeed: false };
  for (const arg of argv) {
    if (arg === '--offline') out.offline = true;
    else if (arg === '--bulk') out.bulk = true;
    else if (arg === '--refresh') out.refresh = true;
    else if (arg === '--write-seed') out.writeSeed = true;
  }
  return out;
}

export function roundCoord(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return null;
  return Math.round(x * 1e5) / 1e5;
}

export function inBbox(lat, lon, box) {
  return Number.isFinite(lat) && Number.isFinite(lon)
    && lat >= box.south && lat <= box.north && lon >= box.west && lon <= box.east;
}

export function parseWktPoint(wkt) {
  const m = String(wkt || '').match(/Point\(\s*([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s*\)/i);
  if (!m) return null;
  return { lon: Number(m[1]), lat: Number(m[2]) };
}

export function normalizeCode(code) {
  const c = String(code || '').trim().toUpperCase();
  return /^[A-Z0-9]{1,8}$/.test(c) ? c : '';
}

export function hhmm(value) {
  if (value == null) return null;
  const s = String(value).trim();
  if (!s || /^none$/i.test(s) || s === '-' || s === '--') return null;
  const m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2];
  let extraDays = 0;
  if (h >= 24) {
    extraDays = Math.floor(h / 24);
    h = h % 24;
  }
  return { time: `${String(h).padStart(2, '0')}:${min}`, extraDays };
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let i = 0;
  let quoted = false;
  const src = String(text || '').replace(/^\uFEFF/, '');
  while (i < src.length) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      cell += ch; i++; continue;
    }
    if (ch === '"') { quoted = true; i++; continue; }
    if (ch === ',') { row.push(cell); cell = ''; i++; continue; }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(v => v !== '')) rows.push(row);
      row = []; i++; continue;
    }
    cell += ch; i++;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    if (row.some(v => v !== '')) rows.push(row);
  }
  if (!rows.length) return [];
  const header = rows[0].map(h => h.trim());
  return rows.slice(1).map(cols => {
    const obj = {};
    header.forEach((key, idx) => { obj[key] = cols[idx] == null ? '' : cols[idx]; });
    return obj;
  });
}

export function unzipEntries(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP end of central directory not found');
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) throw new Error('Bad ZIP central directory');
    const method = buf.readUInt16LE(offset + 10);
    const compSize = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOff = buf.readUInt32LE(offset + 42);
    const name = buf.slice(offset + 46, offset + 46 + nameLen).toString('utf8');
    const localNameLen = buf.readUInt16LE(localOff + 26);
    const localExtra = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + localNameLen + localExtra;
    const compressed = buf.slice(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = compressed;
    else if (method === 8) data = zlib.inflateRawSync(compressed);
    else throw new Error(`Unsupported ZIP method ${method} for ${name}`);
    files[name.replace(/\\/g, '/')] = data;
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

function zipText(files, name) {
  const key = Object.keys(files).find(k => k === name || k.endsWith('/' + name));
  if (!key) return '';
  return files[key].toString('utf8');
}

export function parseWikidataStations(payload) {
  const rows = payload?.results?.bindings || [];
  const out = [];
  for (const row of rows) {
    const qid = String(row.station?.value || '').split('/').pop();
    const name = row.stationLabel?.value || '';
    const code = normalizeCode(row.code?.value);
    const pt = parseWktPoint(row.coord?.value);
    const district = row.districtLabel?.value || '';
    if (!name && !code) continue;
    out.push({
      code: code || (qid ? `WD:${qid}` : ''),
      name,
      lat: pt ? roundCoord(pt.lat) : null,
      lon: pt ? roundCoord(pt.lon) : null,
      district: district && !/^Q\d+$/.test(district) ? district : undefined,
      sources: ['wikidata'],
      wikidata: qid || undefined
    });
  }
  return out.filter(s => s.code);
}

export function parseOverpassStations(payload) {
  const elements = payload?.elements || [];
  const out = [];
  for (const el of elements) {
    const tags = el.tags || {};
    const lat = roundCoord(el.lat ?? el.center?.lat);
    const lon = roundCoord(el.lon ?? el.center?.lon);
    const name = tags.name || tags['name:en'] || '';
    const code = normalizeCode(tags.ref || tags['railway:ref'] || tags['ref:ir'] || tags['ref:IN-IR']);
    if (!name && !code) continue;
    const subway = tags.station === 'subway' || tags.railway === 'subway' || /kochi metro/i.test(`${tags.operator || ''} ${tags.network || ''}`);
    const codeGuess = normalizeCode(tags.ref || tags['railway:ref'] || tags['ref:ir'] || tags['ref:IN-IR']);
    const bordering = KEY_BORDER_CODES.has(codeGuess) || (lat != null && lon != null && !inBbox(lat, lon, KERALA_BBOX));
    out.push({
      code: code || `OSM:${el.type}/${el.id}`,
      name,
      lat,
      lon,
      district: tags['addr:district'] || tags['is_in:district'] || undefined,
      division: tags.operator || undefined,
      sources: ['osm'],
      osm: `${el.type}/${el.id}`,
      kind: subway ? 'metro' : (tags.railway === 'halt' ? 'halt' : 'rail'),
      wikidata: tags.wikidata || undefined,
      bordering
    });
  }
  return out;
}

export function parseFeedInfo(files) {
  const rows = parseCsv(zipText(files, 'feed_info.txt') || '');
  const row = rows[0] || {};
  const start = String(row.feed_start_date || '').trim();
  const end = String(row.feed_end_date || '').trim();
  const version = String(row.feed_version || '').trim();
  const yearFrom = iso => {
    if (/^\d{8}$/.test(iso)) return Number(iso.slice(0, 4));
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return Number(iso.slice(0, 4));
    return null;
  };
  return {
    start: /^\d{8}$/.test(start) ? `${start.slice(0, 4)}-${start.slice(4, 6)}-${start.slice(6, 8)}` : (start || null),
    end: /^\d{8}$/.test(end) ? `${end.slice(0, 4)}-${end.slice(4, 6)}-${end.slice(6, 8)}` : (end || null),
    version: version || null,
    year: yearFrom(end) || yearFrom(start) || null
  };
}

export function parseKmrlGtfs(files) {
  const stops = parseCsv(zipText(files, 'stops.txt'));
  const routes = parseCsv(zipText(files, 'routes.txt'));
  const trips = parseCsv(zipText(files, 'trips.txt'));
  const stopTimes = parseCsv(zipText(files, 'stop_times.txt'));
  const feedInfo = parseFeedInfo(files);
  const stations = stops.map(s => ({
    code: normalizeCode(s.stop_id) || String(s.stop_id || '').toUpperCase(),
    name: s.stop_name || s.stop_id,
    lat: roundCoord(s.stop_lat),
    lon: roundCoord(s.stop_lon),
    district: 'Ernakulam',
    division: 'KMRL',
    sources: ['kmrl-gtfs'],
    kind: 'metro'
  })).filter(s => s.code);

  const timesByTrip = new Map();
  for (const row of stopTimes) {
    const list = timesByTrip.get(row.trip_id) || [];
    list.push(row);
    timesByTrip.set(row.trip_id, list);
  }
  for (const list of timesByTrip.values()) {
    list.sort((a, b) => Number(a.stop_sequence) - Number(b.stop_sequence));
  }

  const publishedRoutes = [];
  const timetables = {};
  for (const route of routes) {
    const routeTrips = trips.filter(t => t.route_id === route.route_id);
    const dirs = [...new Set(routeTrips.map(t => t.direction_id || '0'))].sort();
    for (const dir of dirs) {
      const candidates = routeTrips.filter(t => (t.direction_id || '0') === dir && timesByTrip.has(t.trip_id));
      const weekday = candidates.filter(t => t.service_id === 'WK');
      const pool = weekday.length ? weekday : candidates;
      pool.sort((a, b) => {
        const sa = timesByTrip.get(a.trip_id) || [];
        const sb = timesByTrip.get(b.trip_id) || [];
        if (sb.length !== sa.length) return sb.length - sa.length;
        const ta = sa[0]?.departure_time || '';
        const tb = sb[0]?.departure_time || '';
        return ta.localeCompare(tb);
      });
      const trip = pool[0];
      if (!trip) continue;
      const seq = timesByTrip.get(trip.trip_id) || [];
      const stopsCodes = seq.map(r => normalizeCode(r.stop_id) || String(r.stop_id).toUpperCase());
      const number = `KMRL-${route.route_short_name || route.route_id}-${dir}`;
      publishedRoutes.push({
        number,
        name: `${route.route_long_name || route.route_short_name || 'Kochi Metro'} dir ${dir}`,
        type: 'metro',
        origin: stopsCodes[0] || '',
        dest: stopsCodes[stopsCodes.length - 1] || '',
        stops: stopsCodes,
        sources: ['kmrl-gtfs']
      });
      timetables[number] = seq.map(r => {
        const arr = hhmm(r.arrival_time);
        const dep = hhmm(r.departure_time);
        const day = Math.max(arr?.extraDays || 0, dep?.extraDays || 0);
        return [normalizeCode(r.stop_id) || String(r.stop_id).toUpperCase(), arr?.time || null, dep?.time || null, day];
      });
    }
  }
  return { stations, routes: publishedRoutes, timetables, feedInfo };
}

export function buildTimetableVintage({ usedIds, kmrlFeedInfo, dataGovUsed }) {
  const vintage = {};
  if (usedIds.has('datameet') || (!dataGovUsed && usedIds.has('seed'))) {
    vintage.indianRailways = {
      year: 2016,
      source: 'datameet',
      license: 'CC0',
      label: '2016 DataMeet CC0 community snapshot (not today’s IR timetable)'
    };
  }
  if (dataGovUsed) {
    vintage.indianRailways = {
      year: 2017,
      source: 'data-gov-in',
      license: 'NDSAP',
      label: '2017 data.gov.in IR reservation timetable catalog (historical; not live)'
    };
  }
  if (usedIds.has('kmrl-gtfs') || usedIds.has('seed')) {
    const feed = kmrlFeedInfo || {};
    vintage.kochiMetro = {
      year: feed.year || 2025,
      source: 'kmrl-gtfs',
      license: 'KMRL open data',
      start: feed.start || null,
      end: feed.end || null,
      version: feed.version || null,
      label: feed.end
        ? `KMRL open GTFS (service through ${feed.end}${feed.version ? `, feed_version ${feed.version}` : ''})`
        : 'KMRL open GTFS'
    };
  }
  return vintage;
}

function titleCaseStation(name) {
  const s = String(name || '').trim();
  if (!s) return s;
  if (s !== s.toUpperCase()) return s;
  return s.toLowerCase().replace(/\b([a-z])/g, m => m.toUpperCase());
}

export function parseDataMeetStations(geojson) {
  const features = geojson?.features || [];
  const out = [];
  for (const f of features) {
    const p = f.properties || {};
    const coords = f.geometry?.coordinates || [];
    const lon = roundCoord(coords[0]);
    const lat = roundCoord(coords[1]);
    const code = normalizeCode(p.code);
    if (!code) continue;
    const kerala = String(p.state || '').toLowerCase() === 'kerala';
    const border = KEY_BORDER_CODES.has(code);
    if (!kerala && !border) continue;
    const address = String(p.address || '');
    const district = (address.match(/([A-Za-z .]+district)/i) || [])[1];
    out.push({
      code,
      name: titleCaseStation(p.name || code),
      lat,
      lon,
      district: district || undefined,
      division: p.zone || undefined,
      sources: ['datameet'],
      kind: 'rail',
      bordering: !kerala
    });
  }
  return out;
}

export function parseDataMeetNetwork({ trains, schedules, stations }) {
  const stationByCode = new Map(stations.map(s => [s.code, s]));
  const keralaCodes = new Set(stations.filter(s => !s.bordering && s.kind !== 'metro').map(s => s.code));
  const borderCodes = new Set([...KEY_BORDER_CODES, ...stations.filter(s => s.bordering).map(s => s.code)]);
  const trainMeta = new Map();
  for (const f of trains?.features || []) {
    const p = f.properties || {};
    const number = String(p.number || '').trim();
    if (!number) continue;
    trainMeta.set(number, p);
    trainMeta.set(number.replace(/^0+/, '') || '0', p);
  }

  const byTrain = new Map();
  for (const row of schedules || []) {
    const number = String(row.train_number || '').trim();
    if (!number) continue;
    const list = byTrain.get(number) || [];
    list.push(row);
    byTrain.set(number, list);
  }

  const routes = [];
  const timetables = {};
  for (const [number, rows] of byTrain) {
    rows.sort((a, b) => (Number(a.day) - Number(b.day)) || String(a.departure || a.arrival || '').localeCompare(String(b.departure || b.arrival || '')));
    const codes = rows.map(r => normalizeCode(r.station_code)).filter(Boolean);
    const servesKerala = codes.some(c => keralaCodes.has(c) || stationByCode.get(c)?.sources);
    const inKerala = codes.some(c => keralaCodes.has(c));
    if (!inKerala && !servesKerala) continue;
    if (!codes.some(c => keralaCodes.has(c))) continue;

    const meta = trainMeta.get(number) || trainMeta.get(number.replace(/^0+/, '') || '0') || {};
    const kept = [];
    rows.forEach((row, idx) => {
      const code = normalizeCode(row.station_code);
      if (!code) return;
      const keep = keralaCodes.has(code) || borderCodes.has(code) || idx === 0 || idx === rows.length - 1;
      if (!keep) return;
      const arr = hhmm(row.arrival);
      const dep = hhmm(row.departure);
      const day = Math.max(0, (Number(row.day) || 1) - 1) + Math.max(arr?.extraDays || 0, dep?.extraDays || 0);
      kept.push({ code, arr: arr?.time || null, dep: dep?.time || null, day, name: row.station_name });
    });
    if (kept.length < 2) continue;
    const origin = normalizeCode(meta.from_station_code) || kept[0].code;
    const dest = normalizeCode(meta.to_station_code) || kept[kept.length - 1].code;
    routes.push({
      number,
      name: meta.name || rows[0].train_name || number,
      type: meta.type || 'IR',
      origin,
      dest,
      stops: kept.map(k => k.code),
      sources: ['datameet']
    });
    timetables[number] = kept.map(k => [k.code, k.arr, k.dep, k.day]);
  }
  routes.sort((a, b) => String(a.number).localeCompare(String(b.number), undefined, { numeric: true }));
  return { routes, timetables };
}

function mergeSourceLists(a = [], b = []) {
  return [...new Set([...(a || []), ...(b || [])])];
}

export function keepPublishedStation(s) {
  if (!s?.code) return false;
  if (s.kind === 'metro') {
    if ((s.sources || []).includes('kmrl-gtfs')) return true;
    return s.lat != null && s.lon != null && inBbox(s.lat, s.lon, KERALA_BBOX);
  }
  if (KEY_BORDER_CODES.has(s.code)) return true;
  if ((s.sources || []).includes('wikidata') || (s.sources || []).includes('kmrl-gtfs')) return true;
  if (s.lat != null && s.lon != null) return inBbox(s.lat, s.lon, KERALA_BBOX);
  return !s.bordering;
}

export function mergeStations(groups) {
  const byCode = new Map();
  const unnamed = [];
  for (const group of groups) {
    for (const raw of group || []) {
      const code = normalizeCode(raw.code) || String(raw.code || '');
      if (!code) continue;
      const station = {
        code,
        name: raw.name || code,
        lat: raw.lat ?? null,
        lon: raw.lon ?? null,
        sources: [...(raw.sources || [])]
      };
      if (raw.district) station.district = raw.district;
      if (raw.division) station.division = raw.division;
      if (raw.kind) station.kind = raw.kind;
      if (raw.bordering) station.bordering = true;
      if (raw.wikidata) station.wikidata = raw.wikidata;
      if (!byCode.has(code) && code.startsWith('WD:')) unnamed.push(station);
      const prev = byCode.get(code);
      if (!prev) { byCode.set(code, station); continue; }
      prev.name = prev.name && prev.name !== prev.code ? prev.name : station.name;
      if (prev.lat == null && station.lat != null) prev.lat = station.lat;
      if (prev.lon == null && station.lon != null) prev.lon = station.lon;
      if (!prev.district && station.district) prev.district = station.district;
      if (!prev.division && station.division) prev.division = station.division;
      if (!prev.kind && station.kind) prev.kind = station.kind;
      if (station.bordering) prev.bordering = prev.bordering || station.bordering;
      if (!prev.wikidata && station.wikidata) prev.wikidata = station.wikidata;
      prev.sources = mergeSourceLists(prev.sources, station.sources);
    }
  }
  const merged = [...byCode.values()];
  merged.sort((a, b) => a.code.localeCompare(b.code));
  return merged;
}

export function compactStation(s) {
  const out = { code: s.code, name: s.name };
  if (s.lat != null) out.lat = s.lat;
  if (s.lon != null) out.lon = s.lon;
  if (s.district) out.district = s.district;
  if (s.division) out.division = s.division;
  if (s.kind && s.kind !== 'rail') out.kind = s.kind;
  if (s.bordering) out.bordering = true;
  if (s.sources?.length) out.sources = s.sources;
  return out;
}

export function compactRoute(r) {
  return {
    number: r.number,
    name: r.name,
    type: r.type,
    origin: r.origin,
    dest: r.dest,
    stops: r.stops,
    sources: r.sources
  };
}

export function snapshotBytes(files) {
  return Object.values(files).reduce((n, text) => n + Buffer.byteLength(text), 0);
}

export function validateSnapshot({ meta, stations, routes, timetables, status }) {
  if (!meta || typeof meta !== 'object') throw new Error('meta.json missing');
  if (meta.region !== 'Kerala + trains serving Kerala') throw new Error('meta.region mismatch');
  if (!meta.generatedAt || Number.isNaN(Date.parse(meta.generatedAt))) throw new Error('meta.generatedAt invalid');
  if (!['bulk', 'refresh'].includes(meta.mode)) throw new Error('meta.mode must be bulk|refresh');
  if (!Array.isArray(meta.sources) || !meta.sources.length) throw new Error('meta.sources required');
  if (!meta.counts || typeof meta.counts.stations !== 'number') throw new Error('meta.counts required');
  if (!meta.timetableVintage || typeof meta.timetableVintage !== 'object') {
    throw new Error('meta.timetableVintage required so visitors can see the timetable year');
  }
  const vintages = Object.values(meta.timetableVintage);
  if (!vintages.length || vintages.some(v => !v || !v.year || !v.label)) {
    throw new Error('meta.timetableVintage entries need year and label');
  }
  if (!Array.isArray(stations) || !stations.length) throw new Error('stations.json must be a non-empty array');
  if (!Array.isArray(routes)) throw new Error('routes.json must be an array');
  if (!timetables || typeof timetables !== 'object' || Array.isArray(timetables)) throw new Error('timetables.json must be an object');
  for (const s of stations) {
    if (!s.code || !s.name) throw new Error(`station missing code/name: ${JSON.stringify(s)}`);
  }
  for (const r of routes) {
    if (!r.number || !Array.isArray(r.stops)) throw new Error(`route missing number/stops: ${r.number}`);
  }
  for (const [num, stops] of Object.entries(timetables)) {
    if (!Array.isArray(stops)) throw new Error(`timetable ${num} must be an array`);
    for (const stop of stops) {
      if (!Array.isArray(stop) || stop.length < 4) throw new Error(`timetable ${num} stop must be [code, arrive, depart, day]`);
    }
  }
  if (meta.counts.stations !== stations.length) throw new Error('meta.counts.stations mismatch');
  if (meta.counts.routes !== routes.length) throw new Error('meta.counts.routes mismatch');
  const timetableStops = Object.values(timetables).reduce((n, rows) => n + rows.length, 0);
  if (meta.counts.timetableStops !== timetableStops) throw new Error('meta.counts.timetableStops mismatch');
  if (status) {
    if (!status.attemptedAt) throw new Error('status.attemptedAt required');
    if (typeof status.ok !== 'boolean') throw new Error('status.ok required');
  }
  const blob = JSON.stringify({ meta, stations, routes, timetables });
  if (/https?:\/\/[^\s"]*(irctc|ntes|enquiry\.indianrail)/i.test(blob)) {
    throw new Error('published snapshot must not cite IRCTC/NTES scrape sources');
  }
  return true;
}

export function detectMode({ publishedStations, forceBulk, forceRefresh }) {
  if (forceBulk) return 'bulk';
  if (forceRefresh) return 'refresh';
  if (!Array.isArray(publishedStations) || publishedStations.length === 0) return 'bulk';
  return 'refresh';
}

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return fallback; }
}

function writeJson(file, value, pretty = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = (pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value)) + '\n';
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
  return text;
}

async function fetchWithTimeout(url, { fetchImpl = fetch, timeout = 45000, headers = {}, method = 'GET', body } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetchImpl(url, {
      method,
      body,
      signal: controller.signal,
      headers: { 'User-Agent': USER_AGENT, Accept: '*/*', ...headers }
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, opts) {
  const res = await fetchWithTimeout(url, opts);
  if (!res.ok) throw new Error(`${url} HTTP ${res.status}`);
  return res.json();
}

async function fetchBuffer(url, opts) {
  const res = await fetchWithTimeout(url, opts);
  if (!res.ok) throw new Error(`${url} HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

export async function fetchWikidataStations(fetchImpl) {
  const body = new URLSearchParams({ query: WIKIDATA_STATIONS_QUERY, format: 'json' });
  const res = await fetchWithTimeout('https://query.wikidata.org/sparql', {
    fetchImpl,
    timeout: 70000,
    method: 'POST',
    body,
    headers: { Accept: 'application/sparql-results+json', 'Content-Type': 'application/x-www-form-urlencoded' }
  });
  if (!res.ok) throw new Error(`Wikidata HTTP ${res.status}`);
  return parseWikidataStations(await res.json());
}

export async function fetchOsmStations(fetchImpl) {
  let lastErr;
  for (const mirror of OVERPASS_MIRRORS) {
    try {
      const res = await fetchWithTimeout(mirror, {
        fetchImpl,
        timeout: 70000,
        method: 'POST',
        body: new URLSearchParams({ data: OVERPASS_QUERY }),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
      });
      if (!res.ok) throw new Error(`${mirror} HTTP ${res.status}`);
      return parseOverpassStations(await res.json());
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('All Overpass mirrors failed');
}

export async function fetchKmrl(fetchImpl) {
  let lastErr;
  for (const url of KMRL_URLS) {
    try {
      const buf = await fetchBuffer(url, { fetchImpl, timeout: 60000 });
      if (buf.length < 100 || buf[0] !== 0x50) throw new Error('KMRL response was not a ZIP');
      return parseKmrlGtfs(unzipEntries(buf));
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('KMRL GTFS fetch failed');
}

export async function fetchDataMeet(fetchImpl) {
  const [stations, trains, schedules] = await Promise.all([
    fetchJson(`${DATAMEET_BASE}/stations.json`, { fetchImpl, timeout: 60000 }),
    fetchJson(`${DATAMEET_BASE}/trains.json`, { fetchImpl, timeout: 90000 }),
    fetchJson(`${DATAMEET_BASE}/schedules.json`, { fetchImpl, timeout: 120000 })
  ]);
  return { stations, trains, schedules };
}

export async function fetchDataGovIn(fetchImpl, apiKey) {
  if (!apiKey) return null;
  const url = `https://api.data.gov.in/resource/3b01bcb8-0b14-4abf-b6f2-c1bfd384ba69?api-key=${encodeURIComponent(apiKey)}&format=json&limit=1000`;
  const json = await fetchJson(url, { fetchImpl, timeout: 45000, headers: { Accept: 'application/json' } });
  return json;
}

function loadSeed(root) {
  const dir = path.join(root, 'data/trains/seed');
  return {
    stations: readJson(path.join(dir, 'stations.json'), []),
    routes: readJson(path.join(dir, 'routes.json'), []),
    timetables: readJson(path.join(dir, 'timetables.json'), {}),
    meta: readJson(path.join(dir, 'meta.json'), null)
  };
}

function publishedPaths(root) {
  return ['data/trains', 'public/data/trains'].map(prefix => path.join(root, prefix));
}

function loadPublished(root) {
  const dir = path.join(root, 'data/trains');
  return {
    stations: readJson(path.join(dir, 'stations.json'), []),
    routes: readJson(path.join(dir, 'routes.json'), []),
    timetables: readJson(path.join(dir, 'timetables.json'), {}),
    meta: readJson(path.join(dir, 'meta.json'), null),
    status: readJson(path.join(dir, 'status.json'), null)
  };
}

function capPayload(stations, routes, timetables) {
  let st = stations.map(compactStation);
  let rt = routes.map(compactRoute);
  let tt = timetables;
  const files = () => ({
    stations: JSON.stringify(st),
    routes: JSON.stringify(rt),
    timetables: JSON.stringify(tt)
  });
  if (snapshotBytes(files()) <= MAX_PUBLIC_BYTES) return { stations: st, routes: rt, timetables: tt, capped: false };

  // Drop non-Kerala intermediate halt detail first: keep origin/dest + Kerala/bordering already applied.
  const keralaish = new Set(st.filter(s => !s.bordering).map(s => s.code));
  rt = rt.map(r => {
    const stops = r.stops.filter((code, idx) => idx === 0 || idx === r.stops.length - 1 || keralaish.has(code) || st.find(s => s.code === code)?.bordering);
    return { ...r, stops };
  });
  for (const [num, rows] of Object.entries(tt)) {
    tt[num] = rows.filter((row, idx) => idx === 0 || idx === rows.length - 1 || keralaish.has(row[0]) || st.find(s => s.code === row[0])?.bordering);
  }
  if (snapshotBytes(files()) <= MAX_PUBLIC_BYTES) return { stations: st, routes: rt, timetables: tt, capped: true };

  // Last resort: keep metro + named express/mail/sf and drop remaining passenger specials.
  const keep = new Set(rt.filter(r => r.type === 'metro' || /exp|mail|sf|raj|shatabdi|jan/i.test(`${r.type} ${r.name}`)).map(r => r.number));
  rt = rt.filter(r => keep.has(r.number));
  tt = Object.fromEntries(Object.entries(tt).filter(([num]) => keep.has(num)));
  return { stations: st, routes: rt, timetables: tt, capped: true };
}

function sourceList(usedIds) {
  return usedIds.map(id => {
    const src = SOURCE_CATALOG[id];
    const row = { id: src.id, license: src.license, url: src.url };
    if (src.attribution) row.attribution = src.attribution;
    return row;
  });
}

export async function runImport({
  root = ROOT,
  argv = process.argv.slice(2),
  fetchImpl = fetch,
  env = process.env,
  now = () => new Date(),
  log = console
} = {}) {
  const args = parseArgs(argv);
  const offline = args.offline || env.TRAIN_IMPORT_OFFLINE === '1';
  const published = loadPublished(root);
  const seed = loadSeed(root);
  const mode = detectMode({
    publishedStations: published.stations,
    forceBulk: args.bulk,
    forceRefresh: args.refresh
  });
  const attemptedAt = now().toISOString();
  const outcomes = {};
  const used = new Set();
  const notes = [];

  let wiki = [];
  let osm = [];
  let kmrl = { stations: [], routes: [], timetables: {}, feedInfo: null };
  let dmStations = [];
  let dmNetwork = { routes: [], timetables: {} };
  let dataGovUsed = false;

  if (!offline) {
    try {
      wiki = await fetchWikidataStations(fetchImpl);
      outcomes.wikidata = wiki.length ? 'ok' : 'empty';
      if (wiki.length) used.add('wikidata');
    } catch (err) {
      outcomes.wikidata = `fail: ${String(err.message || err).slice(0, 160)}`;
    }
    try {
      osm = await fetchOsmStations(fetchImpl);
      outcomes.osm = osm.length ? 'ok' : 'empty';
      if (osm.length) used.add('osm');
    } catch (err) {
      outcomes.osm = `fail: ${String(err.message || err).slice(0, 160)}`;
    }
    try {
      kmrl = await fetchKmrl(fetchImpl);
      outcomes['kmrl-gtfs'] = kmrl.stations.length ? 'ok' : 'empty';
      if (kmrl.stations.length) used.add('kmrl-gtfs');
    } catch (err) {
      outcomes['kmrl-gtfs'] = `fail: ${String(err.message || err).slice(0, 160)}`;
    }
    try {
      const dm = await fetchDataMeet(fetchImpl);
      dmStations = parseDataMeetStations(dm.stations);
      outcomes.datameet = dmStations.length ? 'ok' : 'empty';
      if (dmStations.length) used.add('datameet');
      dmNetwork = parseDataMeetNetwork({
        trains: dm.trains,
        schedules: dm.schedules,
        stations: mergeStations([dmStations, osm, wiki, kmrl.stations]).filter(keepPublishedStation)
      });
    } catch (err) {
      outcomes.datameet = `fail: ${String(err.message || err).slice(0, 160)}`;
    }
    if (env.DATA_GOV_IN_API_KEY) {
      try {
        const gov = await fetchDataGovIn(fetchImpl, env.DATA_GOV_IN_API_KEY);
        outcomes['data-gov-in'] = gov ? 'ok' : 'empty';
        if (gov) {
          used.add('data-gov-in');
          dataGovUsed = true;
        }
        notes.push('data.gov.in fetch succeeded; IRCTC/NTES were not used. Timetable rows from data.gov.in are optional enrichment and may be historical.');
      } catch (err) {
        outcomes['data-gov-in'] = `fail: ${String(err.message || err).slice(0, 160)}`;
      }
    } else {
      outcomes['data-gov-in'] = 'skipped-no-key';
    }
  } else {
    outcomes.wikidata = 'skipped-offline';
    outcomes.osm = 'skipped-offline';
    outcomes['kmrl-gtfs'] = 'skipped-offline';
    outcomes.datameet = 'skipped-offline';
    outcomes['data-gov-in'] = 'skipped-offline';
  }

  let stations = mergeStations([wiki, osm, kmrl.stations, dmStations]).filter(keepPublishedStation);
  let routes = [...(dmNetwork.routes || []), ...(kmrl.routes || [])];
  let timetables = { ...(dmNetwork.timetables || {}), ...(kmrl.timetables || {}) };

  const liveStations = stations.length;
  if (!liveStations) {
    if (published.stations?.length && mode === 'refresh') {
      stations = published.stations;
      routes = published.routes;
      timetables = published.timetables;
      notes.push('Live fetch produced no stations; kept previous published snapshot.');
    } else if (seed.stations?.length) {
      stations = seed.stations;
      routes = seed.routes;
      timetables = seed.timetables;
      used.add('seed');
      outcomes.seed = 'used';
      notes.push('Live fetch failed or offline; published snapshot built from curated seed.');
    }
  } else {
    if (mode === 'refresh' && published.stations?.length) {
      stations = mergeStations([published.stations, stations]).filter(keepPublishedStation);
      if (!routes.length && published.routes?.length) {
        routes = published.routes;
        timetables = published.timetables;
        notes.push('Refresh kept previous routes/timetables because live route sources failed.');
      }
    }
    if (!routes.length && seed.routes?.length) {
      routes = seed.routes;
      timetables = { ...seed.timetables, ...timetables };
      used.add('seed');
      outcomes.seed = 'routes-fallback';
      notes.push('Route sources failed; merged seed routes/timetables.');
    }
  }

  if (!stations.length) throw new Error('No stations available from live sources, previous snapshot, or seed');

  const stationCodes = new Set(stations.map(s => s.code));
  routes = routes.map(route => ({
    ...route,
    stops: route.stops.filter((code, idx) => idx === 0 || idx === route.stops.length - 1 || stationCodes.has(code) || KEY_BORDER_CODES.has(code))
  })).filter(route => route.stops.length >= 2);
  const keptNumbers = new Set(routes.map(r => r.number));
  timetables = Object.fromEntries(Object.entries(timetables).filter(([num]) => keptNumbers.has(num)).map(([num, rows]) => [
    num,
    rows.filter((row, idx) => idx === 0 || idx === rows.length - 1 || stationCodes.has(row[0]) || KEY_BORDER_CODES.has(row[0]))
  ]));

  const capped = capPayload(stations, routes, timetables);
  stations = capped.stations;
  routes = capped.routes;
  timetables = capped.timetables;
  if (capped.capped) notes.push('Payload capped to stay within the public size budget.');

  if (![...used].length) used.add('seed');
  const counts = {
    stations: stations.length,
    routes: routes.length,
    timetableStops: Object.values(timetables).reduce((n, rows) => n + rows.length, 0)
  };
  const kmrlFeedInfo = kmrl.feedInfo || published.meta?.timetableVintage?.kochiMetro || seed.meta?.timetableVintage?.kochiMetro || null;
  const timetableVintage = buildTimetableVintage({
    usedIds: used,
    kmrlFeedInfo: kmrl.feedInfo || (kmrlFeedInfo && typeof kmrlFeedInfo === 'object' ? {
      year: kmrlFeedInfo.year,
      start: kmrlFeedInfo.start || null,
      end: kmrlFeedInfo.end || null,
      version: kmrlFeedInfo.version || null
    } : null),
    dataGovUsed
  });
  // Always fill missing vintage from seed/previous/defaults so the UI can show a year.
  const priorVintage = published.meta?.timetableVintage || seed.meta?.timetableVintage || {};
  if (!timetableVintage.indianRailways && priorVintage.indianRailways) timetableVintage.indianRailways = priorVintage.indianRailways;
  if (!timetableVintage.kochiMetro && priorVintage.kochiMetro) timetableVintage.kochiMetro = priorVintage.kochiMetro;
  if (!timetableVintage.indianRailways && routes.some(r => r.type !== 'metro')) {
    timetableVintage.indianRailways = {
      year: 2016,
      source: 'datameet',
      license: 'CC0',
      label: '2016 DataMeet CC0 community snapshot (not today’s IR timetable)'
    };
  }
  if (!timetableVintage.kochiMetro && routes.some(r => r.type === 'metro')) {
    timetableVintage.kochiMetro = {
      year: 2025,
      source: 'kmrl-gtfs',
      license: 'KMRL open data',
      start: '2024-08-12',
      end: '2025-12-31',
      version: '1.0',
      label: 'KMRL open GTFS (service through 2025-12-31, feed_version 1.0)'
    };
  }
  const irYear = timetableVintage.indianRailways?.year;
  const metroLabel = timetableVintage.kochiMetro?.label || 'KMRL open GTFS';
  const meta = {
    region: 'Kerala + trains serving Kerala',
    generatedAt: attemptedAt,
    mode,
    sources: sourceList([...used]),
    timetableVintage,
    rejectedUnlicensed: {
      id: REJECTED_UNLICENSED_GTFS.id,
      reason: REJECTED_UNLICENSED_GTFS.reason,
      feedVersionSeen: REJECTED_UNLICENSED_GTFS.feedVersionSeen,
      mobilityDatabase: REJECTED_UNLICENSED_GTFS.mobilityDatabase
    },
    counts,
    notes: [
      'Static snapshot. Not live running status. Public sources only. IRCTC/NTES are not scraped.',
      irYear ? `Indian Railways published stop times are from ${irYear} (clearly licensed open data only).` : null,
      `Kochi Metro: ${metroLabel}.`,
      'A newer community IR GTFS (Neo2308 / Mobility Database mdb-2867, feed_version ~2026-08-30) was evaluated and not used because it has no stated open license.'
    ].filter(Boolean).join(' ')
  };
  const okLive = ['wikidata', 'osm', 'kmrl-gtfs', 'datameet'].some(id => outcomes[id] === 'ok');
  const status = {
    attemptedAt,
    ok: true,
    mode,
    offline,
    fallback: used.has('seed') && !okLive,
    outcomes,
    counts,
    notes: notes.join(' ') || 'Import completed from open sources.'
  };

  validateSnapshot({ meta, stations, routes, timetables, status });

  const payload = {
    'meta.json': JSON.stringify(meta, null, 2) + '\n',
    'stations.json': JSON.stringify(stations) + '\n',
    'routes.json': JSON.stringify(routes) + '\n',
    'timetables.json': JSON.stringify(timetables) + '\n',
    'status.json': JSON.stringify(status, null, 2) + '\n'
  };
  const publicBytes = snapshotBytes({
    meta: payload['meta.json'],
    stations: payload['stations.json'],
    routes: payload['routes.json'],
    timetables: payload['timetables.json']
  });
  if (publicBytes > MAX_PUBLIC_BYTES) {
    throw new Error(`Published train JSON is ${publicBytes} bytes; cap is ${MAX_PUBLIC_BYTES}`);
  }

  for (const dir of publishedPaths(root)) {
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(payload)) {
      const file = path.join(dir, name);
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, file);
    }
  }

  if (args.writeSeed) {
    const seedDir = path.join(root, 'data/trains/seed');
    fs.mkdirSync(seedDir, { recursive: true });
    writeJson(path.join(seedDir, 'stations.json'), stations.slice(0, 80));
    writeJson(path.join(seedDir, 'routes.json'), routes.filter(r => r.type === 'metro').concat(routes.filter(r => r.type !== 'metro').slice(0, 8)));
    const seedRoutes = readJson(path.join(seedDir, 'routes.json'), []);
    const seedTt = {};
    for (const r of seedRoutes) if (timetables[r.number]) seedTt[r.number] = timetables[r.number];
    writeJson(path.join(seedDir, 'timetables.json'), seedTt);
    writeJson(path.join(seedDir, 'meta.json'), {
      note: 'Small openly attributable fallback sample for offline/CI. Not the full published snapshot.',
      sources: meta.sources,
      counts: { stations: Math.min(80, stations.length), routes: seedRoutes.length }
    }, true);
  }

  log.log(`Train import ${mode}: ${counts.stations} stations, ${counts.routes} routes, ${counts.timetableStops} timetable stops, ${publicBytes} bytes.`);
  log.log(`Sources: ${[...used].join(', ') || 'none'}. Outcomes: ${JSON.stringify(outcomes)}`);
  return { meta, stations, routes, timetables, status, publicBytes, outcomes };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runImport().catch(err => {
    console.error(`Train import failed: ${err.message || err}`);
    process.exitCode = 1;
  });
}
