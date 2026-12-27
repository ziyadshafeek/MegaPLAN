// Public, non-sensitive coverage ledger. A configured job is NOT full coverage.
import fs from 'node:fs';
const read = url => { try { return JSON.parse(fs.readFileSync(url)); } catch { return {}; } };
export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') { res.statusCode = 405; return res.end(JSON.stringify({ error: 'GET only' })); }
  const music = read(new URL('../../data/music-directory/index.json', import.meta.url)), map = read(new URL('../../data/map-directory/index.json', import.meta.url));
  const city = read(new URL('../../data/city-directory/index.json', import.meta.url)), product = read(new URL('../../data/product-directory/index.json', import.meta.url));
  const images = read(new URL('../../data/image-links/index.json', import.meta.url)), candidates = read(new URL('../../data/image-links/candidates.json', import.meta.url));
  const encyclopediaPub = read(new URL('../../public/data/kerala-encyclopedia/index.json', import.meta.url));
  const encyclopedia = encyclopediaPub.kinds ? encyclopediaPub : read(new URL('../../data/kerala-encyclopedia/index.json', import.meta.url));
  const restaurantsPub = read(new URL('../../public/data/restaurant-directory/index.json', import.meta.url));
  const restaurants = restaurantsPub.totalPlaces != null ? restaurantsPub : read(new URL('../../data/restaurant-directory/index.json', import.meta.url));
  const mapPub = read(new URL('../../public/data/map-directory/index.json', import.meta.url));
  const mapLive = (mapPub.totalPlaces || mapPub.districts) ? mapPub : map;
  res.statusCode = 200;
  res.end(JSON.stringify({ ok: true, complete: false, sources: {
    worldwideSongNames: { provider: 'Wikidata + MusicBrainz', license: 'CC0 core metadata only', indexed: music.totalTracks || 0, lastSuccessAt: music.lastScannedAt || null, coverage: music.coverage?.kind || 'bounded-sample', focus: 'Malayalam and Indian music metadata', audioStored: false, spotifyCatalogue: false, fullDumpConfigured: Boolean(process.env.MUSIC_CATALOG_SEARCH_URL && process.env.MUSIC_CATALOG_TOKEN) },
    localMap: {
      provider: 'OpenStreetMap via Geofabrik',
      license: 'ODbL',
      scope: mapLive.scope || 'Kerala, India',
      cells: mapLive.totalCells || 0,
      placeOccurrences: mapLive.totalPlaces || 0,
      districtsCompleted: mapLive.coverage?.districtsCompleted || Object.keys(mapLive.districts || {}).length || 0,
      districtsTotal: mapLive.coverage?.districtsTotal || 14,
      lastSuccessAt: mapLive.lastScannedAt || null,
      complete: Boolean(mapLive.complete),
      strategy: mapLive.coverage?.strategy || null
    },
    keralaEncyclopedia: {
      provider: 'Wikidata + Wikipedia',
      license: encyclopedia.license || { wikidata: 'CC0-1.0', wikipedia: 'CC BY-SA' },
      kinds: encyclopedia.kinds || {},
      lastSuccessAt: encyclopedia.lastScannedAt || null
    },
    restaurants: {
      provider: 'OpenStreetMap Kerala place harvest',
      license: restaurants.license || 'ODbL-1.0',
      indexed: restaurants.totalPlaces || 0,
      lastSuccessAt: restaurants.lastScannedAt || null,
      note: 'Not a delivery-app scrape'
    },
    trivandrumPlaces: { provider: 'OpenStreetMap', localShops: city.shops?.length || 0, localMusicPlaces: city.music?.length || 0, notSongCatalogue: true },
    retailerProducts: {
      provider: 'Open-licensed product metadata (Open Food Facts and related open datasets)',
      license: product.license || 'varies by source; often ODbL or similar',
      indexed: product.totalProducts || 0,
      lastSuccessAt: product.lastIndexedAt || product.lastScannedAt || null,
      complete: false,
      retailerScrape: false,
      attribution: product.attribution || 'Open Food Facts and other open datasets when indexed — not Amazon or Flipkart HTML scrape.'
    },
    imageLinks: { provider: 'Wikimedia via Openverse', candidateLinks: candidates.count || 0, publicReviewedLinks: images.items?.length || 0, bytesStored: 0, requiresHumanAgeAndLicenseReview: true },
    research: { wikipedia: 'on-demand', braveSearch: process.env.BRAVE_SEARCH_API_KEY ? 'configured' : 'not configured', openverse: 'candidate discovery; manual review' }
  }, note: 'Schedules execute on GitHub’s default branch after merge. Job success is not worldwide coverage; upstream access, licensing and storage determine actual counts.' }));
}
