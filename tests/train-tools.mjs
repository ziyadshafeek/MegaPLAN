/**
 * Kerala Train Search: register() titles, jsdom mount smoke, API handler with mocked env/fetch.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { register, TRAIN_TOOL_COPY, mountTrainSearch, vintageSummary } from '../public/js/train-tools.js';
import handler, { loadSnapshot, searchSnapshot, findTrain, buildLiveRequest } from '../lib/api/trains.js';

const LIVE_UNCONFIGURED = 'Live running status is not configured. Set RAIL_LIVE_STATUS_API_URL (and optional RAIL_LIVE_STATUS_API_KEY) to an official or licensed API. MegaPLAN does not scrape IRCTC or NTES.';

const handlers = {};
register(handlers);
assert.equal(typeof handlers['Kerala Train Search'], 'function');
assert.equal(typeof handlers['Train Search — Kerala'], 'function');
assert.equal(handlers['Kerala Train Search'], handlers['Train Search — Kerala']);
assert.equal(TRAIN_TOOL_COPY.title, 'Kerala Train Search');
assert.match(TRAIN_TOOL_COPY.description, /Static snapshot/);
assert.match(TRAIN_TOOL_COPY.description, /not live IRCTC status/);

const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'megaplan-trains-'));
fs.writeFileSync(path.join(fixtureDir, 'meta.json'), JSON.stringify({
  attribution: 'Open railway snapshot for tests',
  license: 'ODbL-test',
  licenses: ['ODbL-test'],
  sources: [{ name: 'Test open data' }],
  indexedAt: '2026-12-01T00:00:00.000Z',
  timetableVintage: {
    indianRailways: { year: 2016, source: 'datameet', license: 'CC0', label: '2016 DataMeet CC0 community snapshot (not today’s IR timetable)' },
    kochiMetro: { year: 2025, source: 'kmrl-gtfs', license: 'KMRL open data', end: '2025-12-31', label: 'KMRL open GTFS (service through 2025-12-31)' }
  }
}));
fs.writeFileSync(path.join(fixtureDir, 'stations.json'), JSON.stringify({
  stations: [
    { code: 'TVC', name: 'Thiruvananthapuram Central', district: 'Thiruvananthapuram' },
    { code: 'ERS', name: 'Ernakulam Junction', district: 'Ernakulam' }
  ]
}));
fs.writeFileSync(path.join(fixtureDir, 'routes.json'), JSON.stringify({
  routes: [
    { number: '16301', name: 'Venad Express', from: 'Shoranur', to: 'Thiruvananthapuram Central', type: 'Express' }
  ]
}));
fs.writeFileSync(path.join(fixtureDir, 'timetables.json'), JSON.stringify({
  '16301': [
    { seq: 1, code: 'SRR', name: 'Shoranur', arrival: '', departure: '14:00' },
    { seq: 2, code: 'TVC', name: 'Thiruvananthapuram Central', arrival: '21:10', departure: '' }
  ]
}));

const prevDir = process.env.TRAINS_SNAPSHOT_DIR;
const prevUrl = process.env.RAIL_LIVE_STATUS_API_URL;
const prevKey = process.env.RAIL_LIVE_STATUS_API_KEY;
const prevKeyIn = process.env.RAIL_LIVE_STATUS_API_KEY_IN;
process.env.TRAINS_SNAPSHOT_DIR = fixtureDir;
delete process.env.RAIL_LIVE_STATUS_API_URL;
delete process.env.RAIL_LIVE_STATUS_API_KEY;
delete process.env.RAIL_LIVE_STATUS_API_KEY_IN;

const snapshot = loadSnapshot();
assert.equal(snapshot.stations.length, 2);
assert.equal(snapshot.routes.length, 1);
assert.equal(findTrain(snapshot, '16301').stops.length, 2);
assert.equal(searchSnapshot(snapshot, 'TVC').stations[0].code, 'TVC');
assert.equal(searchSnapshot(snapshot, 'venad').trains[0].number, '16301');

function mockRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(k, v) { this.headers[k] = v; },
    end(s) { this.body = s; }
  };
}

async function get(query) {
  const req = { method: 'GET', url: '/api/trains?' + query };
  const res = mockRes();
  await handler(req, res);
  return { status: res.statusCode, json: JSON.parse(res.body || '{}') };
}

const stats = await get('action=stats');
assert.equal(stats.status, 200);
assert.equal(stats.json.ok, true);
assert.equal(stats.json.stations, 2);
assert.equal(stats.json.routes, 1);
assert.equal(stats.json.liveConfigured, false);

const search = await get('action=search&q=Ernakulam');
assert.equal(search.status, 200);
assert.equal(search.json.stations[0].code, 'ERS');
assert.ok(search.json.trains.every(t => !('stops' in t) && typeof t.stopCount === 'number'),
  'search trains must be summaries without full stop lists');

const train = await get('action=train&number=16301');
assert.equal(train.status, 200);
assert.equal(train.json.train.stops[1].code, 'TVC');

const missing = await get('action=train&number=99999');
assert.equal(missing.status, 404);

const liveOff = await get('action=live&train=16301');
assert.equal(liveOff.status, 503);
assert.equal(liveOff.json.ok, false);
assert.equal(liveOff.json.error, LIVE_UNCONFIGURED);

process.env.RAIL_LIVE_STATUS_API_URL = 'https://rail.example.test/status';
process.env.RAIL_LIVE_STATUS_API_KEY = 'licensed-key';
const bearer = buildLiveRequest('16301');
assert.match(bearer.url, /train=16301/);
assert.equal(bearer.headers.Authorization, 'Bearer licensed-key');

process.env.RAIL_LIVE_STATUS_API_URL = 'https://rail.example.test/status?key={key}&train={train}';
const queryKey = buildLiveRequest('16301');
assert.match(queryKey.url, /key=licensed-key/);
assert.match(queryKey.url, /train=16301/);
assert.equal(queryKey.headers.Authorization, undefined);

process.env.RAIL_LIVE_STATUS_API_URL = 'https://www.irctc.co.in/online-charts/';
const blocked = buildLiveRequest('16301');
assert.equal(blocked.status, 503);

process.env.RAIL_LIVE_STATUS_API_URL = 'https://rail.example.test/status';
const oldFetch = globalThis.fetch;
let seen = null;
globalThis.fetch = async (url, opts) => {
  seen = { url: String(url), headers: opts.headers };
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ train: '16301', position: 'from licensed API' })
  };
};
const liveOn = await get('action=live&train=16301');
assert.equal(liveOn.status, 200);
assert.equal(liveOn.json.ok, true);
assert.equal(liveOn.json.live.position, 'from licensed API');
assert.match(seen.url, /rail\.example\.test/);
assert.equal(seen.headers.Authorization, 'Bearer licensed-key');
globalThis.fetch = oldFetch;

const posted = mockRes();
await handler({ method: 'POST', url: '/api/trains?action=stats' }, posted);
assert.equal(posted.statusCode, 405);

const snapshotFiles = {
  'meta.json': fs.readFileSync(path.join(fixtureDir, 'meta.json'), 'utf8'),
  'stations.json': fs.readFileSync(path.join(fixtureDir, 'stations.json'), 'utf8'),
  'routes.json': fs.readFileSync(path.join(fixtureDir, 'routes.json'), 'utf8'),
  'timetables.json': fs.readFileSync(path.join(fixtureDir, 'timetables.json'), 'utf8')
};

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true
});
Object.defineProperty(globalThis, 'window', { value: dom.window, configurable: true });
Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true });
Object.defineProperty(globalThis, 'HTMLElement', { value: dom.window.HTMLElement, configurable: true });
Object.defineProperty(globalThis, 'Node', { value: dom.window.Node, configurable: true });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });

globalThis.fetch = async (url) => {
  const href = String(url);
  if (href.includes('/api/trains?action=live')) {
    return {
      ok: false,
      status: 503,
      json: async () => ({ ok: false, error: LIVE_UNCONFIGURED })
    };
  }
  const name = href.split('/data/trains/')[1];
  if (name && snapshotFiles[name]) {
    return { ok: true, status: 200, json: async () => JSON.parse(snapshotFiles[name]) };
  }
  return { ok: false, status: 404, json: async () => ({}) };
};

const root = document.getElementById('root');
mountTrainSearch(root, {
  title: TRAIN_TOOL_COPY.title,
  category: 'Travel',
  slug: 'kerala-trains',
  description: TRAIN_TOOL_COPY.description
});
assert.ok(root.querySelector('.tool-pane'), 'mountShell wraps the tool');
assert.ok(root.querySelector('.lede'));
assert.ok(root.querySelector('.note'));
assert.ok(root.querySelector('.field'));
assert.match(root.textContent, /Search trains/);
assert.match(root.textContent, /Check live status/);
assert.match(root.textContent, /not a booking tool/);
assert.match(root.textContent, /Public sources only/);

await new Promise(resolve => setTimeout(resolve, 20));
assert.match(root.textContent, /2 stations/);
assert.match(root.textContent, /Open railway snapshot for tests/);
assert.match(root.textContent, /Timetable years/);
assert.match(root.textContent, /2016/);
assert.ok(vintageSummary({ timetableVintage: { indianRailways: { year: 2016, label: '2016 DataMeet' } } }).some(l => /2016/.test(l)));

const searchBtn = [...root.querySelectorAll('button')].find(btn => btn.textContent === 'Search trains');
const input = root.querySelector('input.field');
input.value = 'Venad';
searchBtn.click();
assert.match(root.textContent, /Venad Express/);
const show = [...root.querySelectorAll('button')].find(btn => btn.textContent === 'Show timetable');
show.click();
assert.match(root.querySelector('.out').textContent, /Shoranur/);
assert.match(root.querySelector('.out').textContent, /TVC/);
assert.match(root.querySelector('.out').textContent, /Timetable source year/);
assert.match(root.querySelector('.out').textContent, /2016/);

const liveBtn = [...root.querySelectorAll('button')].find(btn => btn.textContent === 'Check live status');
await liveBtn.onclick();
assert.match(root.textContent, /Live running status is not configured/);

if (prevDir == null) delete process.env.TRAINS_SNAPSHOT_DIR; else process.env.TRAINS_SNAPSHOT_DIR = prevDir;
if (prevUrl == null) delete process.env.RAIL_LIVE_STATUS_API_URL; else process.env.RAIL_LIVE_STATUS_API_URL = prevUrl;
if (prevKey == null) delete process.env.RAIL_LIVE_STATUS_API_KEY; else process.env.RAIL_LIVE_STATUS_API_KEY = prevKey;
if (prevKeyIn == null) delete process.env.RAIL_LIVE_STATUS_API_KEY_IN; else process.env.RAIL_LIVE_STATUS_API_KEY_IN = prevKeyIn;
fs.rmSync(fixtureDir, { recursive: true, force: true });
dom.window.close();

// Verify real committed Kerala snapshot parses tuple timetables + origin/dest + attribution
const realSnap = loadSnapshot();
assert.ok(realSnap.stations.length >= 100, `expected >=100 Kerala stations, got ${realSnap.stations.length}`);
assert.ok(realSnap.routes.length >= 50, `expected >=50 Kerala routes, got ${realSnap.routes.length}`);
assert.match(realSnap.meta.attribution, /OpenStreetMap/);
assert.equal(realSnap.meta.timetableVintage?.indianRailways?.year, 2016);
assert.ok(realSnap.meta.timetableVintage?.kochiMetro?.year >= 2024);
const tvcSearch = searchSnapshot(realSnap, 'TVC');
assert.ok(tvcSearch.stations.some(s => s.code === 'TVC'), 'TVC station missing');
assert.ok(tvcSearch.trains.length >= 1, 'trains stopping at TVC missing');
const sampleRoute = realSnap.routes.find(r => r.stops.some(s => s.arrival || s.departure));
assert.ok(sampleRoute, 'at least one route must have parsed tuple timetable times');
assert.ok(sampleRoute.to, 'route.dest must populate route.to');

console.log('train-tools ok: register titles, mount smoke, snapshot search, live 503 + licensed proxy, real Kerala snapshot');
