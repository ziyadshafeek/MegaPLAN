// Open encyclopedic Kerala entities from Wikidata + Wikipedia extracts (CC0 / CC BY-SA).
import fs from 'node:fs';
import path from 'node:path';
import { fetchWithRetries, isTransientNetworkError } from './http-retry.mjs';
import { shardPlaces, writeCompactJson, writeJson } from './kerala-coverage.mjs';

const UA = 'MegaPLAN/1.2 (https://mega-plan.vercel.app/; Kerala encyclopedia)';
export const ENCYCLOPEDIA_KINDS = ['district', 'town', 'landmark', 'temple', 'river', 'institution'];

/** Official Kerala district items (wdt:P31 Q1149652, wdt:P131 Q1186). */
export const KERALA_DISTRICT_QIDS = [
  'Q162612', // Thiruvananthapuram
  'Q1356124', // Kollam
  'Q634935', // Pathanamthitta
  'Q928959', // Alappuzha
  'Q1353354', // Kottayam
  'Q301821', // Idukki
  'Q1356097', // Ernakulam
  'Q2429655', // Thrissur
  'Q1535742', // Palakkad
  'Q1030918', // Malappuram
  'Q1142979', // Kozhikode
  'Q1364427', // Wayanad
  'Q2980652', // Kannur
  'Q1419703' // Kasaragod
];

const DISTRICT_VALUES = KERALA_DISTRICT_QIDS.map(id => `wd:${id}`).join(' ');

function labelService() {
  return 'SERVICE wikibase:label { bd:serviceParam wikibase:language "en,ml". }';
}

function optionalWiki() {
  return 'OPTIONAL { ?wiki schema:about ?item; schema:isPartOf <https://en.wikipedia.org/>. }';
}

/** Cheap Wikipedia-category membership via Wikidata mwapi (no subclass/closure paths). */
function mwapiCategoryQuery(category, limit = 250) {
  return `
SELECT DISTINCT ?item ?itemLabel ?wiki WHERE {
  SERVICE wikibase:mwapi {
    bd:serviceParam wikibase:endpoint "en.wikipedia.org";
                    wikibase:api "Generator";
                    mwapi:generator "categorymembers";
                    mwapi:gcmtitle "${category}";
                    mwapi:gcmnamespace "0";
                    mwapi:gcmlimit "max".
    ?item wikibase:apiOutputItem mwapi:item.
  }
  ${optionalWiki()}
  ${labelService()}
}
LIMIT ${limit}`;
}

/**
 * Per-kind SPARQL. Avoid subclass + location closures together (they time out on WDQS).
 * Prefer: direct P31 classes, P131 to Kerala/district VALUES, or Wikipedia categories.
 * Each kind may list several cheap queries; results are merged.
 */
export const QUERIES = {
  district: [
    `
SELECT ?item ?itemLabel ?wiki WHERE {
  ?item wdt:P31 wd:Q1149652;
        wdt:P131 wd:Q1186.
  ${optionalWiki()}
  ${labelService()}
}`
  ],
  town: [
    `
SELECT DISTINCT ?item ?itemLabel ?wiki WHERE {
  VALUES ?district { ${DISTRICT_VALUES} }
  VALUES ?class { wd:Q515 wd:Q3957 wd:Q1093829 wd:Q1549591 wd:Q486972 }
  ?item wdt:P31 ?class;
        wdt:P131 ?district.
  ${optionalWiki()}
  ${labelService()}
}
LIMIT 300`
  ],
  landmark: [
    mwapiCategoryQuery('Category:Beaches of Kerala', 80),
    mwapiCategoryQuery('Category:Hill stations in Kerala', 80),
    mwapiCategoryQuery('Category:Waterfalls of Kerala', 80),
    mwapiCategoryQuery('Category:Forts in Kerala', 80),
    `
SELECT DISTINCT ?item ?itemLabel ?wiki WHERE {
  VALUES ?district { ${DISTRICT_VALUES} }
  VALUES ?class { wd:Q839954 wd:Q4989906 wd:Q23397 wd:Q40050 }
  ?item wdt:P31 ?class;
        wdt:P131 ?district.
  ${optionalWiki()}
  ${labelService()}
}
LIMIT 150`
  ],
  temple: [
    `
SELECT DISTINCT ?item ?itemLabel ?wiki WHERE {
  VALUES ?district { ${DISTRICT_VALUES} }
  ?item wdt:P31 wd:Q44539;
        wdt:P131 ?district.
  ${optionalWiki()}
  ${labelService()}
}
LIMIT 250`,
    mwapiCategoryQuery('Category:Hindu temples in Kerala', 120)
  ],
  river: [
    `
SELECT DISTINCT ?item ?itemLabel ?wiki WHERE {
  ?item wdt:P31 wd:Q4022;
        wdt:P131 wd:Q1186.
  ${optionalWiki()}
  ${labelService()}
}
LIMIT 120`
  ],
  institution: [
    `
SELECT DISTINCT ?item ?itemLabel ?wiki WHERE {
  VALUES ?district { ${DISTRICT_VALUES} }
  VALUES ?class { wd:Q3918 wd:Q16917 wd:Q2385804 wd:Q4671277 wd:Q23002054 }
  ?item wdt:P31 ?class;
        wdt:P131 ?district.
  ${optionalWiki()}
  ${labelService()}
}
LIMIT 300`,
    mwapiCategoryQuery('Category:Universities in Kerala', 80),
    mwapiCategoryQuery('Category:Engineering colleges in Kerala', 80)
  ]
};

