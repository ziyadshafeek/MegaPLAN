// Compact Malayalam / Indian music metadata importer.
// Sources: public MusicBrainz JSON dumps (default) + Wikidata SPARQL.
// Metadata only — never audio, never invented rows. CC0 core fields only.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { isTransientNetworkError, preferIpv4 } from './http-retry.mjs';
import {
  DEFAULT_DUMP_ENTITIES,
  REFRESH_DUMP_ENTITIES,
  importPublicMusicBrainzDumps,
  importMusicBrainzDumpArchive
} from './musicbrainz-dump.mjs';

export const USER_AGENT = 'MegaPLAN/1.1 (https://mega-plan.vercel.app/)';
export const WIKIDATA_SPARQL = 'https://query.wikidata.org/sparql';
export const CAPS = {
  maxRecords: 50000,
  maxShards: 80,
  maxShardBytes: 15 * 1024 * 1024,
  recordsPerShard: 400,
  sampleTracks: 200,
  queryLimitBulk: 600,
  queryLimitRefresh: 200
};

const MB_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WD_QID = /Q[1-9]\d*/;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Prefer English labels so language chips stay machine-filterable; keep ml as fallback.
const LABEL = 'SERVICE wikibase:label { bd:serviceParam wikibase:language "en,ml,hi,ta,te,bn,kn,mr,pa,gu,ur". }';
const NATIVE_LANG = {
  'മലയാളം': 'malayalam', malayalam: 'malayalam',
  'ഹിന്ദി': 'hindi', hindi: 'hindi', हिन्दी: 'hindi',
  'തമിഴ്': 'tamil', tamil: 'tamil', தமிழ்: 'tamil',
  'തെലുഗു': 'telugu', telugu: 'telugu', తెలుగు: 'telugu',
  'കന്നഡ': 'kannada', kannada: 'kannada', ಕನ್ನಡ: 'kannada',
  'ബംഗാളി': 'bengali', bengali: 'bengali', bangla: 'bengali', বাংলা: 'bengali',
  'മറാഠി': 'marathi', marathi: 'marathi', मराठी: 'marathi',
  'പഞ്ചാബി ഭാഷ': 'punjabi', 'പഞ്ചാബി': 'punjabi', punjabi: 'punjabi', ਪੰਜਾਬੀ: 'punjabi',
  'ഗുജറാത്തി': 'gujarati', gujarati: 'gujarati', ગુજરાતી: 'gujarati',
  'ഉർദു': 'urdu', urdu: 'urdu', اردو: 'urdu',
  'ഒഡിയ': 'odia', odia: 'odia', oriya: 'odia',
  'ആസ്സാമീസ്': 'assamese', assamese: 'assamese',
  'സംസ്കൃതം': 'sanskrit', sanskrit: 'sanskrit',
  indian: 'indian', english: 'english', 'ഇംഗ്ലീഷ്': 'english'
};

