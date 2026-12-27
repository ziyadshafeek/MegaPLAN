// Open encyclopedic Kerala entities from Wikidata + Wikipedia extracts (CC0 / CC BY-SA).
import fs from 'node:fs';
import path from 'node:path';
import { fetchWithRetries, isTransientNetworkError } from './http-retry.mjs';
import { shardPlaces, writeCompactJson, writeJson } from './kerala-coverage.mjs';

const UA = 'MegaPLAN/1.2 (https://mega-plan.vercel.app/; Kerala encyclopedia)';
export const ENCYCLOPEDIA_KINDS = ['district', 'town', 'landmark', 'temple', 'river', 'institution'];

const QUERIES = {
  district: `
SELECT ?item ?itemLabel ?wiki WHERE {
  ?item wdt:P31 wd:Q1149652;
        wdt:P131 wd:Q1186.
  OPTIONAL { ?wiki schema:about ?item; schema:isPartOf <https://en.wikipedia.org/>. }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,ml". }
}`,
  town: `
SELECT ?item ?itemLabel ?wiki WHERE {
  ?item wdt:P31/wdt:P279* wd:Q3957;
        wdt:P131* wd:Q1186.
  OPTIONAL { ?wiki schema:about ?item; schema:isPartOf <https://en.wikipedia.org/>. }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,ml". }
}
LIMIT 300`,
  landmark: `
SELECT ?item ?itemLabel ?wiki WHERE {
  ?item wdt:P31/wdt:P279* wd:Q570116;
        wdt:P131* wd:Q1186.
  OPTIONAL { ?wiki schema:about ?item; schema:isPartOf <https://en.wikipedia.org/>. }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,ml". }
}
LIMIT 250`,
  temple: `
SELECT ?item ?itemLabel ?wiki WHERE {
  ?item wdt:P31/wdt:P279* wd:Q44539;
        wdt:P131* wd:Q1186.
  OPTIONAL { ?wiki schema:about ?item; schema:isPartOf <https://en.wikipedia.org/>. }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,ml". }
}
LIMIT 250`,
  river: `
SELECT ?item ?itemLabel ?wiki WHERE {
  ?item wdt:P31/wdt:P279* wd:Q4022;
        wdt:P131* wd:Q1186.
  OPTIONAL { ?wiki schema:about ?item; schema:isPartOf <https://en.wikipedia.org/>. }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,ml". }
}
LIMIT 120`,
  institution: `
SELECT ?item ?itemLabel ?wiki WHERE {
  VALUES ?class { wd:Q3918 wd:Q16917 wd:Q43229 wd:Q33506 }
  ?item wdt:P31/wdt:P279* ?class;
        wdt:P131* wd:Q1186.
  OPTIONAL { ?wiki schema:about ?item; schema:isPartOf <https://en.wikipedia.org/>. }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,ml". }
}
LIMIT 300`
};

async function sparql(query, fetchImpl = fetch) {
  const url = new URL('https://query.wikidata.org/sparql');
  url.searchParams.set('query', query);
  url.searchParams.set('format', 'json');
  const response = await fetchWithRetries(
    url,
    {
      headers: { Accept: 'application/sparql-results+json', 'User-Agent': UA },
      signal: AbortSignal.timeout(60000)
    },
    {
      fetchImpl,
      attempts: 5,
      backoffMs: [5000, 10000, 15000, 20000, 25000],
      label: 'Wikidata SPARQL',
      preferIpv4: true
    }
  );
  if (!response.ok) throw Error(`Wikidata HTTP ${response.status}`);
  return response.json();
}

async function wikipediaSummary(title, fetchImpl = fetch) {
  if (!title) return null;
  const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
  try {
    const response = await fetchWithRetries(
      url,
      {
        headers: { Accept: 'application/json', 'User-Agent': UA },
        signal: AbortSignal.timeout(15000)
      },
      {
        fetchImpl,
        attempts: 3,
        backoffMs: [2000, 5000, 10000],
        label: `Wikipedia summary ${title}`,
        preferIpv4: true
      }
    );
    if (!response.ok) return null;
    const body = await response.json();
    return {
      title: body.title,
      extract: String(body.extract || '').slice(0, 1200),
      url: body.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
      thumbnail: body.thumbnail?.source || null
    };
  } catch (error) {
    if (!isTransientNetworkError(error) && !/HTTP (429|5\d\d)/.test(String(error.message || ''))) {
      console.warn(`Wikipedia summary skipped for ${title}: ${error.message || error}`);
    }
    return null;
  }
}

