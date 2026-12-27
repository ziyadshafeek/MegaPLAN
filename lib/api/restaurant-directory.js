/**
 * OSM restaurant/cafe directory extracted from Kerala place harvest.
 * GET /api/restaurant-directory?action=stats|search|list
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCatalogIndex, readJsonSafe } from '../catalog-paths.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.end(JSON.stringify(body));
}

function loadSearch(dir, index) {
  const file = path.join(dir, index.search || 'search.json');
  return readJsonSafe(file, { items: [], count: 0 });
}

function loadShardPlaces(dir, shardName) {
  const file = path.join(dir, 'shards', shardName);
  const doc = readJsonSafe(file);
  return doc?.places || [];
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
  const { dir, index } = readCatalogIndex('restaurant-directory', root);

  if (!index) {
    return json(res, 200, {
      ok: true,
      empty: true,
      totalPlaces: 0,
      note: 'Restaurant directory not published yet. Built from OSM Kerala place harvest (not delivery apps).'
    });
  }

  if (action === 'stats') {
    return json(res, 200, {
      ok: true,
      totalPlaces: index.totalPlaces || 0,
      shards: index.shards || [],
      source: index.source,
      license: index.license,
      attribution: index.attribution,
      lastScannedAt: index.lastScannedAt || null
    });
  }

  if (action === 'search') {
    const q = (url.searchParams.get('q') || '').toLowerCase().trim();
    const district = url.searchParams.get('district') || '';
    const type = url.searchParams.get('type') || '';
    const limit = Math.min(100, Number(url.searchParams.get('limit') || 40));
    const search = loadSearch(dir, index);
    let items = search.items || [];
    if (q) {
      items = items.filter(it => {
        const blob = `${it.n || ''} ${it.t || ''} ${it.d || ''} ${(it.tok || []).join(' ')}`.toLowerCase();
        return blob.includes(q);
      });
    }
    if (district) items = items.filter(it => String(it.d || '') === district);
    if (type) items = items.filter(it => String(it.t || '').toLowerCase().includes(type.toLowerCase()));
    return json(res, 200, {
      ok: true,
      q: q || null,
      count: items.length,
      results: items.slice(0, limit).map(it => ({
        id: it.id,
        name: it.n,
        type: it.t,
        district: it.d,
        lat: it.la ?? null,
        lng: it.lo ?? null,
        shard: it.s
      })),
      attribution: index.attribution,
      license: index.license
    });
  }

  if (action === 'list') {
    const limit = Math.min(200, Number(url.searchParams.get('limit') || 50));
    const shard = url.searchParams.get('shard') || (index.shards || [])[0];
    if (!shard) return json(res, 200, { ok: true, places: [], count: 0 });
    const places = loadShardPlaces(dir, shard).slice(0, limit);
    return json(res, 200, {
      ok: true,
      shard,
      count: places.length,
      places,
      attribution: index.attribution,
      license: index.license
    });
  }

  return json(res, 400, { error: 'Unknown action' });
}