// Malayalam Q36236; India Q668; Kerala Q1186.
// Languages: Hindi Q1568, Tamil Q5885, Telugu Q8097, Bengali Q9610,
// Kannada Q33673, Marathi Q1571, Punjabi Q58635, Gujarati Q5137, Urdu Q1617.
export const WIKIDATA_QUERIES = [
  {
    name: 'malayalam-singers',
    group: 'ml',
    language: 'malayalam',
    role: 'singer',
    refresh: true,
    sparql: `SELECT DISTINCT ?item ?itemLabel ?mbArtist ?role WHERE {
  VALUES ?occ { wd:Q177220 wd:Q486748 wd:Q753110 }
  ?item wdt:P106 ?occ .
  { ?item wdt:P103 wd:Q36236 } UNION { ?item wdt:P1412 wd:Q36236 } UNION { ?item wdt:P27 wd:Q668 . ?item wdt:P19/wdt:P131* wd:Q1186 }
  OPTIONAL { ?item wdt:P434 ?mbArtist }
  BIND("singer" AS ?role)
  ${LABEL}
} LIMIT ${CAPS.queryLimitBulk}`
  },
  {
    name: 'malayalam-composers',
    group: 'ml',
    language: 'malayalam',
    role: 'composer',
    refresh: true,
    sparql: `SELECT DISTINCT ?item ?itemLabel ?mbArtist ?role WHERE {
  VALUES ?occ { wd:Q36834 wd:Q753110 }
  ?item wdt:P106 ?occ .
  { ?item wdt:P103 wd:Q36236 } UNION { ?item wdt:P1412 wd:Q36236 } UNION { ?item wdt:P27 wd:Q668 . ?item wdt:P19/wdt:P131* wd:Q1186 }
  OPTIONAL { ?item wdt:P434 ?mbArtist }
  BIND("composer" AS ?role)
  ${LABEL}
} LIMIT ${CAPS.queryLimitBulk}`
  },
  {
    name: 'malayalam-songs',
    group: 'ml',
    language: 'malayalam',
    role: 'song',
    refresh: true,
    sparql: `SELECT DISTINCT ?item ?itemLabel ?mbWork ?mbRecording ?artistLabel ?albumLabel ?role WHERE {
  ?item wdt:P407 wd:Q36236 .
  { ?item wdt:P31 wd:Q7366 } UNION { ?item wdt:P31 wd:Q2188189 }
  OPTIONAL { ?item wdt:P435 ?mbWork }
  OPTIONAL { ?item wdt:P4404 ?mbRecording }
  OPTIONAL { ?item wdt:P175 ?artist }
  OPTIONAL { ?item wdt:P361 ?album }
  BIND("song" AS ?role)
  ${LABEL}
} LIMIT ${CAPS.queryLimitBulk}`
  },
  {
    name: 'malayalam-soundtracks',
    group: 'ml',
    language: 'malayalam',
    role: 'soundtrack',
    refresh: false,
    sparql: `SELECT DISTINCT ?item ?itemLabel ?album ?albumLabel ?mbRelease ?role WHERE {
  ?item wdt:P31 wd:Q11424 .
  ?item wdt:P364 wd:Q36236 .
  OPTIONAL { ?item wdt:P495 wd:Q668 }
  OPTIONAL { ?item wdt:P406 ?album }
  OPTIONAL { ?album wdt:P436 ?mbRelease }
  BIND("soundtrack" AS ?role)
  ${LABEL}
} LIMIT ${CAPS.queryLimitBulk}`
  },
  {
    name: 'indian-singers',
    group: 'in',
    language: 'indian',
    role: 'singer',
    refresh: true,
    sparql: `SELECT DISTINCT ?item ?itemLabel ?mbArtist ?langLabel ?role WHERE {
  VALUES ?occ { wd:Q177220 wd:Q486748 }
  ?item wdt:P106 ?occ .
  ?item wdt:P27 wd:Q668 .
  OPTIONAL { ?item wdt:P434 ?mbArtist }
  OPTIONAL { ?item wdt:P1412 ?lang }
  BIND("singer" AS ?role)
  ${LABEL}
} LIMIT ${CAPS.queryLimitBulk}`
  },
  {
    name: 'indian-composers',
    group: 'in',
    language: 'indian',
    role: 'composer',
    refresh: false,
    sparql: `SELECT DISTINCT ?item ?itemLabel ?mbArtist ?langLabel ?role WHERE {
  VALUES ?occ { wd:Q36834 wd:Q24229398 }
  ?item wdt:P106 ?occ .
  ?item wdt:P27 wd:Q668 .
  OPTIONAL { ?item wdt:P434 ?mbArtist }
  OPTIONAL { ?item wdt:P1412 ?lang }
  BIND("composer" AS ?role)
  ${LABEL}
} LIMIT ${CAPS.queryLimitBulk}`
  },
  {
    name: 'indian-songs',
    group: 'in',
    language: 'indian',
    role: 'song',
    refresh: true,
    sparql: `SELECT DISTINCT ?item ?itemLabel ?mbWork ?mbRecording ?artistLabel ?albumLabel ?langLabel ?role WHERE {
  VALUES ?lang { wd:Q1568 wd:Q5885 wd:Q8097 wd:Q9610 wd:Q33673 wd:Q1571 wd:Q58635 wd:Q5137 wd:Q1617 }
  ?item wdt:P407 ?lang .
  { ?item wdt:P31 wd:Q7366 } UNION { ?item wdt:P31 wd:Q2188189 }
  OPTIONAL { ?item wdt:P435 ?mbWork }
  OPTIONAL { ?item wdt:P4404 ?mbRecording }
  OPTIONAL { ?item wdt:P175 ?artist }
  OPTIONAL { ?item wdt:P361 ?album }
  BIND("song" AS ?role)
  ${LABEL}
} LIMIT ${CAPS.queryLimitBulk}`
  },
  {
    name: 'indian-soundtracks',
    group: 'in',
    language: 'indian',
    role: 'soundtrack',
    refresh: false,
    sparql: `SELECT DISTINCT ?item ?itemLabel ?album ?albumLabel ?mbRelease ?langLabel ?role WHERE {
  ?item wdt:P31 wd:Q11424 .
  ?item wdt:P495 wd:Q668 .
  VALUES ?lang { wd:Q1568 wd:Q5885 wd:Q8097 wd:Q9610 wd:Q33673 wd:Q1571 wd:Q36236 }
  OPTIONAL { ?item wdt:P364 ?lang }
  OPTIONAL { ?item wdt:P406 ?album }
  OPTIONAL { ?album wdt:P436 ?mbRelease }
  BIND("soundtrack" AS ?role)
  ${LABEL}
} LIMIT ${CAPS.queryLimitBulk}`
  }
];