function wikiTitleFromUri(uri) {
  if (!uri) return null;
  try {
    const u = new URL(uri);
    return decodeURIComponent(u.pathname.replace(/^\/wiki\//, '').replace(/_/g, ' '));
  } catch {
    return null;
  }
}

function loadExistingById(root, kind) {
  const byId = new Map();
  for (const base of [
    path.join(root, 'public', 'data', 'kerala-encyclopedia', kind),
    path.join(root, 'data', 'kerala-encyclopedia', kind)
  ]) {
    if (!fs.existsSync(base)) continue;
    for (const name of fs.readdirSync(base).filter(f => f.endsWith('.json'))) {
      try {
        const doc = JSON.parse(fs.readFileSync(path.join(base, name), 'utf8'));
        for (const e of doc.entities || []) {
          if (e?.id) byId.set(e.id, e);
        }
      } catch { /* skip */ }
    }
    if (byId.size) break;
  }
  return byId;
}

export async function collectKind(kind, {
  fetchImpl = fetch,
  now = () => new Date().toISOString(),
  summaryLimit = 40,
  existingById = new Map(),
  preserveSummaries = false
} = {}) {
  const query = QUERIES[kind];
  if (!query) throw Error(`Unknown encyclopedia kind ${kind}`);
  const body = await sparql(query, fetchImpl);
  const rows = body.results?.bindings || [];
  const entities = [];
  const seen = new Set();
  for (const row of rows) {
    const id = String(row.item?.value || '').split('/').pop();
    const label = String(row.itemLabel?.value || '').trim();
    if (!id || !label || label.startsWith('Q') || seen.has(id)) continue;
    seen.add(id);
    const prev = existingById.get(id) || {};
    entities.push({
      id,
      kind,
      name: label.slice(0, 200),
      wikidataUrl: `https://www.wikidata.org/wiki/${id}`,
      wikipediaUrl: row.wiki?.value || prev.wikipediaUrl || null,
      license: { wikidata: 'CC0-1.0', wikipedia: 'CC BY-SA' },
      indexedAt: now(),
      ...(preserveSummaries && prev.summary ? {
        summary: prev.summary,
        thumbnail: prev.thumbnail || null,
        attribution: prev.attribution || 'Wikidata (CC0) · Wikipedia (CC BY-SA)',
        wikipediaUrl: prev.wikipediaUrl || row.wiki?.value || null
      } : {})
    });
  }

  let summarized = entities.filter(e => e.summary).length;
  for (const entity of entities) {
    if (entity.summary) continue;
    if (summarized >= summaryLimit) break;
    const title = wikiTitleFromUri(entity.wikipediaUrl) || entity.name;
    const summary = await wikipediaSummary(title, fetchImpl);
    if (summary?.extract) {
      entity.summary = summary.extract;
      entity.wikipediaUrl = summary.url;
      entity.thumbnail = summary.thumbnail;
      entity.attribution = 'Wikidata (CC0) · Wikipedia (CC BY-SA)';
      summarized++;
      await new Promise(r => setTimeout(r, 200));
    }
  }
  return entities;
}

export async function collectKeralaEncyclopedia({
  root,
  kinds = ENCYCLOPEDIA_KINDS,
  fetchImpl = fetch,
  now = () => new Date().toISOString(),
  summaryLimit = 40,
  preserveSummaries = false
}) {
  // Single live copy under public/; slim index also under data/ for source-status.
  const pub = path.join(root, 'public', 'data', 'kerala-encyclopedia');
  const dataBase = path.join(root, 'data', 'kerala-encyclopedia');
  fs.mkdirSync(pub, { recursive: true });
  fs.mkdirSync(dataBase, { recursive: true });

  const index = {
    version: 1,
    scope: 'Kerala, India',
    source: 'Wikidata + English Wikipedia extracts',
    license: { wikidata: 'CC0-1.0', wikipedia: 'CC BY-SA' },
    attribution: 'Wikidata and Wikipedia contributors',
    kinds: {},
    lastScannedAt: now(),
    note: 'Encyclopedic open data for browsing; not a government registry.',
    preserveSummaries: Boolean(preserveSummaries)
  };

  for (const kind of kinds) {
    const existingById = preserveSummaries ? loadExistingById(root, kind) : new Map();
    const entities = await collectKind(kind, {
      fetchImpl,
      now,
      summaryLimit,
      existingById,
      preserveSummaries
    });
    if (!entities.length) continue;
    const pubDir = path.join(pub, kind);
    fs.rmSync(pubDir, { recursive: true, force: true });
    fs.mkdirSync(pubDir, { recursive: true });
    const shards = shardPlaces(entities, 200);
    const files = [];
    shards.forEach((chunk, i) => {
      const name = `part-${String(i).padStart(3, '0')}.json`;
      writeCompactJson(path.join(pubDir, name), {
        kind,
        count: chunk.length,
        license: index.license,
        attribution: index.attribution,
        entities: chunk
      });
      files.push(name);
    });
    // Drop legacy dual shard tree under data/ (keep index only).
    const legacyKind = path.join(dataBase, kind);
    if (fs.existsSync(legacyKind)) fs.rmSync(legacyKind, { recursive: true, force: true });
    index.kinds[kind] = {
      count: entities.length,
      shards: files,
      withSummary: entities.filter(e => e.summary).length
    };
  }

  if (!Object.keys(index.kinds).length) throw Error('No encyclopedia entities collected; refusing empty publish');
  writeJson(path.join(pub, 'index.json'), index);
  writeJson(path.join(dataBase, 'index.json'), index);
  return index;
}

export function encyclopediaStubForTests(root) {
  const now = new Date().toISOString();
  return collectKeralaEncyclopedia({
    root,
    kinds: ['district'],
    summaryLimit: 1,
    now: () => now,
    fetchImpl: async url => {
      const href = String(url);
      if (href.includes('query.wikidata.org')) {
        return new Response(JSON.stringify({
          results: {
            bindings: [{
              item: { value: 'http://www.wikidata.org/entity/Q162612' },
              itemLabel: { value: 'Thiruvananthapuram district' },
              wiki: { value: 'https://en.wikipedia.org/wiki/Thiruvananthapuram_district' }
            }]
          }
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        title: 'Thiruvananthapuram district',
        extract: 'A district of Kerala.',
        content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Thiruvananthapuram_district' } }
      }), { status: 200 });
    }
  });
}
