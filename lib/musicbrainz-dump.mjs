// Stream official MusicBrainz JSON dumps (CC0 core fields only).
// Public base: https://data.metabrainz.org/pub/musicbrainz/data/json-dumps/
// Does not store tags, ratings, annotations, or genres.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { fetchWithRetries, preferIpv4 } from './http-retry.mjs';

export const MB_DUMP_BASE = 'https://data.metabrainz.org/pub/musicbrainz/data/json-dumps';
export const USER_AGENT = 'MegaPLAN/1.1 (https://mega-plan.vercel.app/)';

// Prefer entities that fit GitHub Actions free runners. Full release.tar.xz is ~22GB.
export const DEFAULT_DUMP_ENTITIES = ['recording', 'work', 'artist', 'release-group'];
export const REFRESH_DUMP_ENTITIES = ['recording', 'work'];

const MB_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TITLE_KEYWORDS = [
  'malayalam', 'hindi', 'tamil', 'telugu', 'bengali', 'bangla', 'kannada',
  'marathi', 'punjabi', 'gujarati', 'urdu', 'odia', 'oriya', 'assamese',
  'bollywood', 'mollywood', 'kollywood', 'tollywood', 'sandalwood',
  'carnatic', 'karnatic', 'hindustani', 'filmi', 'ghazal', 'qawwali',
  'kerala', 'kochi', 'thiruvananthapuram', 'trivandrum'
];

const ISO_LANG = {
  mal: 'malayalam', ml: 'malayalam', hin: 'hindi', hi: 'hindi',
  tam: 'tamil', ta: 'tamil', tel: 'telugu', te: 'telugu',
  ben: 'bengali', bn: 'bengali', kan: 'kannada', kn: 'kannada',
  mar: 'marathi', mr: 'marathi', pan: 'punjabi', pa: 'punjabi',
  guj: 'gujarati', gu: 'gujarati', urd: 'urdu', ur: 'urdu',
  ori: 'odia', or: 'odia', asm: 'assamese', as: 'assamese',
  san: 'sanskrit', sa: 'sanskrit'
};

// India + major Indian subdivision area MBIDs (from MusicBrainz area dump).
export const INDIA_AREA_IDS = new Set([
  'd31a9a15-537f-3669-ad53-25753ddd2772', // India
  '287ee355-94d6-4e1c-b63e-daf7b17fc857', // Kerala (common)
]);

const clip = (value, n = 180) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, n);

export async function resolveLatestDumpId({ fetchImpl = fetch, base = MB_DUMP_BASE } = {}) {
  preferIpv4();
  const response = await fetchWithRetries(
    `${base}/LATEST`,
    {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(20000)
    },
    { fetchImpl, attempts: 4, backoffMs: [2000, 5000, 15000, 30000], label: 'MusicBrainz LATEST', preferIpv4: false }
  );
  if (!response.ok) throw Error(`MusicBrainz dump LATEST HTTP ${response.status}`);
  const id = String(await response.text()).trim();
  if (!/^\d{8}-\d+$/.test(id)) throw Error(`Unexpected MusicBrainz dump id: ${id}`);
  return id;
}

export function dumpArchiveUrl(entity, dumpId, base = MB_DUMP_BASE) {
  return `${base}/${dumpId}/${entity}.tar.xz`;
}

function artistText(credit) {
  if (!Array.isArray(credit)) return '';
  return credit.map(x => {
    const name = x?.name || x?.artist?.name || '';
    if (!name || name === '[unknown]') return '';
    return name;
  }).filter(Boolean).join(', ').slice(0, 180);
}

function primaryArtistNames(credit) {
  if (!Array.isArray(credit)) return [];
  const names = [];
  for (const x of credit) {
    const name = x?.name || x?.artist?.name || '';
    if (name && name !== '[unknown]') names.push(name);
  }
  return names;
}