const TEXT_KEYWORDS = [
  'malayalam', 'hindi', 'tamil', 'telugu', 'bengali', 'kannada', 'india', 'indian',
  'bollywood', 'mollywood', 'kollywood', 'tollywood', 'indian classical', 'carnatic',
  'hindustani', 'marathi', 'punjabi', 'gujarati', 'urdu', 'odia', 'oriya', 'assamese',
  'kerala', 'karnataka', 'kolkata', 'chennai', 'kochi', 'thiruvananthapuram', 'trivandrum'
];
const ISO_LANG = new Set([
  'mal', 'ml', 'hin', 'hi', 'tam', 'ta', 'tel', 'te', 'ben', 'bn', 'kan', 'kn',
  'mar', 'mr', 'pan', 'pa', 'guj', 'gu', 'urd', 'ur', 'ori', 'or', 'asm', 'as', 'san', 'sa'
]);
const LANG_FROM_ISO = {
  mal: 'malayalam', ml: 'malayalam', hin: 'hindi', hi: 'hindi', tam: 'tamil', ta: 'tamil',
  tel: 'telugu', te: 'telugu', ben: 'bengali', bn: 'bengali', kan: 'kannada', kn: 'kannada',
  mar: 'marathi', mr: 'marathi', pan: 'punjabi', pa: 'punjabi', guj: 'gujarati', gu: 'gujarati',
  urd: 'urdu', ur: 'urdu', ori: 'odia', or: 'odia', asm: 'assamese', as: 'assamese'
};

const readJSON = (p, fallback) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } };

function atomicWrite(filename, text) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const tmp = filename + `.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, filename);
}

function prettyJSON(object) { return JSON.stringify(object, null, 2) + '\n'; }
function compactJSON(object) { return JSON.stringify(object); }

function qidFrom(value) {
  const m = String(value || '').match(WD_QID);
  return m ? m[0] : '';
}

function uuidFrom(value) {
  const s = String(value || '').trim();
  return MB_UUID.test(s) ? s.toLowerCase() : '';
}

function bindingValue(binding, keys) {
  for (const key of keys) {
    const cell = binding?.[key];
    if (cell && cell.value != null && String(cell.value).trim()) return String(cell.value).trim();
  }
  return '';
}

function clip(value, n = 180) { return String(value || '').replace(/\s+/g, ' ').trim().slice(0, n); }

function mbUrl(kind, id) {
  if (!id) return '';
  const pathKind = kind === 'artist' ? 'artist' : kind === 'work' ? 'work' : kind === 'release-group' ? 'release-group' : 'recording';
  return `https://musicbrainz.org/${pathKind}/${id}`;
}

export function parseWikidataBindings(bindings, { now = new Date().toISOString(), language = '', role = '', group = '' } = {}) {
  const rows = Array.isArray(bindings) ? bindings : (bindings?.results?.bindings || []);
  const out = [];
  for (const binding of rows) {
    if (!binding || typeof binding !== 'object') continue;
    const itemUri = bindingValue(binding, ['item', 'person', 'song', 'work', 'film', 'recording', 'album']);
    const qid = qidFrom(itemUri);
    const name = clip(bindingValue(binding, ['itemLabel', 'personLabel', 'songLabel', 'workLabel', 'filmLabel', 'name', 'albumLabel']));
    if (!name || name === qid) continue;
    const mbArtist = uuidFrom(bindingValue(binding, ['mbArtist', 'mbartist']));
    const mbWork = uuidFrom(bindingValue(binding, ['mbWork', 'mbwork']));
    const mbRecording = uuidFrom(bindingValue(binding, ['mbRecording', 'mbrecording']));
    const mbRelease = uuidFrom(bindingValue(binding, ['mbRelease', 'mbReleaseGroup', 'mbrelease']));
    const mbId = mbRecording || mbWork || mbRelease || mbArtist;
    const mbKind = mbRecording ? 'recording' : mbWork ? 'work' : mbRelease ? 'release-group' : mbArtist ? 'artist' : '';
    if (!mbId && !qid) continue;
    const rawLang = clip(bindingValue(binding, ['langLabel', 'languageLabel', 'language']), 40);
    const fallback = language || (group === 'ml' ? 'malayalam' : 'indian');
    const lang = normalizeLanguage(rawLang, fallback);
    const recRole = clip(bindingValue(binding, ['role']) || role, 40).toLowerCase();
    const artists = clip(bindingValue(binding, ['artistLabel', 'performerLabel', 'singerLabel', 'artists']))
      || (recRole === 'singer' || recRole === 'composer' || recRole === 'musician' ? name : '');
    const album = clip(bindingValue(binding, ['albumLabel', 'album']));
    const musicbrainzUrl = mbUrl(mbKind, mbId);
    const wikidataUrl = qid ? `https://www.wikidata.org/wiki/${qid}` : '';
    const record = {
      id: mbId || `wd:${qid}`,
      name,
      artists,
      album,
      language: lang,
      role: recRole,
      external_url: musicbrainzUrl || wikidataUrl,
      musicbrainzUrl,
      wikidataUrl,
      source: mbId ? 'Wikidata CC0 / MusicBrainz CC0' : 'Wikidata CC0',
      license: 'CC0',
      indexedAt: now
    };
    out.push(record);
  }
  return out;
}

