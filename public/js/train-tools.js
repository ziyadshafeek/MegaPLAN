/**
 * Kerala Train Search — published station, route, and timetable snapshot.
 * Static open-source data. Not a booking tool and not live IRCTC status.
 */
import { esc, mountShell } from './kit.js';

export const TRAIN_TOOL_COPY = {
  title: 'Kerala Train Search',
  alias: 'Train Search — Kerala',
  description: 'Search Kerala railway stations, routes, and published timetables from open sources. Static snapshot — not live IRCTC status.'
};

const DATA_BASE = '/data/trains/';

async function readJson(name) {
  try {
    const response = await fetch(DATA_BASE + name, { cache: 'no-store' });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

function asArray(value, keys) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    for (const key of keys) if (Array.isArray(value[key])) return value[key];
  }
  return [];
}

function stationCode(row) {
  return String(row?.code || row?.stationCode || row?.stn || row?.id || '').trim();
}
function stationName(row) {
  return String(row?.name || row?.stationName || row?.station || '').trim();
}
function trainNumber(row) {
  return String(row?.number || row?.trainNumber || row?.trainNo || row?.no || row?.id || '').trim();
}
function trainName(row) {
  return String(row?.name || row?.trainName || row?.train || '').trim();
}

function normalizeStop(row, index, stationMap) {
  if (Array.isArray(row)) {
    const code = String(row[0] || '').trim();
    if (!code) return null;
    const station = stationMap?.get(code);
    return {
      seq: index + 1,
      code,
      name: station?.name || '',
      arrival: row[1] == null ? '' : String(row[1]),
      departure: row[2] == null ? '' : String(row[2]),
      day: row[3] == null ? '' : String(row[3])
    };
  }
  if (!row || typeof row !== 'object') {
    const label = String(row || '').trim();
    if (!label) return null;
    const station = stationMap?.get(label);
    if (station || /^[A-Z0-9-]{2,8}$/.test(label)) {
      return { seq: index + 1, code: label, name: station?.name || '', arrival: '', departure: '', day: '' };
    }
    return { seq: index + 1, code: '', name: label, arrival: '', departure: '', day: '' };
  }
  const code = stationCode(row);
  const station = code ? stationMap?.get(code) : null;
  return {
    seq: row.seq ?? row.stop ?? row.sno ?? index + 1,
    code,
    name: stationName(row) || String(row.stopName || '') || station?.name || '',
    arrival: String(row.arrival || row.arr || row.sta || ''),
    departure: String(row.departure || row.dep || row.std || ''),
    day: row.day == null && row.dayCount == null ? '' : String(row.day ?? row.dayCount)
  };
}

function timetableStops(timetables, number, stationMap) {
  if (!timetables || !number) return [];
  const key = String(number);
  const mapRow = (row, idx) => normalizeStop(row, idx, stationMap);
  if (Array.isArray(timetables)) {
    const row = timetables.find(item => trainNumber(item) === key || String(item?.train || '') === key);
    return asArray(row?.stops || row?.stations || row, ['stops', 'stations']).map(mapRow).filter(Boolean);
  }
  if (typeof timetables === 'object') {
    const direct = timetables[key] || timetables.trains?.[key] || timetables.timetables?.[key];
    if (direct) return asArray(direct.stops || direct.stations || direct, ['stops', 'stations']).map(mapRow).filter(Boolean);
    const list = asArray(timetables, ['timetables', 'trains', 'routes']);
    const row = list.find(item => trainNumber(item) === key);
    if (row) return asArray(row.stops || row.stations, ['stops', 'stations']).map(mapRow).filter(Boolean);
  }
  return [];
}

function hasScheduleTimes(stops) {
  return stops.some(stop => stop.arrival || stop.departure);
}