function languageFromEntity(entity) {
  const langs = [];
  if (Array.isArray(entity?.languages)) {
    for (const item of entity.languages) {
      const code = String(item?.language || item || '').toLowerCase();
      if (ISO_LANG[code]) langs.push(ISO_LANG[code]);
    }
  }
  const textLang = String(entity?.['text-representation']?.language || entity?.language || '').toLowerCase();
  if (ISO_LANG[textLang]) langs.push(ISO_LANG[textLang]);
  return langs[0] || '';
}

function hayHasKeyword(hay) {
  const lower = String(hay || '').toLowerCase();
  for (const k of TITLE_KEYWORDS) {
    // Short tokens need word boundaries ("odia" must not match "Odiadores").
    if (k.length <= 5) {
      if (new RegExp(`(?:^|[^a-z0-9])${k}(?:[^a-z0-9]|$)`).test(lower)) return true;
    } else if (lower.includes(k)) {
      return true;
    }
  }
  return false;
}

function areaIdsFromArtist(entity) {
  const ids = new Set();
  const area = entity?.area?.id || entity?.['begin-area']?.id || entity?.['end-area']?.id;
  if (area) ids.add(String(area).toLowerCase());
  for (const rel of Array.isArray(entity?.relations) ? entity.relations : []) {
    if (rel?.['target-type'] === 'area' && rel?.area?.id) ids.add(String(rel.area.id).toLowerCase());
  }
  return ids;
}

export function isCc0IndianEntity(entity, kind, indiaAreaIds = INDIA_AREA_IDS) {
  if (!entity || typeof entity !== 'object') return false;
  const title = String(entity.title || entity.name || '');
  if (!title.trim()) return false;
  const lang = languageFromEntity(entity);
  if (lang) return true;
  if (kind === 'artist') {
    for (const id of areaIdsFromArtist(entity)) {
      if (indiaAreaIds.has(id)) return true;
    }
    const country = String(entity.country || '').toUpperCase();
    if (country === 'IN') return true;
    return hayHasKeyword(`${title} ${entity.disambiguation || ''}`);
  }
  const artists = primaryArtistNames(entity['artist-credit']).join(' ');
  // Title + credited names only — avoid SPA [unknown] alias noise.
  return hayHasKeyword(`${title} ${entity.disambiguation || ''} ${artists}`);
}

export function entityToRecord(entity, kind, now = new Date().toISOString(), indiaAreaIds = INDIA_AREA_IDS) {
  if (!isCc0IndianEntity(entity, kind, indiaAreaIds)) return null;
  const id = String(entity.id || '');
  if (!MB_UUID.test(id)) return null;
  const name = clip(entity.title || entity.name);
  if (!name) return null;
  const lang = languageFromEntity(entity) || (hayHasKeyword(name) ? undefined : 'indian');
  const guessed = languageFromEntity(entity);
  let language = guessed || 'indian';
  for (const key of TITLE_KEYWORDS) {
    if (name.toLowerCase().includes(key) && ISO_LANG[key.slice(0, 3)]) {
      language = ISO_LANG[key.slice(0, 3)] || language;
      break;
    }
    if (['malayalam', 'hindi', 'tamil', 'telugu', 'bengali', 'kannada', 'marathi', 'punjabi', 'gujarati', 'urdu'].includes(key)
      && name.toLowerCase().includes(key)) {
      language = key;
      break;
    }
  }
  if (kind === 'artist' && language === 'indian') {
    // keep indian for area-matched artists
  }
  const artists = kind === 'artist' ? name : artistText(entity['artist-credit']);
  const album = kind === 'release' || kind === 'release-group' ? name : clip(entity.releases?.[0]?.title || '');
  const pathKind = kind === 'release-group' ? 'release-group' : kind;
  const url = `https://musicbrainz.org/${pathKind}/${id.toLowerCase()}`;
  return {
    id: id.toLowerCase(),
    name: kind === 'artist' ? name : name,
    artists: clip(artists),
    album: kind === 'artist' ? '' : (kind === 'release-group' || kind === 'release' ? '' : album),
    language,
    role: kind === 'release-group' ? 'release' : kind,
    external_url: url,
    musicbrainzUrl: url,
    wikidataUrl: '',
    source: 'MusicBrainz CC0',
    license: 'CC0',
    indexedAt: now
  };
}