function retryWaitMs(header, attempt, clock) {
  const seconds = header && /^\d+$/.test(String(header).trim()) ? Number(String(header).trim()) : null;
  const date = seconds === null && header ? Date.parse(header) : NaN;
  const requested = seconds !== null ? seconds * 1000 : Number.isFinite(date) ? date - clock() : 0;
  return Math.max(10000 * (attempt + 1), requested);
}

export async function fetchWikidata(query, { fetchImpl = fetch, delay = sleep, clock = Date.now, timeout = 25000 } = {}) {
  if (!String(query || '').trim()) throw Error('Wikidata SPARQL query is empty');
  preferIpv4();
  const body = `query=${encodeURIComponent(query)}`;
  let last = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetchImpl(WIKIDATA_SPARQL, {
        method: 'POST',
        headers: {
          Accept: 'application/sparql-results+json',
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': USER_AGENT
        },
        body,
        signal: AbortSignal.timeout(timeout)
      });
      if (response.ok) {
        const json = await response.json();
        if (!Array.isArray(json?.results?.bindings)) throw Error('Wikidata response missing results.bindings');
        return json;
      }
      const retryable = [429, 500, 502, 503, 504].includes(response.status);
      const header = response.headers?.get?.('retry-after');
      await response.body?.cancel?.();
      last = Error(`Wikidata HTTP ${response.status}`);
      if (!retryable || attempt === 3) throw last;
      const wait = retryWaitMs(header, attempt, clock);
      if (wait > 60000) throw Error(`Wikidata HTTP ${response.status}: Retry-After exceeds bounded retry budget; try a later run`);
      await delay(wait);
    } catch (error) {
      last = error;
      if (/Wikidata HTTP \d+/.test(String(error.message || '')) && !/HTTP (429|5\d\d)/.test(error.message)) throw error;
      if (!isTransientNetworkError(error) && !/HTTP (429|5\d\d)/.test(String(error.message || ''))) throw error;
      if (attempt === 3) throw error;
      const wait = Math.max(2000 * (attempt + 1), 2000);
      console.warn(`Wikidata: ${error.message || error}; retry in ${wait / 1000}s (${attempt + 1}/4)`);
      await delay(wait);
    }
  }
  throw last || Error('Wikidata query failed');
}
function artistText(credit) {
  if (!Array.isArray(credit)) return '';
  return credit.map(x => x?.artist?.name || x?.name || '').filter(Boolean).join(', ').slice(0, 180);
}

function tagText(entity) {
  const tags = Array.isArray(entity?.tags) ? entity.tags.map(t => t?.name || t).filter(Boolean) : [];
  const genres = Array.isArray(entity?.genres) ? entity.genres.map(t => t?.name || t).filter(Boolean) : [];
  return [...tags, ...genres].join(' ');
}

function languageOf(entity) {
  return String(entity?.language || entity?.['text-representation']?.language || '').trim().toLowerCase();
}

export function isIndianMusicRelevant(text, language = '') {
  const lang = String(language || '').trim().toLowerCase();
  if (ISO_LANG.has(lang) || TEXT_KEYWORDS.includes(lang)) return true;
  const hay = String(text || '').toLowerCase();
  return TEXT_KEYWORDS.some(k => hay.includes(k));
}

export function normalizeLanguage(value, fallback = '') {
  const raw = String(value || '').trim();
  if (!raw) return normalizeLanguage(fallback, 'indian');
  if (NATIVE_LANG[raw]) return NATIVE_LANG[raw];
  const lower = raw.toLowerCase();
  if (NATIVE_LANG[lower]) return NATIVE_LANG[lower];
  if (LANG_FROM_ISO[lower]) return LANG_FROM_ISO[lower];
  for (const [native, eng] of Object.entries(NATIVE_LANG)) {
    if (lower.includes(String(native).toLowerCase()) || raw.includes(native)) return eng;
  }
  if (TEXT_KEYWORDS.includes(lower)) return lower;
  return lower.slice(0, 40) || 'indian';
}

