/**
 * Kerala District Lookup — read-only OSM snapshot + /api/maps geocode.
 * Replaces operator-only Kerala Expansion / 10 Day Sprint customer tools.
 */
import { esc, mountShell, toast } from './kit.js';

export const KERALA_DISTRICTS = [
  { name: 'Thiruvananthapuram', alias: 'Trivandrum', lat: 8.5241, lng: 76.9366 },
  { name: 'Kollam', alias: 'Quilon', lat: 8.8932, lng: 76.6141 },
  { name: 'Pathanamthitta', alias: '', lat: 9.2648, lng: 76.7870 },
  { name: 'Alappuzha', alias: 'Alleppey', lat: 9.4981, lng: 76.3388 },
  { name: 'Kottayam', alias: '', lat: 9.5916, lng: 76.5222 },
  { name: 'Idukki', alias: '', lat: 9.8490, lng: 76.9685 },
  { name: 'Ernakulam', alias: 'Kochi', lat: 9.9816, lng: 76.2999 },
  { name: 'Thrissur', alias: 'Trichur', lat: 10.5276, lng: 76.2144 },
  { name: 'Palakkad', alias: 'Palghat', lat: 10.7867, lng: 76.6548 },
  { name: 'Malappuram', alias: '', lat: 11.0510, lng: 76.0711 },
  { name: 'Kozhikode', alias: 'Calicut', lat: 11.2588, lng: 75.7804 },
  { name: 'Wayanad', alias: '', lat: 11.6854, lng: 76.1320 },
  { name: 'Kannur', alias: 'Cannanore', lat: 11.8745, lng: 75.3704 },
  { name: 'Kasaragod', alias: '', lat: 12.4996, lng: 74.9869 }
];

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