function* recordsFromDoc(doc, kind, now, indiaAreaIds) {
  if (kind === 'release') {
    const album = String(doc.title || '');
    const albumArtists = artistText(doc['artist-credit']);
    let any = false;
    for (const medium of Array.isArray(doc.media) ? doc.media : []) {
      for (const track of Array.isArray(medium?.tracks) ? medium.tracks : []) {
        const rec = track?.recording && typeof track.recording === 'object' ? track.recording : null;
        if (!rec) continue;
        const merged = {
          ...rec,
          'artist-credit': rec['artist-credit'] || doc['artist-credit'],
          disambiguation: rec.disambiguation || doc.disambiguation,
          releases: [{ title: album }]
        };
        const row = entityToRecord(merged, 'recording', now, indiaAreaIds);
        if (row) {
          if (!row.artists) row.artists = albumArtists;
          if (!row.album) row.album = clip(album);
          any = true;
          yield row;
        }
      }
    }
    if (!any) {
      const row = entityToRecord(doc, 'release', now, indiaAreaIds);
      if (row) yield row;
    }
    return;
  }
  const row = entityToRecord(doc, kind, now, indiaAreaIds);
  if (row) yield row;
}

async function* iterateJsonlStream(input) {
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) {
    if (String(line || '').trim()) yield line;
  }
}