function languageGuess(text, language = '') {
  const mapped = normalizeLanguage(language, '');
  if (mapped && mapped !== 'indian') return mapped;
  const hay = String(text || '').toLowerCase();
  for (const name of ['malayalam', 'hindi', 'tamil', 'telugu', 'bengali', 'kannada', 'marathi', 'punjabi', 'gujarati', 'urdu']) {
    if (hay.includes(name)) return name;
  }
  if (hay.includes('mollywood') || hay.includes('kerala')) return 'malayalam';
  if (hay.includes('kollywood')) return 'tamil';
  if (hay.includes('tollywood')) return 'telugu';
  if (hay.includes('bollywood')) return 'hindi';
  return mapped || 'indian';
}

function dumpRecord({ id, name, artists, album, language, tags, now }) {
  const uuid = uuidFrom(id);
  const title = clip(name);
  if (!uuid || !title) return null;
  const hay = `${title} ${artists || ''} ${album || ''} ${tags || ''} ${language || ''}`;
  if (!isIndianMusicRelevant(hay, language)) return null;
  return {
    id: uuid,
    name: title,
    artists: clip(artists),
    album: clip(album),
    language: languageGuess(hay, language),
    role: 'recording',
    external_url: `https://musicbrainz.org/recording/${uuid}`,
    musicbrainzUrl: `https://musicbrainz.org/recording/${uuid}`,
    wikidataUrl: '',
    source: 'MusicBrainz CC0',
    license: 'CC0',
    indexedAt: now
  };
}

function* entitiesFromDoc(doc) {
  if (!doc || typeof doc !== 'object') return;
  if (doc.id && doc.title && !Array.isArray(doc.media)) {
    yield {
      id: doc.id,
      name: doc.title,
      artists: artistText(doc['artist-credit']),
      album: doc.releases?.[0]?.title || '',
      language: languageOf(doc),
      tags: tagText(doc)
    };
    return;
  }
  const album = String(doc.title || '');
  const albumLang = languageOf(doc);
  const albumTags = tagText(doc);
  const albumArtists = artistText(doc['artist-credit']);
  for (const medium of Array.isArray(doc.media) ? doc.media : []) {
    for (const track of Array.isArray(medium?.tracks) ? medium.tracks : []) {
      const rec = track?.recording && typeof track.recording === 'object' ? track.recording : track;
      if (!rec || typeof rec !== 'object') continue;
      yield {
        id: rec.id,
        name: rec.title || track.title,
        artists: artistText(rec['artist-credit']) || albumArtists,
        album,
        language: languageOf(rec) || albumLang,
        tags: [tagText(rec), albumTags].filter(Boolean).join(' ')
      };
    }
  }
}

async function* iterateJsonl({ stream, path: filePath }) {
  const input = stream || (filePath ? fs.createReadStream(filePath) : null);
  if (!input) throw Error('importMusicBrainzJsonl requires stream or path');
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) yield line;
}

export async function importMusicBrainzJsonl({ stream, path: filePath, filter, maxRecords = CAPS.maxRecords, now = new Date().toISOString() } = {}) {
  const keep = typeof filter === 'function' ? filter : rec => isIndianMusicRelevant(`${rec.name} ${rec.artists} ${rec.album} ${rec.language}`, rec.language);
  const records = [];
  const seen = new Set();
  let parsed = 0;
  for await (const line of iterateJsonl({ stream, path: filePath })) {
    if (maxRecords && records.length >= maxRecords) break;
    if (!String(line || '').trim()) continue;
    let doc;
    try { doc = JSON.parse(line); } catch { throw Error(`Invalid MusicBrainz JSONL at line ${parsed + 1}`); }
    parsed++;
    if (!doc || typeof doc !== 'object') throw Error(`Unexpected JSON object at line ${parsed}`);
    for (const raw of entitiesFromDoc(doc)) {
      const rec = dumpRecord({ ...raw, now });
      if (!rec || seen.has(rec.id) || !keep(rec)) continue;
      seen.add(rec.id);
      records.push(rec);
      if (maxRecords && records.length >= maxRecords) break;
    }
  }
  return records;
}

function shardGroup(record) {
  const lang = String(record.language || '').toLowerCase();
  const blob = `${record.name} ${record.artists} ${record.album} ${lang}`.toLowerCase();
  if (lang === 'malayalam' || blob.includes('malayalam') || blob.includes('mollywood')) return 'bulk-ml';
  if (String(record.id || '').startsWith('wd:') && !lang) return 'wd';
  return 'bulk-in';
}

function preferRecord(a, b) {
  if (!a) return b;
  if (!b) return a;
  const score = r => (r.musicbrainzUrl ? 4 : 0) + (r.wikidataUrl ? 2 : 0) + (r.artists ? 1 : 0) + (r.album ? 1 : 0);
  return score(b) > score(a) ? { ...a, ...b, id: a.id } : { ...b, ...a, id: a.id };
}

