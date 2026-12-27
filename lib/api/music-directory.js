// Read-only published music metadata snapshot. Separate from local OSM music
// places and from worldwide MusicBrainz live search. No Spotify catalogue ingestion.
import fs from 'node:fs';

const file = new URL('../../data/music-directory/index.json', import.meta.url);
const shardsDir = new URL('../../data/music-directory/shards/', import.meta.url);
const PAGE_SIZE = 24;
const MAX_PAGE = 60;
const MAX_SHARDS = 400;

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function readIndex() {
  try { return JSON.parse(fs.readFileSync(file)); }
  catch { return { totalTracks: 0, tracks: [] }; }
}

function shardFileName(entry) {
  if (!entry) return '';
  if (typeof entry === 'string') return entry.replace(/^.*\//, '');
  return String(entry.file || entry.name || entry.path || '').replace(/^.*\//, '');
}

function listShardNames(index) {
  const manifest = index.shardManifest || index.coverage?.shardManifest;
  if (Array.isArray(manifest) && manifest.length) {
    return manifest.map(shardFileName).filter(name => /^[a-z0-9._-]+\.json$/i.test(name)).slice(0, MAX_SHARDS);
  }
  if (manifest && Array.isArray(manifest.shards)) {
    return manifest.shards.map(shardFileName).filter(name => /^[a-z0-9._-]+\.json$/i.test(name)).slice(0, MAX_SHARDS);
  }
  try {
    return fs.readdirSync(shardsDir).filter(name => /^[a-z0-9._-]+\.json$/i.test(name)).slice(0, MAX_SHARDS);
  } catch {
    return [];
  }
}

const LANG_ALIASES = {
  ml: 'malayalam',
  hi: 'hindi',
  ta: 'tamil',
  te: 'telugu',
  kn: 'kannada',
  bn: 'bengali',
  mr: 'marathi',
  pa: 'punjabi',
  gu: 'gujarati',
  ur: 'urdu'
};

function languageTokens(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.flatMap(languageTokens);
  return String(value).split(/[,/|]/).map(part => {
    const token = part.trim().toLowerCase();
    return LANG_ALIASES[token] || token;
  }).filter(Boolean);
}

function recordLanguages(item, shard) {
  const tokens = [
    ...languageTokens(item.language),
    ...languageTokens(item.lang),
    ...languageTokens(item.languages),
    ...languageTokens(shard?.language),
    ...languageTokens(shard?.lang),
    ...languageTokens(shard?.query)
  ];
  return [...new Set(tokens)];
}

function matchesLang(item, lang) {
  if (!lang || lang === 'all') return true;
  const tokens = item._languages || [];
  return tokens.includes(lang) || tokens.some(token => token.includes(lang) || lang.includes(token));
}

function loadRecords(index) {
  const all = new Map();
  for (const item of index.tracks || []) {
    if (!item?.id) continue;
    all.set(item.id, { ...item, _languages: recordLanguages(item, null) });
  }
  for (const shardName of listShardNames(index)) {
    try {
      const shard = JSON.parse(fs.readFileSync(new URL(shardName, shardsDir)));
      for (const item of shard.records || []) {
        if (!item?.id) continue;
        const previous = all.get(item.id) || {};
        const merged = { ...previous, ...item };
        merged._languages = [...new Set([...(previous._languages || []), ...recordLanguages(merged, shard)])];
        all.set(item.id, merged);
      }
    } catch { /* Skip unreadable shards; earlier snapshots may omit some files. */ }
  }
  return [...all.values()];
}

function publicTrack(item) {
  const { _languages, ...rest } = item;
  if (_languages?.length && !rest.language) rest.language = _languages[0];
  return rest;
}

function parseLang(url) {
  return String(url.searchParams.get('lang') || '').toLowerCase().trim().slice(0, 40);
}

function parsePage(url) {
  const offset = Math.max(0, Number.parseInt(url.searchParams.get('offset') || '0', 10) || 0);
  const requested = Number.parseInt(url.searchParams.get('limit') || String(PAGE_SIZE), 10);
  const limit = Math.min(MAX_PAGE, Math.max(1, Number.isFinite(requested) ? requested : PAGE_SIZE));
  return { offset, limit };
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'Bulk Spotify catalogue ingestion is disabled pending authorized access.' });
  const url = new URL(req.url, 'https://megaplan.invalid');
  const index = readIndex();
  const action = url.searchParams.get('action') || 'stats';
  const langRaw = parseLang(url);
  const lang = LANG_ALIASES[langRaw] || langRaw;

  if (action === 'stats') {
    const languages = index.languages || index.coverage?.languages || null;
    return json(res, 200, {
      ok: true,
      index,
      shardManifest: index.shardManifest || index.coverage?.shardManifest || null,
      languages,
      source: 'Read-only repository snapshot; not a Spotify catalogue.'
    });
  }

  const records = loadRecords(index).filter(item => matchesLang(item, lang));

  if (action === 'browse') {
    const { offset, limit } = parsePage(url);
    const slice = records.slice(offset, offset + limit).map(publicTrack);
    const nextOffset = offset + slice.length < records.length ? offset + slice.length : null;
    return json(res, 200, {
      ok: true,
      action: 'browse',
      lang: lang || 'all',
      offset,
      limit,
      count: slice.length,
      total: records.length,
      nextOffset,
      results: slice
    });
  }

  const q = String(url.searchParams.get(action === 'artist' ? 'artist' : 'q') || '').toLowerCase().trim().slice(0, 100);
  if (!q) return json(res, 400, { error: 'Provide a query.' });
  const tracks = records
    .filter(item => `${item.name || ''} ${item.artists || ''} ${item.album || ''}`.toLowerCase().includes(q))
    .slice(0, 50)
    .map(publicTrack);
  if (action === 'search') return json(res, 200, { ok: true, q, lang: lang || 'all', count: tracks.length, results: tracks });
  if (action === 'artist') return json(res, 200, { ok: true, artist: q, lang: lang || 'all', count: tracks.length, tracks });
  return json(res, 400, { error: 'Unknown action.' });
}