async function mapsPost(body) {
  const r = await fetch('/api/maps', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const j = await r.json();
  if (!r.ok) throw Error(j.error || 'Maps request failed');
  return j;
}

export function mountKeralaDistrictLookup(root, tool) {
  const id = 'kd-' + Math.random().toString(36).slice(2, 6);
  root.innerHTML = '';
  const body = mountShell(root, tool, `
    <p class="lede">Look up a Kerala district with OpenStreetMap geocoding and the published local snapshot. Read-only public data.</p>
    <div style="display:grid;grid-template-columns:minmax(260px,340px) 1fr;gap:12px;max-width:1100px">
      <aside class="panel" style="padding:12px">
        <label class="muted" for="${id}-sel">District</label>
        <select id="${id}-sel" class="sel" style="width:100%;margin-top:6px">
          ${KERALA_DISTRICTS.map((d, i) => `<option value="${i}">${esc(d.name)}${d.alias ? ` (${esc(d.alias)})` : ''}</option>`).join('')}
        </select>
        <div class="button-row" style="margin-top:10px">
          <button class="btn primary" id="${id}-go" type="button">Look up</button>
          <button class="btn secondary" id="${id}-nearby" type="button">Nearby cafes</button>
        </div>
        <div id="${id}-info" class="note" style="margin-top:12px">Pick a district.</div>
        <div id="${id}-list" style="margin-top:10px;max-height:360px;overflow:auto"></div>
        <p class="muted" style="margin-top:10px;font-size:12px">© OpenStreetMap contributors · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">ODbL</a>. Not a live business registry.</p>
      </aside>
      <div>
        <div id="${id}-map" style="height:420px;border:1px solid var(--line);border-radius:var(--radius)"></div>
        <div id="${id}-city" class="panel" style="padding:12px;margin-top:12px"></div>
      </div>
    </div>
    <style>
      @media (max-width: 840px) {
        #${id}-wrap { grid-template-columns: 1fr !important; }
      }
    </style>
  `);

  // Fix responsive wrapper: add id to grid
  const grid = body.querySelector('div[style*="grid-template-columns"]');
  if (grid) grid.id = `${id}-wrap`;

  const $ = sid => body.querySelector('#' + id + '-' + sid);
  let map = null;
  let markers = [];

  async function initMap() {
    const L = await loadLeaflet();
    map = L.map($(`map`)).setView([10.0, 76.3], 7);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© OpenStreetMap'
    }).addTo(map);
  }

  function clearMarkers() {
    markers.forEach(m => map?.removeLayer(m));
    markers = [];
  }

  async function loadCityHint(district) {
    try {
      const r = await fetch('/data/city-directory/index.json', { cache: 'no-store' });
      if (!r.ok) throw Error('City snapshot unavailable');
      const data = await r.json();
      const isTvm = /thiruvananthapuram|trivandrum/i.test(district.name);
      if (!isTvm) {
        $(`city`).innerHTML = `<b>Published city shops</b><p class="muted" style="margin:6px 0 0">The published shop sample covers Thiruvananthapuram only (${esc(data.shops?.length || 0)} shops). Other districts use live geocode / nearby via /api/maps.</p>`;
        return;
      }
      const shops = (data.shops || []).slice(0, 12);
      $(`city`).innerHTML = `
        <b>Thiruvananthapuram published shops</b>
        <p class="muted" style="margin:6px 0">${esc(data.shops?.length || 0)} shops in snapshot · ${data.indexedAt ? esc(new Date(data.indexedAt).toLocaleString()) : 'unindexed'}</p>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:8px;margin-top:8px">
          ${shops.map(s => `
            <article class="panel" style="padding:8px">
              <b>${esc(s.name || 'Unnamed')}</b>
              <div class="muted">${esc(s.kind || '')}</div>
              ${s.osmUrl || s.id ? `<a href="${esc(s.osmUrl || `https://www.openstreetmap.org/${s.id}`)}" target="_blank" rel="noopener noreferrer">OSM</a>` : ''}
            </article>
          `).join('') || '<p class="muted">No shops in snapshot.</p>'}
        </div>
      `;
    } catch (e) {
      $(`city`).textContent = e.message;
    }
  }

  async function lookup() {
    const district = KERALA_DISTRICTS[Number($(`sel`).value)] || KERALA_DISTRICTS[0];
    $(`info`).textContent = `Looking up ${district.name}…`;
    clearMarkers();
    try {
      const geo = await mapsPost({ action: 'geocode', q: `${district.name}, Kerala, India` });
      const hit = (geo.results || [])[0];
      const lat = hit ? Number(hit.lat) : district.lat;
      const lng = hit ? Number(hit.lon) : district.lng;
      if (map) {
        map.setView([lat, lng], 11);
        const L = window.L;
        const m = L.marker([lat, lng]).addTo(map);
        m.bindPopup(`<b>${esc(district.name)}</b><br>${esc(hit?.display_name || 'Approximate centre')}`).openPopup();
        markers.push(m);
      }
      $(`info`).innerHTML = `
        <b>${esc(district.name)}</b>${district.alias ? ` · ${esc(district.alias)}` : ''}<br>
        ${hit ? esc(hit.display_name) : 'Using approximate district centre'}<br>
        ${lat.toFixed(4)}, ${lng.toFixed(4)}
      `;
      await loadCityHint(district);
      toast(district.name);
    } catch (e) {
      $(`info`).textContent = e.message;
      toast(e.message);
    }
  }

  async function nearby() {
    const district = KERALA_DISTRICTS[Number($(`sel`).value)] || KERALA_DISTRICTS[0];
    $(`list`).textContent = 'Loading nearby cafes…';
    try {
      const j = await mapsPost({ action: 'nearby', lat: district.lat, lng: district.lng, type: 'cafe' });
      const els = j.elements || [];
      $(`list`).innerHTML = els.length
        ? els.slice(0, 20).map(el => `
            <div class="panel" style="padding:8px;margin:6px 0">
              <b>${esc(el.tags?.name || 'Unnamed cafe')}</b>
              <div class="muted">${el.lat ? `${Number(el.lat).toFixed(4)}, ${Number(el.lon).toFixed(4)}` : ''}</div>
            </div>
          `).join('')
        : '<p class="muted">No cafes returned for this centre (Overpass may be rate-limited).</p>';
      clearMarkers();
      if (map) {
        map.setView([district.lat, district.lng], 13);
        for (const el of els.slice(0, 20)) {
          if (el.lat == null || el.lon == null) continue;
          const m = window.L.marker([el.lat, el.lon]).addTo(map);
          m.bindPopup(esc(el.tags?.name || 'Cafe'));
          markers.push(m);
        }
      }
    } catch (e) {
      $(`list`).textContent = e.message;
    }
  }

  $(`go`).onclick = lookup;
  $(`nearby`).onclick = nearby;
  initMap().then(lookup).catch(e => { $(`info`).textContent = e.message; });
}

export function mountKeralaDirectoryFull(root, tool) {
  mountKeralaDistrictLookup(root, { ...tool, title: tool?.title?.includes('District') ? tool.title : 'Kerala District Lookup' });
}

/** @param {Record<string, Function>} handlers */
export function register(handlers) {
  handlers['Kerala District Lookup'] = mountKeralaDistrictLookup;
  handlers['Kerala Districts — Directory'] = mountKeralaDistrictLookup;
  handlers['Kerala Directory — Full Business Info'] = mountKeralaDirectoryFull;
  handlers['Kerala Expansion — 10 Day Sprint'] = mountKeralaDirectoryFull;
  handlers['Kerala AI — Map Intelligence'] = mountKeralaDirectoryFull;
  handlers['Spatial Index — Geohash Grid System'] = mountKeralaDirectoryFull;
}