export function dedupeRecords(records) {
  const map = new Map();
  for (const rec of records || []) {
    if (!rec?.id || !rec?.name) continue;
    map.set(rec.id, preferRecord(map.get(rec.id), rec));
  }
  return [...map.values()];
}

function rankForCap(record) {
  const g = shardGroup(record);
  return g === 'bulk-ml' ? 0 : g === 'bulk-in' ? 1 : 2;
}

export function applyCaps(records, { maxRecords = CAPS.maxRecords, maxShards = CAPS.maxShards, maxShardBytes = CAPS.maxShardBytes, recordsPerShard = CAPS.recordsPerShard } = {}) {
  let unique = dedupeRecords(records).sort((a, b) => rankForCap(a) - rankForCap(b) || String(a.name).localeCompare(String(b.name)));
  if (unique.length > maxRecords) unique = unique.slice(0, maxRecords);
  const minPerShard = Math.ceil(Math.max(unique.length, 1) / Math.max(maxShards, 1));
  const perShard = Math.max(1, Math.min(200, Math.max(recordsPerShard, minPerShard)));
  const groups = { 'bulk-ml': [], 'bulk-in': [], wd: [] };
  for (const rec of unique) groups[shardGroup(rec)].push(rec);
  const shards = [];
  for (const prefix of ['bulk-ml', 'bulk-in', 'wd']) {
    const rows = groups[prefix];
    for (let i = 0; i < rows.length; i += perShard) {
      shards.push({ name: `${prefix}-${String(Math.floor(i / perShard)).padStart(3, '0')}.json`, records: rows.slice(i, i + perShard) });
    }
  }
  while (shards.length > maxShards) {
    const extra = shards.pop();
    shards[shards.length - 1].records.push(...extra.records);
  }
  let kept = shards.flatMap(s => s.records);
  const bytesOf = list => list.reduce((n, s) => n + Buffer.byteLength(compactJSON({ records: s.records })), 0);
  while (shards.length && bytesOf(shards) > maxShardBytes) {
    const last = shards[shards.length - 1];
    if (last.records.length > 1) last.records.pop();
    else shards.pop();
  }
  kept = shards.flatMap(s => s.records);
  return { records: kept, shards, bytes: bytesOf(shards) };
}

export function loadShardRecords(dir) {
  const shardDir = path.join(dir, 'shards');
  if (!fs.existsSync(shardDir)) return [];
  const records = [];
  for (const name of fs.readdirSync(shardDir).filter(x => x.endsWith('.json')).sort()) {
    const shard = readJSON(path.join(shardDir, name), {});
    for (const item of shard.records || []) records.push(item);
  }
  return records;
}

function languageBreakdown(records) {
  const languages = {};
  for (const rec of records) {
    const key = rec.language || 'unknown';
    languages[key] = (languages[key] || 0) + 1;
  }
  return languages;
}

function isSearchSampleShard(name) {
  return name === 'seed.json' || /^\d{2}-\d{5}\.json$/.test(name);
}

function isBulkShard(name) {
  return /^(bulk-ml|bulk-in|wd)-\d{3}\.json$/.test(name);
}

export function writeShards({ dir, publicDir, records, mode = 'bulk', now = new Date().toISOString(), caps = {} } = {}) {
  if (!dir) throw Error('writeShards requires dir');
  const capped = applyCaps(records, caps);
  const shardDir = path.join(dir, 'shards');
  fs.mkdirSync(shardDir, { recursive: true });
  const existing = fs.existsSync(shardDir) ? fs.readdirSync(shardDir).filter(x => x.endsWith('.json')) : [];
  const replaceSamples = mode === 'bulk' || mode === 'refresh';
  for (const name of existing) {
    if (isBulkShard(name) || (replaceSamples && isSearchSampleShard(name))) fs.unlinkSync(path.join(shardDir, name));
  }
  const manifest = [];
  let shardBytes = 0;
  for (const shard of capped.shards) {
    const payload = { source: 'Wikidata CC0 / MusicBrainz CC0 metadata', license: 'CC0', records: shard.records };
    const text = compactJSON(payload);
    atomicWrite(path.join(shardDir, shard.name), text);
    shardBytes += Buffer.byteLength(text);
    manifest.push({ name: shard.name, count: shard.records.length, languages: languageBreakdown(shard.records) });
  }
  const languages = languageBreakdown(capped.records);
  const sampleSize = Math.min(CAPS.sampleTracks, Math.max(200, Math.min(500, capped.records.length)));
  const index = {
    totalTracks: capped.records.length,
    lastScannedAt: now,
    source: 'Wikidata CC0 facts and MusicBrainz CC0 identifiers (Malayalam/Indian metadata; not Spotify; no audio)',
    license: 'CC0',
    coverage: {
      kind: mode === 'refresh' ? 'bulk-refresh' : 'bulk-import',
      distinctRecords: capped.records.length,
      shards: manifest.length,
      shardBytes,
      languages
    },
    languages,
    tracks: capped.records.slice(-Math.min(sampleSize || 200, 500)),
    shardManifest: manifest
  };
  atomicWrite(path.join(dir, 'index.json'), prettyJSON(index));
  if (publicDir) {
    // Slim public mirror only — shards live once under data/music-directory/.
    // The API reads data/; visitors browse via /api/music-directory.
    fs.mkdirSync(publicDir, { recursive: true });
    const slim = {
      totalTracks: index.totalTracks,
      lastScannedAt: index.lastScannedAt,
      source: index.source,
      license: index.license,
      coverage: index.coverage,
      languages: index.languages,
      shardManifest: index.shardManifest,
      tracks: index.tracks.slice(-Math.min(100, index.tracks.length)),
      note: 'Full shards are served from the repository data tree via /api/music-directory; this public file is a slim index only.'
    };
    atomicWrite(path.join(publicDir, 'index.json'), prettyJSON(slim));
    for (const name of ['browse.json', ...manifest.map(m => m.name)]) {
      const stale = path.join(publicDir, name);
      if (fs.existsSync(stale) && name !== 'index.json') fs.rmSync(stale, { force: true });
    }
    const publicShards = path.join(publicDir, 'shards');
    if (fs.existsSync(publicShards)) fs.rmSync(publicShards, { recursive: true, force: true });
  }
  return { index, shards: manifest.length, bytes: shardBytes, records: capped.records, languages };
}