function openTarMemberStream(archivePath, memberPath) {
  const child = spawn('tar', ['-xOf', archivePath, memberPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', chunk => { err += chunk; });
  child.on('close', code => {
    if (code && code !== 0) child.stdout.destroy(Error(`tar exit ${code}: ${err.slice(0, 200)}`));
  });
  return child.stdout;
}

async function downloadToFile(url, dest, { fetchImpl = fetch } = {}) {
  preferIpv4();
  const response = await fetchWithRetries(
    url,
    {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(30 * 60 * 1000)
    },
    {
      fetchImpl,
      attempts: 4,
      backoffMs: [2000, 5000, 15000, 30000],
      label: `MusicBrainz dump ${path.basename(url)}`,
      preferIpv4: false
    }
  );
  if (!response.ok) throw Error(`Download HTTP ${response.status} for ${url}`);
  if (!response.body) throw Error(`No body for ${url}`);
  const tmp = `${dest}.tmp`;
  try {
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(tmp));
    fs.renameSync(tmp, dest);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw error;
  }
  return dest;
}

export async function importMusicBrainzDumpArchive({
  archivePath,
  entity = 'recording',
  maxRecords = 50000,
  now = new Date().toISOString(),
  indiaAreaIds = INDIA_AREA_IDS
} = {}) {
  if (!archivePath || !fs.existsSync(archivePath)) throw Error(`Missing dump archive: ${archivePath}`);
  const member = `mbdump/${entity === 'release-group' ? 'release-group' : entity}`;
  const input = openTarMemberStream(archivePath, member);
  const records = [];
  const seen = new Set();
  let parsed = 0;
  let skipped = 0;
  try {
    for await (const line of iterateJsonlStream(input)) {
      if (maxRecords && records.length >= maxRecords) break;
      let doc;
      try {
        doc = JSON.parse(line);
      } catch {
        // Incomplete trailing line when the consumer stops early (broken pipe) is expected.
        skipped++;
        if (skipped > 50 && parsed < 10) throw Error(`Invalid ${entity} JSONL near line ${parsed + 1}`);
        continue;
      }
      parsed++;
      for (const rec of recordsFromDoc(doc, entity, now, indiaAreaIds)) {
        if (seen.has(rec.id)) continue;
        seen.add(rec.id);
        records.push(rec);
        if (maxRecords && records.length >= maxRecords) break;
      }
    }
  } catch (e) {
    // tar SIGPIPE after we stop reading is benign once we already have rows.
    if (!records.length) throw e;
    console.warn(`MusicBrainz ${entity} stream ended early after ${records.length} kept rows: ${e.message}`);
  } finally {
    input.destroy?.();
  }
  return { records, parsed, skipped, entity };
}

export async function loadIndiaAreaIds({ archivePath, fetchImpl, dumpId, cacheDir = '/tmp' } = {}) {
  let areaArchive = archivePath;
  if (!areaArchive) {
    if (!dumpId) dumpId = await resolveLatestDumpId({ fetchImpl });
    areaArchive = path.join(cacheDir, `mb-area-${dumpId}.tar.xz`);
    if (!fs.existsSync(areaArchive)) {
      await downloadToFile(dumpArchiveUrl('area', dumpId), areaArchive, { fetchImpl });
    }
  }
  const ids = new Set(INDIA_AREA_IDS);
  const input = openTarMemberStream(areaArchive, 'mbdump/area');
  const want = /^(India|Kerala|Tamil Nadu|Karnataka|Maharashtra|West Bengal|Gujarat|Punjab|Andhra Pradesh|Telangana|Odisha|Assam|Rajasthan|Delhi|Goa|Madhya Pradesh|Bihar|Haryana|Jharkhand|Chhattisgarh|Uttar Pradesh|Uttarakhand|Himachal Pradesh|Jammu and Kashmir|Ladakh|Puducherry|Chennai|Mumbai|Kolkata|Bengaluru|Bangalore|Hyderabad|Kochi|Thiruvananthapuram)$/i;
  for await (const line of iterateJsonlStream(input)) {
    const o = JSON.parse(line);
    if (want.test(String(o.name || ''))) ids.add(String(o.id).toLowerCase());
  }
  return ids;
}

export async function importPublicMusicBrainzDumps({
  entities = DEFAULT_DUMP_ENTITIES,
  maxRecords = 50000,
  cacheDir = '/tmp/megaplan-mb-dumps',
  fetchImpl = fetch,
  dumpId,
  now = new Date().toISOString(),
  skipDownload = false,
  localArchives = {}
} = {}) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const id = dumpId || (skipDownload ? null : await resolveLatestDumpId({ fetchImpl }));
  if (!id && !Object.keys(localArchives).length) throw Error('No MusicBrainz dump id or local archives');
  let areaIds = INDIA_AREA_IDS;
  try {
    if (!skipDownload || localArchives.area) {
      areaIds = await loadIndiaAreaIds({
        archivePath: localArchives.area,
        fetchImpl,
        dumpId: id,
        cacheDir
      });
    }
  } catch (e) {
    console.warn(`Area dump enrichment skipped: ${e.message}`);
  }
  const collected = [];
  const sources = [];
  let remaining = maxRecords;
  for (const entity of entities) {
    if (remaining <= 0) break;
    let archive = localArchives[entity];
    if (!archive) {
      if (skipDownload) continue;
      archive = path.join(cacheDir, `${entity}-${id}.tar.xz`);
      if (!fs.existsSync(archive)) {
        const url = dumpArchiveUrl(entity, id);
        console.log(`Downloading MusicBrainz ${entity} dump ${id}…`);
        await downloadToFile(url, archive, { fetchImpl });
      }
    }
    const result = await importMusicBrainzDumpArchive({
      archivePath: archive,
      entity,
      maxRecords: remaining,
      now,
      indiaAreaIds: areaIds
    });
    collected.push(...result.records);
    remaining = Math.max(0, maxRecords - collected.length);
    sources.push({
      name: `musicbrainz-${entity}`,
      records: result.records.length,
      parsed: result.parsed,
      ok: true,
      dumpId: id || 'local'
    });
  }
  return { records: collected, sources, dumpId: id || 'local' };
}
