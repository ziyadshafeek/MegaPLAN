// Kerala geographic coverage: every mapped shop/POI, district shards, search helpers.
import fs from 'node:fs';
import path from 'node:path';
import { FREE_TIER_CAPS, writeJsonGz, MAX_FILE_BYTES } from './data-budget.mjs';

export const KERALA_BBOX = { latMin: 8.18, latMax: 12.83, lngMin: 74.86, lngMax: 77.59 };

export const KERALA_DISTRICTS = [
  { slug: 'thiruvananthapuram', name: 'Thiruvananthapuram', lat: 8.5241, lng: 76.9366, priority: 1 },
  { slug: 'kollam', name: 'Kollam', lat: 8.8932, lng: 76.6141, priority: 2 },
  { slug: 'pathanamthitta', name: 'Pathanamthitta', lat: 9.2648, lng: 76.7870, priority: 3 },
  { slug: 'alappuzha', name: 'Alappuzha', lat: 9.4981, lng: 76.3388, priority: 3 },
  { slug: 'kottayam', name: 'Kottayam', lat: 9.5916, lng: 76.5222, priority: 4 },
  { slug: 'idukki', name: 'Idukki', lat: 9.9189, lng: 77.1025, priority: 4 },
  { slug: 'ernakulam', name: 'Ernakulam', lat: 9.9816, lng: 76.2999, priority: 4 },
  { slug: 'thrissur', name: 'Thrissur', lat: 10.5276, lng: 76.2144, priority: 5 },
  { slug: 'palakkad', name: 'Palakkad', lat: 10.7867, lng: 76.6548, priority: 5 },
  { slug: 'malappuram', name: 'Malappuram', lat: 11.0410, lng: 76.0830, priority: 6 },
  { slug: 'kozhikode', name: 'Kozhikode', lat: 11.2588, lng: 75.7804, priority: 6 },
  { slug: 'wayanad', name: 'Wayanad', lat: 11.6854, lng: 76.1310, priority: 7 },
  { slug: 'kannur', name: 'Kannur', lat: 11.8745, lng: 75.3704, priority: 7 },
  { slug: 'kasaragod', name: 'Kasaragod', lat: 12.4996, lng: 74.9869, priority: 8 }
];

// Primary OSM key used to classify a POI. Order matters for compactPlace.
export const KIND_KEYS = [
  'shop', 'amenity', 'office', 'tourism', 'healthcare', 'craft', 'leisure',
  'historic', 'emergency', 'public_transport', 'railway', 'highway', 'aeroway', 'building'
];

export const OSMIUM_TAG_FILTERS = [
  'nwr/shop', 'nwr/amenity', 'nwr/office', 'nwr/tourism', 'nwr/healthcare', 'nwr/craft',
  'nwr/leisure', 'nwr/historic', 'nwr/emergency', 'nwr/public_transport',
  'nwr/railway=station,halt,tram_stop,subway_entrance',
  'nwr/highway=bus_stop,bus_station,platform',
  'nwr/aeroway=aerodrome,terminal,helipad',
  'nwr/building=school,university,college,kindergarten,hospital,clinic,temple,church,mosque,retail,commercial,office,public'
];

export const MAX_PLACES_PER_SHARD = FREE_TIER_CAPS.placesPerShard;
export const MAX_DISTRICT_BYTES = MAX_FILE_BYTES;
export const MAX_DISTRICTS_PER_RUN = 2;
export const BULK_DISTRICTS_PER_RUN = 14;
export const GEOFABRIK_SOUTHERN_ZONE =
  'https://download.geofabrik.de/asia/india/southern-zone/southern-zone-latest.osm.pbf';
/** OpenStreetMap.fr Kerala extract (ODbL) — same .osm.pbf format osmium expects. */
export const OSM_FR_KERALA =
  'https://download.openstreetmap.fr/extracts/asia/india/kerala-latest.osm.pbf';
/** Primary Geofabrik southern-zone, then Kerala-only OSM.fr fallback if Geofabrik stays down. */
export const OSM_EXTRACT_URLS = [GEOFABRIK_SOUTHERN_ZONE, OSM_FR_KERALA];