function withLimit(sparql, limit) {
  if (!limit) return sparql;
  return String(sparql).replace(/LIMIT\s+\d+\s*$/i, `LIMIT ${limit}`);
}

function jsonResponse(body) {
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => body, body: { cancel: async () => {} } };
}

export function createFixtureFetch(fixturePath) {
  const resolved = path.resolve(fixturePath);
  const stat = fs.statSync(resolved);
  const files = [];
  let dumpPath = '';
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(resolved).sort()) {
      const full = path.join(resolved, name);
      if (name.endsWith('.json')) files.push(JSON.parse(fs.readFileSync(full, 'utf8')));
      if (name.endsWith('.jsonl')) dumpPath = full;
    }
  } else if (resolved.endsWith('.jsonl')) {
    dumpPath = resolved;
  } else {
    files.push(JSON.parse(fs.readFileSync(resolved, 'utf8')));
  }
  if (!files.length && !dumpPath) throw Error(`Fixture path has no SPARQL JSON or JSONL: ${fixturePath}`);
  let i = 0;
  const fetchImpl = async () => {
    if (!files.length) return jsonResponse({ results: { bindings: [] } });
    const body = files[i % files.length];
    i++;
    return jsonResponse(body.results ? body : { results: { bindings: Array.isArray(body) ? body : [] } });
  };
  return { fetchImpl, dumpPath };
}

function queryPlan(mode, cursor, maxQueries) {
  if (mode === 'refresh') {
    const pool = WIKIDATA_QUERIES.filter(q => q.refresh);
    const start = Number(cursor?.queryCursor) || 0;
    const n = Math.max(1, Math.min(maxQueries || 3, pool.length));
    const selected = [];
    for (let i = 0; i < n; i++) selected.push(pool[(start + i) % pool.length]);
    return { selected, nextCursor: (start + n) % pool.length };
  }
  const selected = WIKIDATA_QUERIES.slice(0, maxQueries || WIKIDATA_QUERIES.length);
  return { selected, nextCursor: 0 };
}

