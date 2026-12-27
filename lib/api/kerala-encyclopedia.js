/**
 * Kerala encyclopedia API — browse/search Wikidata + Wikipedia extracts.
 * GET /api/kerala-encyclopedia?action=stats|kinds|list|search|get
 */
import {
  readEncyclopediaIndex,
  loadKindEntities,
  searchEncyclopedia,
  getEntity
} from '../encyclopedia-data.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.end(JSON.stringify(body));
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.statusCode = 204;
    res.end();
    return;
  }
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });

  const url = new URL(req.url, 'http://localhost');
  const action = url.searchParams.get('action') || 'stats';
  const { index } = readEncyclopediaIndex(root);

  if (!index) {
    return json(res, 200, {
      ok: true,
      empty: true,
      note: 'Encyclopedia snapshot not published yet.',
      kinds: {},
      attribution: 'Wikidata (CC0) · Wikipedia (CC BY-SA)'
    });
  }

  if (action === 'stats' || action === 'kinds') {
    return json(res, 200, {
      ok: true,
      scope: index.scope,
      source: index.source,
      license: index.license,
      attribution: index.attribution,
      kinds: index.kinds || {},
      lastScannedAt: index.lastScannedAt || null,
      note: index.note || null
    });
  }

  if (action === 'list') {
    const kind = url.searchParams.get('kind');
    if (!kind) return json(res, 400, { error: 'Enter kind' });
    const limit = Math.min(400, Number(url.searchParams.get('limit') || 100));
    const entities = loadKindEntities(root, kind, { limit });
    return json(res, 200, {
      ok: true,
      kind,
      count: entities.length,
      entities,
      license: index.license,
      attribution: index.attribution
    });
  }

  if (action === 'search') {
    const q = url.searchParams.get('q') || '';
    if (!q.trim()) return json(res, 400, { error: 'Enter q' });
    const kind = url.searchParams.get('kind') || null;
    const limit = Math.min(100, Number(url.searchParams.get('limit') || 40));
    const results = searchEncyclopedia(root, q, { kind, limit });
    return json(res, 200, {
      ok: true,
      q,
      kind,
      count: results.length,
      results,
      attribution: index.attribution
    });
  }

  if (action === 'get') {
    const id = url.searchParams.get('id') || '';
    if (!id) return json(res, 400, { error: 'Enter id' });
    const entity = getEntity(root, id);
    if (!entity) return json(res, 404, { error: 'Not found', id });
    return json(res, 200, {
      ok: true,
      entity,
      attribution: entity.attribution || index.attribution,
      license: entity.license || index.license
    });
  }

  return json(res, 400, { error: 'Unknown action' });
}