const TRANSPORT_TYPES = new Set(['bus_stop', 'bus_station', 'platform', 'station', 'halt', 'tram_stop', 'subway_entrance', 'aerodrome', 'terminal', 'helipad', 'stop_position', 'platform']);
const WORSHIP_BUILDINGS = new Set(['temple', 'church', 'mosque', 'chapel', 'gurdwara', 'synagogue']);
const EDUCATION_TYPES = new Set(['school', 'university', 'college', 'kindergarten', 'library', 'college']);
const HEALTH_TYPES = new Set(['hospital', 'clinic', 'doctors', 'dentist', 'pharmacy', 'veterinary']);

export function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function inKerala(lat, lng, bbox = KERALA_BBOX) {
  return lat >= bbox.latMin && lat <= bbox.latMax && lng >= bbox.lngMin && lng <= bbox.lngMax;
}

export function assignDistrict(lat, lng, districts = KERALA_DISTRICTS) {
  if (!inKerala(lat, lng)) return null;
  let best = null;
  let bestD = Infinity;
  for (const d of districts) {
    const dist = haversineKm(lat, lng, d.lat, d.lng);
    if (dist < bestD) {
      bestD = dist;
      best = d;
    }
  }
  return best;
}

export function geometryCenter(geometry) {
  if (!geometry || !geometry.coordinates) return null;
  const { type, coordinates: c } = geometry;
  if (type === 'Point' && Array.isArray(c) && c.length >= 2) return { lng: Number(c[0]), lat: Number(c[1]) };
  let ring = null;
  if (type === 'LineString') ring = c;
  else if (type === 'Polygon') ring = c[0];
  else if (type === 'MultiPolygon') ring = c[0]?.[0];
  if (!Array.isArray(ring) || !ring.length) return null;
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (const pt of ring) {
    if (!Array.isArray(pt) || pt.length < 2) continue;
    sx += Number(pt[0]);
    sy += Number(pt[1]);
    n++;
  }
  if (!n) return null;
  return { lng: sx / n, lat: sy / n };
}

function pickKind(props) {
  for (const key of KIND_KEYS) {
    const value = props[key];
    if (!value) continue;
    if (key === 'highway' && !TRANSPORT_TYPES.has(String(value))) continue;
    if (key === 'railway' && !TRANSPORT_TYPES.has(String(value))) continue;
    if (key === 'aeroway' && !TRANSPORT_TYPES.has(String(value))) continue;
    if (key === 'building') {
      const b = String(value);
      if (!(WORSHIP_BUILDINGS.has(b) || EDUCATION_TYPES.has(b) || HEALTH_TYPES.has(b) || ['retail', 'commercial', 'office', 'public'].includes(b))) continue;
    }
    return { kindKey: key, kind: String(value) };
  }
  return null;
}

function displayName(props, kindKey, kind) {
  const named = String(props.name || props['name:en'] || props['name:ml'] || props.brand || props.operator || '').trim();
  if (named) return named.slice(0, 160);
  return `Unnamed ${kindKey}=${kind}`.slice(0, 160);
}

function addressLine(props) {
  const parts = [
    props['addr:housenumber'],
    props['addr:street'] || props['addr:road'],
    props['addr:place'] || props['addr:suburb'] || props['addr:neighbourhood'],
    props['addr:city'] || props['addr:town'] || props['addr:village'],
    props['addr:postcode']
  ].map(x => String(x || '').trim()).filter(Boolean);
  return parts.length ? parts.join(', ').slice(0, 220) : null;
}