export async function runBulkImport({
  mode = 'bulk',
  root,
  fetchImpl = fetch,
  dumpPath,
  dumpTarPath,
  maxRecords = CAPS.maxRecords,
  maxQueries,
  delay = sleep,
  now = () => new Date().toISOString(),
  fixturePath,
  skipPublicDump = false,
  dumpEntities
} = {}) {
  if (mode !== 'bulk' && mode !== 'refresh') throw Error('mode must be bulk or refresh');
  if (!root) throw Error('runBulkImport requires root');
  const dir = path.join(root, 'data/music-directory');
  const publicDir = path.join(root, 'public/data/music-directory');
  fs.mkdirSync(dir, { recursive: true });
  const cursorPath = path.join(dir, 'cursor.json');
  const cursor = readJSON(cursorPath, { mode, lastBulkAt: null, lastRefreshAt: null, queryCursor: 0, sources: [] });
  let activeFetch = fetchImpl;
  let dump = dumpPath || process.env.MUSICBRAINZ_DUMP_JSONL || '';
  let localTar = dumpTarPath || '';
  if (fixturePath) {
    const fixture = createFixtureFetch(fixturePath);
    activeFetch = fixture.fetchImpl;
    if (!dump && fixture.dumpPath) dump = fixture.dumpPath;
    const fixtureTar = path.join(fixturePath, 'recording-sample.tar.xz');
    if (!localTar && fs.existsSync(fixtureTar)) localTar = fixtureTar;
  }
  const { selected, nextCursor } = queryPlan(mode, cursor, maxQueries);
  const collected = [];
  const sources = [];
  let successes = 0;
  const failures = [];
  const stamp = now();
  const limit = mode === 'refresh' ? CAPS.queryLimitRefresh : CAPS.queryLimitBulk;

  // 1) Public MusicBrainz dumps first (default; no secret required).
  const usePublicDump = !skipPublicDump && !fixturePath;
  if (usePublicDump || localTar) {
    try {
      if (localTar) {
        const dumped = await importMusicBrainzDumpArchive({
          archivePath: localTar,
          entity: 'recording',
          maxRecords,
          now: stamp
        });
        collected.push(...dumped.records);
        sources.push({ name: 'musicbrainz-recording-tar', records: dumped.records.length, ok: true, path: localTar });
        if (dumped.records.length) successes++;
      } else {
        const entities = dumpEntities
          || (process.env.MUSICBRAINZ_DUMP_ENTITIES
            ? process.env.MUSICBRAINZ_DUMP_ENTITIES.split(',').map(s => s.trim()).filter(Boolean)
            : (mode === 'refresh' ? REFRESH_DUMP_ENTITIES : DEFAULT_DUMP_ENTITIES));
        const dumped = await importPublicMusicBrainzDumps({
          entities,
          maxRecords,
          fetchImpl,
          now: stamp,
          cacheDir: process.env.MUSICBRAINZ_DUMP_CACHE || '/tmp/megaplan-mb-dumps'
        });
        collected.push(...dumped.records);
        sources.push(...dumped.sources);
        if (dumped.records.length) successes++;
      }
    } catch (e) {
      failures.push({ name: 'musicbrainz-dump', error: e.message });
      sources.push({ name: 'musicbrainz-dump', records: 0, ok: false, error: e.message });
    }
  }

  // 2) Wikidata SPARQL enrichment (always attempted unless fixture-only dump path failed closed later).
  for (let i = 0; i < selected.length; i++) {
    const query = selected[i];
    try {
      const body = await fetchWikidata(withLimit(query.sparql, limit), { fetchImpl: activeFetch, delay });
      const rows = parseWikidataBindings(body.results.bindings, { now: stamp, language: query.language, role: query.role, group: query.group });
      collected.push(...rows);
      sources.push({ name: query.name, records: rows.length, ok: true });
      successes++;
    } catch (e) {
      failures.push({ name: query.name, error: e.message });
      sources.push({ name: query.name, records: 0, ok: false, error: e.message });
    }
    if (i + 1 < selected.length) await delay(fixturePath ? 0 : 1100);
  }

  // 3) Optional local JSONL dump slice (tests / overrides).
  if (dump) {
    const dumped = await importMusicBrainzJsonl({ path: dump, maxRecords, now: stamp });
    collected.push(...dumped);
    sources.push({ name: 'musicbrainz-jsonl', records: dumped.length, ok: true, path: dump });
    if (dumped.length) successes++;
  }

  const dumpOk = sources.some(s => String(s.name || '').startsWith('musicbrainz') && s.ok && s.records > 0);
  if (mode === 'bulk' && successes === 0 && !dumpOk) {
    throw Error(`Bulk import failed closed: no MusicBrainz dump or Wikidata rows (${failures.map(f => f.error).join('; ') || 'no sources'})`);
  }
  if (mode === 'refresh' && successes === 0 && !dumpOk) {
    throw Error(`Refresh failed: zero sources succeeded (${failures.map(f => f.error).join('; ') || 'no sources'})`);
  }
  let merged = collected;
  if (mode === 'refresh') merged = [...loadShardRecords(dir), ...collected];
  if (!merged.length) throw Error('Import produced zero verified records; refusing to invent rows or wipe the snapshot');
  const written = writeShards({ dir, publicDir, records: merged, mode, now: stamp, caps: { maxRecords } });
  const next = {
    mode,
    lastBulkAt: mode === 'bulk' ? stamp : (cursor.lastBulkAt || null),
    lastRefreshAt: mode === 'refresh' ? stamp : (cursor.lastRefreshAt || null),
    queryCursor: nextCursor,
    sources,
    musicbrainzDump: sources.filter(s => String(s.name || '').startsWith('musicbrainz'))
  };
  atomicWrite(cursorPath, prettyJSON(next));
  return {
    mode,
    distinct: written.index.totalTracks,
    shards: written.shards,
    bytes: written.bytes,
    languages: written.languages,
    successes,
    failures,
    cursor: next
  };
}
