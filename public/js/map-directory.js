/**
 * Map Directory — published OSM snapshot browser + manual local scans.
 * Map Auto Scraper replaced by Saved Map Scans (IndexedDB list of manual scans).
 */
import { downloadText, esc, mountShell, toast } from './kit.js';

const LS_PROGRESS = 'mp-map-dir-progress';
const DB_NAME = 'mp-map-directory';

let leafletLoaded = null;
async function loadLeaflet() {
  if (window.L) return window.L;
  if (leafletLoaded) return leafletLoaded;
  leafletLoaded = new Promise((res, rej) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
    document.head.appendChild(link);
    const script = document.createElement('script');
    script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    script.onload = () => res(window.L);
    script.onerror = rej;
    document.head.appendChild(script);
  });
  return leafletLoaded;
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('cells')) db.createObjectStore('cells', { keyPath: 'index' });
      if (!db.objectStoreNames.contains('places')) db.createObjectStore('places', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveCellToIDB(cell) {
  const db = await openDB();
  const tx = db.transaction(['cells', 'places'], 'readwrite');
  const idx = cell.current?.index ?? cell.index;
  tx.objectStore('cells').put({
    index: idx,
    lat: cell.current?.lat,
    lng: cell.current?.lng,
    places: cell.places?.length || 0,
    roads: cell.roads?.length || 0,
    scannedAt: new Date().toISOString(),
    data: cell
  });
  for (const p of (cell.places || []).slice(0, 100)) {
    try { tx.objectStore('places').put(p); } catch { /* skip bad ids */ }
  }
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
  db.close();
}

async function listSavedCells() {
  try {
    const db = await openDB();
    const tx = db.transaction(['cells'], 'readonly');
    const rows = await new Promise((res, rej) => {
      const r = tx.objectStore('cells').getAll();
      r.onsuccess = () => res(r.result || []);
      r.onerror = () => rej(r.error);
    });
    db.close();
    return rows.sort((a, b) => String(b.scannedAt || '').localeCompare(String(a.scannedAt || '')));
  } catch {
    return [];
  }
}

async function getIDBStats() {
  try {
    const db = await openDB();
    const tx = db.transaction(['cells', 'places'], 'readonly');
    const cellsCount = await new Promise(res => {
      const r = tx.objectStore('cells').count();
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(0);
    });
    const placesCount = await new Promise(res => {
      const r = tx.objectStore('places').count();
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(0);
    });
    db.close();
    return { cellsCount, placesCount };
  } catch {
    return { cellsCount: 0, placesCount: 0 };
  }
}

function getProgress() {
  try {
    return JSON.parse(localStorage.getItem(LS_PROGRESS) || '{"lastIndex":-1,"totalPlaces":0,"totalCells":0}');
  } catch {
    return { lastIndex: -1, totalPlaces: 0, totalCells: 0 };
  }
}
function setProgress(p) {
  localStorage.setItem(LS_PROGRESS, JSON.stringify(p));
}

export function mountMapDirectory(root, tool) {
  const id = 'md-' + Math.random().toString(36).slice(2, 6);
  root.innerHTML = '';
  const body = mountShell(root, tool, `
    <div class="panel" style="padding:14px;max-width:1100px">
      <p class="lede" style="margin-top:0">Browse the published OpenStreetMap Kerala directory (district shards). Manual cell scans stay on this device. Visitor auto-scraping is off.</p>
      <div class="button-row">
        <button class="btn primary" id="${id}-scan1" type="button">Scan 1 cell (local)</button>
        <button class="btn secondary" id="${id}-refresh" type="button">Refresh published</button>
        <button class="btn ghost" id="${id}-export" type="button">Export local JSON</button>
        <button class="btn ghost" id="${id}-clear" type="button">Clear local</button>
      </div>
      <div class="field-row" style="margin-top:10px">
        <select id="${id}-mode" class="field" style="max-width:160px">
          <option value="places">Places</option>
          <option value="restaurants">Restaurants</option>
        </select>
        <input id="${id}-q" class="field" placeholder="Search published places">
        <button class="btn secondary" id="${id}-search" type="button">Search</button>
      </div>
      <div id="${id}-districts" class="chip-row" style="margin-top:10px;display:flex;flex-wrap:wrap;gap:8px"></div>
      <div id="${id}-stats" class="note" style="margin-top:10px">Loading…</div>
      <div id="${id}-results" style="margin-top:12px"></div>
      <div id="${id}-map" style="height:360px;margin-top:12px;border:1px solid var(--line);border-radius:var(--radius)"></div>
      <p class="muted" style="margin-top:10px">© OpenStreetMap contributors · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">ODbL</a></p>
    </div>
  `);

  const $ = sid => body.querySelector('#' + id + '-' + sid);
  let map = null;
  let districtFilter = '';

  async function initMap() {
    try {
      const L = await loadLeaflet();
      map = L.map($(`map`)).setView([8.5241, 76.9366], 12);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '© OpenStreetMap'
      }).addTo(map);
    } catch (e) {
      $(`stats`).textContent = `Map tiles unavailable: ${e.message}`;
    }
  }

  function renderRows(rows) {
    $(`results`).innerHTML = rows.length
      ? rows.slice(0, 40).map(p => `
          <div class="panel" style="padding:8px;margin:6px 0;cursor:pointer" data-lat="${esc(p.lat ?? '')}" data-lng="${esc(p.lng ?? '')}">
            <b>${esc(p.name || 'Unnamed')}</b>
            <div class="muted">${esc(p.amenity || p.shop || p.type || '')}${p.district ? ` · ${esc(p.district)}` : ''}${p.road ? ` · ${esc(p.road)}` : ''}</div>
          </div>
        `).join('')
      : '<p class="muted">No published matches. The index does not invent places.</p>';
    $(`results`).querySelectorAll('[data-lat]').forEach(el => {
      el.onclick = () => {
        if (!map || !el.dataset.lat || !el.dataset.lng) return;
        map.setView([Number(el.dataset.lat), Number(el.dataset.lng)], 16);
      };
    });
  }

  async function refreshStats() {
    const idb = await getIDBStats();
    let server = null;
    let districts = [];
    try {
      const r = await fetch('/api/map-directory?action=stats');
      const j = await r.json();
      if (r.ok) server = j.index || j;
    } catch { /* offline */ }
    try {
      const r = await fetch('/api/map-directory?action=districts');
      const j = await r.json();
      if (r.ok) districts = j.districts || [];
    } catch { /* offline */ }
    const cells = server?.totalCells ?? 0;
    const places = server?.totalPlaces ?? 0;
    const districtCount = server?.totalDistricts ?? districts.length;
    $(`stats`).innerHTML = `Published: <b>${esc(districtCount)}</b> districts · <b>${esc(places)}</b> places · <b>${esc(cells)}</b> legacy cells · Local scans: <b>${esc(idb.cellsCount)}</b> cells / <b>${esc(idb.placesCount)}</b> places${
      server?.lastScannedAt ? ` · last published ${esc(new Date(server.lastScannedAt).toLocaleString())}` : ''
    }${places ? '' : '. Published snapshot may be empty until a scheduled job succeeds.'}`;
    $(`districts`).innerHTML = [
      `<button class="btn ${!districtFilter ? 'primary' : 'ghost'}" type="button" data-d="">All districts</button>`,
      ...districts.map(d =>
        `<button class="btn ${districtFilter === d.slug ? 'primary' : 'ghost'}" type="button" data-d="${esc(d.slug)}">${esc(d.name || d.slug)} (${esc(d.places || 0)})</button>`
      )
    ].join('');
    $(`districts`).querySelectorAll('[data-d]').forEach(btn => {
      btn.onclick = () => {
        districtFilter = btn.dataset.d || '';
        refreshStats();
      };
    });
  }

  async function scanOne() {
    const prog = getProgress();
    const targetIndex = (prog.lastIndex ?? -1) + 1;
    $(`results`).textContent = `Scanning cell ${targetIndex}…`;
    try {
      const r = await fetch(`/api/map-scraper-v2?index=${targetIndex}&radius=1000`);
      const j = await r.json();
      if (!r.ok) throw Error(j.error || 'Scan failed');
      await saveCellToIDB(j);
      setProgress({
        lastIndex: j.current?.index ?? targetIndex,
        lastLat: j.current?.lat,
        lastLng: j.current?.lng,
        totalCells: (prog.totalCells || 0) + 1,
        totalPlaces: (prog.totalPlaces || 0) + (j.places?.length || 0),
        lastScannedAt: new Date().toISOString()
      });
      $(`results`).innerHTML = (j.places || []).slice(0, 40).map(p => `
        <div class="panel" style="padding:8px;margin:6px 0">
          <b>${esc(p.name || p.amenity || p.shop || 'Unnamed')}</b>
          <div class="muted">${esc(p.amenity || '')} ${esc(p.shop || '')} ${esc(p.road || '')}</div>
        </div>
      `).join('') || '<p class="muted">No places in this cell.</p>';
      if (map && j.current?.lat != null) {
        map.setView([j.current.lat, j.current.lng], 15);
      }
      await refreshStats();
      toast(`Saved cell ${targetIndex} locally`);
    } catch (e) {
      $(`results`).textContent = `Scan failed: ${e.message}`;
      toast(e.message);
    }
  }

  $(`search`).onclick = async () => {
    const q = $(`q`).value.trim();
    if (!q) return toast('Enter a search term');
    $(`results`).textContent = 'Searching…';
    try {
      const mode = $(`mode`).value;
      if (mode === 'restaurants') {
        const r = await fetch(`/api/restaurant-directory?action=search&q=${encodeURIComponent(q)}${districtFilter ? `&district=${encodeURIComponent(districtFilter)}` : ''}`);
        const j = await r.json();
        if (!r.ok) throw Error(j.error || 'Search failed');
        renderRows((j.results || []).map(p => ({
          name: p.name,
          type: p.type,
          district: p.district,
          lat: p.lat ?? p.la,
          lng: p.lng ?? p.lo
        })));
        return;
      }
      const params = new URLSearchParams({ action: 'search', q });
      if (districtFilter) params.set('district', districtFilter);
      const r = await fetch(`/api/map-directory?${params}`);
      const j = await r.json();
      if (!r.ok) throw Error(j.error || 'Search failed');
      renderRows(j.results || []);
    } catch (e) {
      $(`results`).textContent = e.message;
    }
  };

  $(`export`).onclick = async () => {
    const cells = await listSavedCells();
    downloadText(JSON.stringify({ exportedAt: new Date().toISOString(), cells }, null, 2), 'megaplan-map-scans.json', 'application/json');
    toast(`Exported ${cells.length} cells`);
  };

  $(`clear`).onclick = async () => {
    if (!confirm('Clear local map scans on this device?')) return;
    localStorage.removeItem(LS_PROGRESS);
    indexedDB.deleteDatabase(DB_NAME);
    await refreshStats();
    $(`results`).textContent = 'Local scans cleared.';
    toast('Cleared');
  };

  $(`scan1`).onclick = scanOne;
  $(`refresh`).onclick = refreshStats;
  initMap();
  refreshStats();
}