export function compactPlace(feature, now = new Date().toISOString()) {
  const props = feature?.properties || {};
  const center = geometryCenter(feature?.geometry);
  if (!center || !Number.isFinite(center.lat) || !Number.isFinite(center.lng)) return null;
  if (!inKerala(center.lat, center.lng)) return null;
  const picked = pickKind(props);
  if (!picked) return null;
  const { kindKey, kind } = picked;
  const name = displayName(props, kindKey, kind);
  const osmId = props['@id'] || props.id || null;
  const id = osmId
    ? String(osmId).replace(/^https?:\/\/www\.openstreetmap\.org\//, '')
    : `${kindKey}/${center.lng.toFixed(5)},${center.lat.toFixed(5)}`;

  const place = {
    id,
    name,
    kind: kindKey,
    type: kind.slice(0, 80),
    category: `${kindKey}:${kind}`.slice(0, 100),
    lat: Math.round(center.lat * 1e6) / 1e6,
    lng: Math.round(center.lng * 1e6) / 1e6,
    indexedAt: now
  };

  const nameMl = props['name:ml'];
  if (nameMl) place.nameMl = String(nameMl).slice(0, 160);
  const nameEn = props['name:en'];
  if (nameEn && nameEn !== name) place.nameEn = String(nameEn).slice(0, 160);

  const address = addressLine(props);
  if (address) place.address = address;
  const road = props['addr:street'] || props['addr:road'];
  if (road) place.road = String(road).slice(0, 120);

  const phone = props.phone || props['contact:phone'] || props['contact:mobile'];
  if (phone) place.phone = String(phone).slice(0, 80);
  const website = props.website || props['contact:website'] || props['contact:facebook'];
  if (website && /^https?:\/\//i.test(website)) place.website = String(website).slice(0, 220);
  const opening = props.opening_hours;
  if (opening) place.hours = String(opening).slice(0, 160);

  if (props.brand) place.brand = String(props.brand).slice(0, 100);
  if (props.operator) place.operator = String(props.operator).slice(0, 100);
  if (props.cuisine) place.cuisine = String(props.cuisine).slice(0, 100);
  if (props.religion) place.religion = String(props.religion).slice(0, 60);
  if (props.denomination) place.denomination = String(props.denomination).slice(0, 60);
  if (props.wheelchair) place.wheelchair = String(props.wheelchair).slice(0, 20);

  return place;
}

export function searchTokens(place) {
  const raw = [
    place.name, place.nameMl, place.nameEn, place.brand, place.operator,
    place.type, place.kind, place.category, place.address, place.road, place.cuisine, place.religion
  ].filter(Boolean).join(' ').toLowerCase();
  return [...new Set(raw.split(/[^a-z0-9\u0d00-\u0d7f]+/i).filter(t => t.length >= 2))].slice(0, FREE_TIER_CAPS.searchTokensPerItem);
}

export function shardPlaces(places, maxPerShard = MAX_PLACES_PER_SHARD) {
  const shards = [];
  for (let i = 0; i < places.length; i += maxPerShard) shards.push(places.slice(i, i + maxPerShard));
  return shards.length ? shards : [[]];
}

export function defaultProgress() {
  return {
    version: 2,
    scope: 'Kerala, India',
    strategy: 'geofabrik-southern-zone-bulk',
    extractUrl: GEOFABRIK_SOUTHERN_ZONE,
    extractEtag: null,
    extractDownloadedAt: null,
    nextDistrictIndex: 0,
    completedDistricts: [],
    failedDistricts: [],
    startedAt: null,
    lastSuccessAt: null,
    targetDays: 1,
    mode: 'bulk-first-run',
    note: 'After merge, run workflow “Kerala encyclopedia bulk harvest”. It imports every district in one job; a lighter weekly refresh follows.'
  };
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, object) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(object, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

export function writeCompactJson(file, object) {
  // Auto-gzip large shards so Vercel Hobby (100MB static upload) stays free.
  return writeJsonGz(file, object, { pretty: false });
}

export function coveragePlanDocument(now = new Date().toISOString()) {
  return {
    version: 2,
    scope: {
      region: 'Kerala, India',
      reason: 'Owner goal: Kerala encyclopedia with every mapped shop and POI. India-wide remains deferred.',
      bbox: KERALA_BBOX,
      districts: KERALA_DISTRICTS.length,
      poiKinds: KIND_KEYS
    },
    timeline: {
      targetDays: 1,
      firstRun: 'workflow_dispatch bulk harvest publishes all 14 districts in one GitHub Actions job',
      refresh: 'Weekly light Geofabrik ETag refresh + encyclopedia refresh',
      startedHint: now
    },
    method: {
      primary: 'Geofabrik southern-zone PBF → osmium Kerala extract → full shop/amenity/office/tourism/healthcare/education/transport/worship filter → compact district shards + search stubs',
      encyclopedia: 'Wikidata entities + English Wikipedia extracts for districts, towns, landmarks, temples, rivers, institutions',
      notUsed: 'Flipkart/Amazon/Spotify/YouTube media scraping'
    },
    storage: {
      places: 'data/map-directory/districts/{slug}/part-NNN.json',
      search: 'data/map-directory/search/{slug}.json',
      encyclopedia: 'data/kerala-encyclopedia/{kind}/part-NNN.json',
      pbfCache: '.cache/osm/ (never committed)'
    },
    license: {
      osm: 'ODbL-1.0 © OpenStreetMap contributors via Geofabrik',
      wikidata: 'CC0-1.0',
      wikipedia: 'CC BY-SA (text extracts; link to article)'
    }
  };
}