export function normalizeTrainSnapshot({ meta, stations, routes, timetables, index }) {
  const indexObj = index && typeof index === 'object' ? index : {};
  const metaRaw = meta || indexObj.meta || {};
  const stationRows = asArray(stations ?? indexObj.stations, ['stations', 'rows', 'items']).map(row => ({
    code: stationCode(row),
    name: stationName(row),
    district: row?.district || row?.city || '',
    division: row?.division || '',
    kind: row?.kind || ''
  })).filter(row => row.code || row.name);
  const stationMap = new Map(stationRows.filter(row => row.code).map(row => [row.code, row]));
  const tables = timetables ?? indexObj.timetables ?? indexObj.schedules ?? {};
  const routeRows = asArray(routes ?? indexObj.routes ?? indexObj.trains, ['routes', 'trains', 'rows', 'items']).map(row => {
    const number = trainNumber(row);
    const name = trainName(row);
    const inlineStops = asArray(row?.stops || row?.stations || row?.schedule, ['stops', 'stations'])
      .map((s, i) => normalizeStop(s, i, stationMap)).filter(Boolean);
    const timedStops = timetableStops(tables, number, stationMap);
    const stops = (timedStops.length && !hasScheduleTimes(inlineStops)) ? timedStops : (inlineStops.length ? inlineStops : timedStops);
    const fromCode = String(row?.from || row?.source || row?.origin || stops[0]?.code || stops[0]?.name || '');
    const toCode = String(row?.to || row?.dest || row?.destination || stops.at(-1)?.code || stops.at(-1)?.name || '');
    return {
      number,
      name,
      from: stationMap.get(fromCode)?.name ? `${fromCode} (${stationMap.get(fromCode).name})` : fromCode,
      to: stationMap.get(toCode)?.name ? `${toCode} (${stationMap.get(toCode).name})` : toCode,
      fromCode,
      toCode,
      type: String(row?.type || row?.trainType || ''),
      stops
    };
  }).filter(row => row.number || row.name);
  const licenses = [];
  const addLicense = value => {
    if (!value) return;
    if (Array.isArray(value)) value.forEach(addLicense);
    else licenses.push(typeof value === 'string' ? value : (value.name || value.license || JSON.stringify(value)));
  };
  addLicense(metaRaw.licenses);
  addLicense(metaRaw.license);
  addLicense(indexObj.licenses);
  addLicense(indexObj.license);
  return {
    stations: stationRows,
    stationMap,
    routes: routeRows,
    timetables: tables,
    meta: {
      attribution: metaRaw.attribution || metaRaw.attributionText || indexObj.attribution || '',
      licenses,
      sources: asArray(metaRaw.sources || indexObj.sources, ['sources']),
      indexedAt: metaRaw.indexedAt || metaRaw.generatedAt || metaRaw.updatedAt || indexObj.indexedAt || '',
      note: metaRaw.note || metaRaw.notes || indexObj.note || indexObj.notes || '',
      timetableVintage: metaRaw.timetableVintage || indexObj.timetableVintage || null
    }
  };
}

export function vintageSummary(meta) {
  const vintage = meta?.timetableVintage || {};
  const lines = [];
  if (vintage.indianRailways?.year) {
    lines.push(`Indian Railways stop times: ${vintage.indianRailways.year} — ${vintage.indianRailways.label || 'open historical snapshot'}`);
  }
  if (vintage.kochiMetro?.year || vintage.kochiMetro?.end) {
    lines.push(`Kochi Metro: ${vintage.kochiMetro.label || `KMRL open GTFS (${vintage.kochiMetro.end || vintage.kochiMetro.year})`}`);
  }
  return lines;
}

function matches(query, parts) {
  return parts.filter(Boolean).join(' ').toLowerCase().includes(query);
}

export function searchLocal(snapshot, raw) {
  const q = String(raw || '').toLowerCase().trim();
  if (!q) return { stations: [], trains: [] };
  const stations = snapshot.stations.filter(row => matches(q, [row.code, row.name, row.district, row.division])).slice(0, 40);
  const matchedCodes = new Set(stations.map(row => row.code).filter(Boolean));
  const trains = snapshot.routes.filter(row => {
    if (matches(q, [row.number, row.name, row.from, row.to, row.fromCode, row.toCode, row.type])) return true;
    return row.stops.some(stop => (stop.code && matchedCodes.has(stop.code)) || matches(q, [stop.code, stop.name]));
  }).slice(0, 40);
  return { stations, trains };
}

