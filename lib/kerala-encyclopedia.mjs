// Open encyclopedic Kerala entities from Wikidata + Wikipedia extracts (CC0 / CC BY-SA).
import fs from 'node:fs';
import path from 'node:path';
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
  let last = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const response = await fetchImpl(url, {
        headers: { Accept: 'application/sparql-results+json', 'User-Agent': UA },
        signal: AbortSignal.timeout(60000)
      });
      if ([429, 500, 502, 503, 504].includes(response.status)) {
        last = Error(`Wikidata HTTP ${response.status}`);
        await new Promise(r => setTimeout(r, 5000 * (attempt + 1)));
        continue;
      }
      if (!response.ok) throw Error(`Wikidata HTTP ${response.status}`);
      return response.json();
    } catch (error) {
      last = error;
      await new Promise(r => setTimeout(r, 5000 * (attempt + 1)));
    }
  }
  throw last || Error('Wikidata query failed');
}

async function wikipediaSummary(title, fetchImpl = fetch) {
  if (!title) return null;
  const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/json', 'User-Agent': UA },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) return null;
    const body = await response.json();
    return {
      title: body.title,
      extract: String(body.extract || '').slice(0, 1200),
      url: body.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
      thumbnail: body.thumbnail?.source || null
    };
  } catch {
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

export async function collectKind(kind, { fetchImpl = fetch, now = () => new Date().toISOString(), summaryLimit = 40 } = {}) {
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
    entities.push({
      id,
      kind,
      name: label.slice(0, 200),
      wikidataUrl: `https://www.wikidata.org/wiki/${id}`,
      wikipediaUrl: row.wiki?.value || null,
      license: { wikidata: 'CC0-1.0', wikipedia: 'CC BY-SA' },
      indexedAt: now()
    });
  }

  let summarized = 0;
  for (const entity of entities) {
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
  summaryLimit = 40
}) {
  const base = path.join(root, 'data', 'kerala-encyclopedia');
  const pub = path.join(root, 'public', 'data', 'kerala-encyclopedia');
  fs.mkdirSync(base, { recursive: true });
  fs.mkdirSync(pub, { recursive: true });

  const index = {
    version: 1,
    scope: 'Kerala, India',
    source: 'Wikidata + English Wikipedia extracts',
    license: { wikidata: 'CC0-1.0', wikipedia: 'CC BY-SA' },
    attribution: 'Wikidata and Wikipedia contributors',
    kinds: {},
    lastScannedAt: now(),
    note: 'Encyclopedic open data for browsing; not a government registry.'
  };

  for (const kind of kinds) {
    const entities = await collectKind(kind, { fetchImpl, now, summaryLimit });
    if (!entities.length) continue;
    const dir = path.join(base, kind);
    const pubDir = path.join(pub, kind);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const shards = shardPlaces(entities, 200);
    const files = [];
    shards.forEach((chunk, i) => {
      const name = `part-${String(i).padStart(3, '0')}.json`;
      writeCompactJson(path.join(dir, name), {
        kind,
        count: chunk.length,
        license: index.license,
        attribution: index.attribution,
        entities: chunk
      });
      files.push(name);
    });
    fs.rmSync(pubDir, { recursive: true, force: true });
    fs.cpSync(dir, pubDir, { recursive: true });
    index.kinds[kind] = { count: entities.length, shards: files };
  }

  if (!Object.keys(index.kinds).length) throw Error('No encyclopedia entities collected; refusing empty publish');
  writeJson(path.join(base, 'index.json'), index);
  writeJson(path.join(pub, 'index.json'), index);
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