async function sparql(query, fetchImpl = fetch) {
  const url = new URL('https://query.wikidata.org/sparql');
  url.searchParams.set('query', query);
  url.searchParams.set('format', 'json');
  const response = await fetchWithRetries(
    url,
    { headers: { Accept: 'application/sparql-results+json', 'User-Agent': UA } },
    {
      fetchImpl,
      attempts: 5,
      backoffMs: [5000, 10000, 15000, 20000, 25000],
      label: 'Wikidata SPARQL',
      preferIpv4: true,
      timeoutMs: 60000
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
      { headers: { Accept: 'application/json', 'User-Agent': UA } },
      {
        fetchImpl,
        attempts: 3,
        backoffMs: [2000, 5000, 10000],
        label: `Wikipedia summary ${title}`,
        preferIpv4: true,
        timeoutMs: 15000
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

/** Drop unlabeled Q-ids only (e.g. Q123), not labels that merely start with Q. */
export function isUnlabeledQid(label) {
  return /^Q\d+$/.test(String(label || '').trim());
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

function rowsFromBindings(bindings, kind, now, existingById, preserveSummaries) {
  const entities = [];
  const seen = new Set();
  for (const row of bindings) {
    const id = String(row.item?.value || '').split('/').pop();
    const label = String(row.itemLabel?.value || '').trim();
    if (!id || !label || isUnlabeledQid(label) || seen.has(id)) continue;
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
  return entities;
}

export async function collectKind(kind, {
  fetchImpl = fetch,
  now = () => new Date().toISOString(),
  summaryLimit = 40,
  existingById = new Map(),
  preserveSummaries = false
} = {}) {
  const queries = QUERIES[kind];
  if (!queries?.length) throw Error(`Unknown encyclopedia kind ${kind}`);

  const byId = new Map();
  const queryErrors = [];
  for (const query of queries) {
    try {
      const body = await sparql(query, fetchImpl);
      const rows = body.results?.bindings || [];
      for (const entity of rowsFromBindings(rows, kind, now, existingById, preserveSummaries)) {
        if (!byId.has(entity.id)) byId.set(entity.id, entity);
        else {
          const prev = byId.get(entity.id);
          if (!prev.wikipediaUrl && entity.wikipediaUrl) prev.wikipediaUrl = entity.wikipediaUrl;
        }
      }
    } catch (error) {
      queryErrors.push(error.message || String(error));
      console.warn(`Encyclopedia ${kind} query failed: ${error.message || error}`);
    }
  }
  const entities = [...byId.values()];
  if (!entities.length) {
    if (queryErrors.length) throw Error(`Encyclopedia kind ${kind} collected 0 entities (${queryErrors.join('; ')})`);
    return entities;
  }

  let summarized = entities.filter(e => e.summary).length;
  for (const entity of entities) {
    if (entity.summary) continue;
    if (summarized >= summaryLimit) break;
    // Only summarize when Wikidata linked an English Wikipedia article — never fall back to entity.name.
    const title = wikiTitleFromUri(entity.wikipediaUrl);
    if (!title) continue;
    const summary = await wikipediaSummary(title, fetchImpl);
    if (summary?.extract) {
      entity.summary = summary.extract;
      entity.wikipediaUrl = summary.url || entity.wikipediaUrl;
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
    preserveSummaries: Boolean(preserveSummaries),
    kindErrors: {}
  };

  for (const kind of kinds) {
    try {
      const existingById = preserveSummaries ? loadExistingById(root, kind) : new Map();
      const entities = await collectKind(kind, {
        fetchImpl,
        now,
        summaryLimit,
        existingById,
        preserveSummaries
      });
      if (!entities.length) {
        console.warn(`Encyclopedia kind ${kind}: zero entities; skipping publish for this kind`);
        continue;
      }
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
    } catch (error) {
      // Keep other kinds; only fail later if nothing was collected.
      index.kindErrors[kind] = error.message || String(error);
      console.warn(`Encyclopedia kind ${kind} failed; continuing with other kinds: ${error.message || error}`);
    }
  }

  if (!Object.keys(index.kinds).length) throw Error('No encyclopedia entities collected; refusing empty publish');
  if (!Object.keys(index.kindErrors).length) delete index.kindErrors;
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