function licenseLine(meta) {
  const bits = [];
  if (meta.attribution) bits.push(meta.attribution);
  if (meta.licenses.length) bits.push(meta.licenses.join('; '));
  if (meta.sources.length) {
    bits.push(meta.sources.map(src => {
      if (typeof src === 'string') return src;
      const label = src.attribution || src.name || src.title || src.id || src.url || '';
      if (!label) return '';
      return src.license && !label.includes(src.license) ? `${label} (${src.license})` : label;
    }).filter(Boolean).join(' · '));
  }
  return bits.filter(Boolean).join(' · ') || 'Attribution will appear here when the published snapshot includes meta.json.';
}

export function mountTrainSearch(root, tool) {
  const id = 'tr-' + Math.random().toString(36).slice(2, 7);
  root.innerHTML = '';
  const body = mountShell(root, {
    ...tool,
    title: tool?.title || TRAIN_TOOL_COPY.title,
    description: tool?.description || TRAIN_TOOL_COPY.description
  }, `
    <p class="note">Public sources only. This is not a booking tool. Live running status is shown only if this server is configured with an official or licensed API. MegaPLAN does not scrape IRCTC or NTES.</p>
    <p class="note" id="${id}-vintage" aria-live="polite">Timetable years load with the published snapshot…</p>
    <p class="muted" id="${id}-status">Loading published train snapshot…</p>
    <div class="panel" style="padding:12px;margin-top:10px">
      <label class="muted" for="${id}-q">Station name or code, or train number or name</label>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">
        <input id="${id}-q" class="field" type="search" placeholder="TVC or 16301" style="flex:1;min-width:180px" autocomplete="off">
        <button class="btn primary" id="${id}-search" type="button">Search trains</button>
      </div>
    </div>
    <div id="${id}-results" style="margin-top:12px"></div>
    <div id="${id}-detail" class="out" style="margin-top:12px;white-space:pre-wrap" hidden></div>
    <div class="panel" style="padding:12px;margin-top:12px">
      <label class="muted" for="${id}-live-no">Train number for live running status</label>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">
        <input id="${id}-live-no" class="field" type="text" inputmode="numeric" placeholder="Train number" style="flex:1;min-width:140px">
        <button class="btn secondary" id="${id}-live" type="button">Check live status</button>
      </div>
      <p class="note" id="${id}-live-out" style="margin-top:8px">Live running status stays unavailable until the server has RAIL_LIVE_STATUS_API_URL set to an official or licensed API.</p>
    </div>
    <p class="muted" id="${id}-attr" style="margin-top:12px"></p>
  `);

  const $ = sid => body.querySelector('#' + id + '-' + sid);
  let snapshot = normalizeTrainSnapshot({});

  function renderResults(results) {
    const box = $(`results`);
    if (!results.stations.length && !results.trains.length) {
      box.innerHTML = '<p class="muted">No matching stations or trains in this published snapshot. Empty results stay empty.</p>';
      return;
    }
    const stationHtml = results.stations.map(row => `
      <article class="panel" style="padding:10px;margin:6px 0">
        <b>${esc(row.name || 'Unnamed station')}</b>
        <div class="muted">${esc(row.code || '')}${row.district ? ` · ${esc(row.district)}` : ''}</div>
      </article>`).join('');
    const trainHtml = results.trains.map(row => `
      <article class="panel" style="padding:10px;margin:6px 0">
        <b>${esc(row.number || '')} ${esc(row.name || '')}</b>
        <div class="muted">${esc(row.from || '?')} → ${esc(row.to || '?')}${row.type ? ` · ${esc(row.type)}` : ''}</div>
        <button class="btn secondary" type="button" data-train="${esc(row.number)}">Show timetable</button>
      </article>`).join('');
    box.innerHTML = `${results.stations.length ? `<p class="lede">Stations</p>${stationHtml}` : ''}${results.trains.length ? `<p class="lede">Trains</p>${trainHtml}` : ''}`;
    box.querySelectorAll('[data-train]').forEach(btn => {
      btn.onclick = () => showTrain(btn.getAttribute('data-train'));
    });
  }

  function showTrain(number) {
    const route = snapshot.routes.find(row => row.number === String(number));
    const stops = route?.stops?.length ? route.stops : timetableStops(snapshot.timetables, number, snapshot.stationMap);
    const detail = $(`detail`);
    detail.hidden = false;
    if (!route && !stops.length) {
      detail.textContent = 'That train is not in the published snapshot.';
      return;
    }
    const isMetro = /metro/i.test(route?.type || '') || String(number).startsWith('KMRL-');
    const vintage = snapshot.meta.timetableVintage || {};
    const yearLine = isMetro
      ? (vintage.kochiMetro?.label || `Kochi Metro timetable year ${vintage.kochiMetro?.year || 'unknown'}`)
      : (vintage.indianRailways?.label || `Indian Railways timetable year ${vintage.indianRailways?.year || 'unknown'}`);
    const lines = [
      `${route?.number || number} ${route?.name || ''}`.trim(),
      `${route?.from || stops[0]?.name || ''} → ${route?.to || stops.at(-1)?.name || ''}`.trim(),
      `Timetable source year: ${yearLine}`,
      'Published stops (confirm before travel):',
      ...stops.map(stop => `${stop.seq}. ${stop.code} ${stop.name}  arr ${stop.arrival || '—'}  dep ${stop.departure || '—'}${stop.day ? `  day ${stop.day}` : ''}`)
    ];
    if (!stops.length) lines.push('No stop list is published for this train in the snapshot.');
    detail.textContent = lines.join('\n');
    $(`live-no`).value = route?.number || number;
  }

  async function load() {
    $(`status`).textContent = 'Loading published train snapshot…';
    const [meta, stations, routes, timetables, index] = await Promise.all([
      readJson('meta.json'),
      readJson('stations.json'),
      readJson('routes.json'),
      readJson('timetables.json'),
      readJson('index.json')
    ]);
    snapshot = normalizeTrainSnapshot({ meta, stations, routes, timetables, index });
    const loaded = Boolean(meta || stations || routes || timetables || index);
    const years = vintageSummary(snapshot.meta);
    $(`vintage`).textContent = years.length
      ? `Timetable years in this snapshot — ${years.join(' · ')}. These are open-data years, not live IRCTC times.`
      : 'Timetable years are not published in meta.json yet. Treat all stop times as unverified historical data.';
    if (!loaded) {
      $(`status`).textContent = 'No published train snapshot is on this deployment yet. Search stays empty until open-source files are published under /data/trains/.';
    } else {
      $(`status`).textContent = `${snapshot.stations.length} stations · ${snapshot.routes.length} trains in the published snapshot` +
        (snapshot.meta.indexedAt ? ` · indexed ${snapshot.meta.indexedAt}` : '') +
        '. Static snapshot — not live IRCTC status.';
    }
    $(`attr`).textContent = licenseLine(snapshot.meta);
  }

  function runSearch() {
    const q = $(`q`).value.trim();
    if (!q) {
      $(`results`).innerHTML = '<p class="muted">Enter a station name or code, or a train number or name.</p>';
      return;
    }
    renderResults(searchLocal(snapshot, q));
  }

  async function checkLive() {
    const train = $(`live-no`).value.trim() || $(`q`).value.trim();
    const out = $(`live-out`);
    if (!train) {
      out.textContent = 'Enter a train number to check live status.';
      return;
    }
    out.textContent = 'Checking live status…';
    try {
      const response = await fetch(`/api/trains?action=live&train=${encodeURIComponent(train)}`);
      const data = await response.json().catch(() => ({}));
      if (response.status === 503) {
        out.textContent = data.error || 'Live running status is not configured. Set RAIL_LIVE_STATUS_API_URL (and optional RAIL_LIVE_STATUS_API_KEY) to an official or licensed API. MegaPLAN does not scrape IRCTC or NTES.';
        return;
      }
      if (!response.ok) {
        out.textContent = data.error || `Live status request failed (HTTP ${response.status}).`;
        return;
      }
      out.textContent = typeof data.live === 'string' ? data.live : JSON.stringify(data.live ?? data, null, 2);
    } catch (error) {
      out.textContent = `Live status is unavailable: ${error.message}. The published timetable is unchanged.`;
    }
  }

  $(`search`).onclick = runSearch;
  $(`q`).addEventListener('keydown', event => { if (event.key === 'Enter') runSearch(); });
  $(`live`).onclick = checkLive;
  load();
}

/** @param {Record<string, Function>} handlers */
export function register(handlers) {
  handlers['Kerala Train Search'] = mountTrainSearch;
  handlers['Train Search — Kerala'] = mountTrainSearch;
}