/** Replacement for Map Auto Scraper — list IndexedDB manual scans only. */
export function mountSavedMapScans(root, tool) {
  const id = 'sms-' + Math.random().toString(36).slice(2, 6);
  root.innerHTML = '';
  const body = mountShell(root, tool, `
    <p class="lede">Lists map cells you scanned into this browser. Background visitor scraping is retired.</p>
    <div class="panel" style="padding:14px;max-width:900px">
      <div class="button-row">
        <button class="btn primary" id="${id}-refresh" type="button">Refresh list</button>
        <button class="btn secondary" id="${id}-export" type="button">Export JSON</button>
        <button class="btn ghost" id="${id}-clear" type="button">Clear all</button>
      </div>
      <div id="${id}-stats" class="note" style="margin-top:10px">Loading…</div>
      <div id="${id}-list" style="margin-top:12px"></div>
      <p class="muted" style="margin-top:10px">© OpenStreetMap contributors · scans stay on this device until you clear them.</p>
    </div>
  `);

  const $ = sid => body.querySelector('#' + id + '-' + sid);

  async function refresh() {
    const cells = await listSavedCells();
    const idb = await getIDBStats();
    $(`stats`).innerHTML = cells.length
      ? `<b>${esc(cells.length)}</b> saved cells · <b>${esc(idb.placesCount)}</b> places stored locally`
      : 'No saved scans yet. Open Map Directory and use “Scan 1 cell (local)”.';
    $(`list`).innerHTML = cells.map(c => `
      <article class="panel" style="padding:10px;margin:8px 0">
        <b>Cell ${esc(c.index)}</b>
        <div class="muted">${c.scannedAt ? esc(new Date(c.scannedAt).toLocaleString()) : 'unknown time'}
          · ${esc(c.places || 0)} places · ${esc(c.roads || 0)} roads
          ${c.lat != null ? ` · ${esc(Number(c.lat).toFixed(4))}, ${esc(Number(c.lng).toFixed(4))}` : ''}
        </div>
      </article>
    `).join('');
  }

  $(`refresh`).onclick = refresh;
  $(`export`).onclick = async () => {
    const cells = await listSavedCells();
    downloadText(JSON.stringify({ exportedAt: new Date().toISOString(), cells }, null, 2), 'megaplan-saved-map-scans.json', 'application/json');
    toast(`Exported ${cells.length} cells`);
  };
  $(`clear`).onclick = async () => {
    if (!confirm('Delete all saved map scans on this device?')) return;
    localStorage.removeItem(LS_PROGRESS);
    indexedDB.deleteDatabase(DB_NAME);
    await refresh();
    toast('Cleared');
  };
  refresh();
}

export function mountMapAutoScraper(root, tool) {
  mountSavedMapScans(root, { ...tool, title: 'Saved Map Scans' });
}

/** @param {Record<string, Function>} handlers */
export function register(handlers) {
  handlers['Map Directory — Trivandrum Massive'] = mountMapDirectory;
  handlers['Saved Map Scans'] = mountSavedMapScans;
  handlers['Map Auto Scraper — Background'] = mountMapAutoScraper;
}
