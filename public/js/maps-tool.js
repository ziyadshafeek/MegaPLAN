/**
 * MegaPLAN Maps — Leaflet + OpenStreetMap via /api/maps (Nominatim, Overpass, OSRM).
 */
import { esc, mountShell, toast } from './kit.js';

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

export function mountMaps(root, tool) {
  const id = 'maps-' + Math.random().toString(36).slice(2, 6);
  root.innerHTML = '';
  const body = mountShell(root, tool, `
    <div id="${id}-main" style="display:grid;grid-template-columns:minmax(260px,320px) 1fr;gap:0;min-height:70vh;border:1px solid var(--line);border-radius:var(--radius);overflow:hidden">
      <aside class="panel" style="padding:12px;overflow:auto;display:flex;flex-direction:column;gap:12px;border-radius:0;border:0;border-right:1px solid var(--line)">
        <div>
          <b>Search places</b>
          <p class="muted" style="margin:4px 0 8px;font-size:13px">OpenStreetMap Nominatim via /api/maps.</p>
          <div style="display:flex;gap:6px">
            <input id="${id}-search" class="field" placeholder="e.g. Trivandrum" style="flex:1">
            <button class="btn primary" id="${id}-go" type="button">Go</button>
          </div>
          <div class="button-row" style="margin-top:8px">
            <button class="btn secondary" id="${id}-loc" type="button">My location</button>
            <button class="btn ghost" id="${id}-clear" type="button">Clear</button>
          </div>
        </div>

        <div class="panel" style="padding:10px">
          <b>Places nearby</b>
          <div class="button-row" style="margin-top:6px;flex-wrap:wrap">
            <button class="btn ghost" data-near="cafe" type="button">Cafes</button>
            <button class="btn ghost" data-near="restaurant" type="button">Restaurants</button>
            <button class="btn ghost" data-near="hospital" type="button">Hospitals</button>
            <button class="btn ghost" data-near="school" type="button">Schools</button>
            <button class="btn ghost" data-near="bank" type="button">Banks</button>
            <button class="btn ghost" data-near="park" type="button">Parks</button>
          </div>
          <div id="${id}-places" style="margin-top:8px;max-height:200px;overflow:auto;font-size:13px"></div>
        </div>

        <div class="panel" style="padding:10px">
          <b>Directions</b>
          <div class="field-row" style="margin-top:6px">
            <input id="${id}-from" class="field" placeholder="From (lat,lng or place)">
            <input id="${id}-to" class="field" placeholder="To (lat,lng or place)">
          </div>
          <div class="button-row">
            <button class="btn secondary" id="${id}-route" type="button">Get route</button>
            <button class="btn ghost" id="${id}-swap" type="button">Swap</button>
          </div>
          <div id="${id}-route-info" class="muted" style="margin-top:8px;font-size:13px"></div>
        </div>

        <div class="panel" style="padding:10px">
          <b>Distance</b>
          <div class="field-row" style="margin-top:6px">
            <input id="${id}-lat1" class="num" placeholder="Lat 1" value="8.5241">
            <input id="${id}-lng1" class="num" placeholder="Lng 1" value="76.9366">
            <input id="${id}-lat2" class="num" placeholder="Lat 2" value="9.9312">
            <input id="${id}-lng2" class="num" placeholder="Lng 2" value="76.2673">
          </div>
          <button class="btn secondary" id="${id}-dist" type="button" style="margin-top:6px">Calculate distance</button>
          <div id="${id}-dist-out" style="margin-top:6px;font-size:13px"></div>
        </div>

        <p id="${id}-meta" class="note" style="font-size:12px">Map © OpenStreetMap · Leaflet · Nominatim · Overpass · OSRM</p>
      </aside>

      <div style="position:relative;min-height:400px;background:var(--paper)">
        <div id="${id}-map" style="width:100%;height:100%;min-height:70vh"></div>
        <div style="position:absolute;top:10px;right:10px;z-index:400">
          <select id="${id}-tiles" class="sel" style="width:auto">
            <option value="osm">OSM Standard</option>
            <option value="hot">OSM HOT</option>
            <option value="topo">OpenTopoMap</option>
            <option value="sat">Esri Satellite</option>
          </select>
        </div>
      </div>
    </div>
    <style>
      @media (max-width: 840px) {
        #${id}-main { grid-template-columns: 1fr !important; }
      }
    </style>
  `);

  const $ = sid => body.querySelector('#' + id + '-' + sid);
  let map = null;
  let markers = [];
  let routeLine = null;

  async function initMap() {
    const L = await loadLeaflet();
    map = L.map($(`map`)).setView([8.5241, 76.9366], 12);
    const tiles = {
      osm: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }),
      hot: L.tileLayer('https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OSM HOT' }),
      topo: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 17, attribution: '© OpenTopoMap' }),
      sat: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: '© Esri' })
    };
    tiles.osm.addTo(map);
    $(`tiles`).onchange = () => {
      Object.values(tiles).forEach(t => { if (map.hasLayer(t)) map.removeLayer(t); });
      tiles[$(`tiles`).value].addTo(map);
    };
    map.on('click', e => addMarker(e.latlng.lat, e.latlng.lng, `${e.latlng.lat.toFixed(4)}, ${e.latlng.lng.toFixed(4)}`));
  }

  function addMarker(lat, lng, popup) {
    if (!window.L || !map) return;
    const m = window.L.marker([lat, lng]).addTo(map);
    if (popup) m.bindPopup(popup).openPopup();
    markers.push(m);
    return m;
  }

  function clearMarkers() {
    markers.forEach(m => map.removeLayer(m));
    markers = [];
    if (routeLine) { map.removeLayer(routeLine); routeLine = null; }
    $(`places`).innerHTML = '';
    $(`route-info`).innerHTML = '';
  }

  async function searchPlace(query) {
    if (!query) return toast('Enter a place');
    $(`meta`).textContent = 'Searching…';
    try {
      const data = await mapsPost({ action: 'geocode', q: query });
      const results = data.results || [];
      if (!results.length) {
        $(`meta`).textContent = 'No results for ' + query;
        return;
      }
      $(`meta`).textContent = `${results.length} results for ${query}`;
      $(`places`).innerHTML = results.map((p, i) => `
        <div style="padding:6px 8px;border-bottom:1px solid var(--line);cursor:pointer" data-idx="${i}">
          <b>${esc(p.display_name.split(',').slice(0, 3).join(','))}</b><br>
          <span class="muted">${esc(p.type)} · ${Number(p.lat).toFixed(4)}, ${Number(p.lon).toFixed(4)}</span>
        </div>
      `).join('');
      $(`places`).querySelectorAll('[data-idx]').forEach(el => {
        el.onclick = () => {
          const p = results[Number(el.dataset.idx)];
          const lat = Number(p.lat);
          const lng = Number(p.lon);
          map.setView([lat, lng], 15);
          addMarker(lat, lng, esc(p.display_name));
          $(`from`).value = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
        };
      });
      const first = results[0];
      map.setView([Number(first.lat), Number(first.lon)], 14);
      addMarker(Number(first.lat), Number(first.lon), esc(first.display_name));
    } catch (e) {
      $(`meta`).textContent = 'Search failed: ' + e.message;
    }
  }

  async function findNearby(type) {
    if (!map) return toast('Map not ready');
    const { lat, lng } = map.getCenter();
    $(`places`).textContent = `Finding nearby ${type}…`;
    try {
      const data = await mapsPost({ action: 'nearby', lat, lng, type });
      const elements = data.elements || [];
      if (!elements.length) {
        $(`places`).textContent = `No ${type} within ~2 km of the map centre.`;
        return;
      }
      $(`places`).innerHTML = elements.slice(0, 20).map(el => `
        <div style="padding:6px 8px;border-bottom:1px solid var(--line)">
          <b>${esc(el.tags?.name || type)}</b><br>
          <span class="muted">${esc(el.tags?.amenity || '')}${el.lat ? ` · ${Number(el.lat).toFixed(4)}, ${Number(el.lon).toFixed(4)}` : ''}</span>
        </div>
      `).join('');
      elements.slice(0, 20).forEach(el => {
        if (el.lat && el.lon) addMarker(el.lat, el.lon, esc(el.tags?.name || type));
      });
    } catch (e) {
      $(`places`).textContent = 'Nearby search failed: ' + e.message;
    }
  }

  async function getRoute() {
    const from = $(`from`).value.trim();
    const to = $(`to`).value.trim();
    if (!from || !to) return toast('Enter from and to');
    $(`route-info`).textContent = 'Routing…';
    try {
      const data = await mapsPost({ action: 'route', from, to });
      const route = data.route;
      if (!route) throw Error('No route found');
      const coords = route.geometry.coordinates.map(c => [c[1], c[0]]);
      if (routeLine) map.removeLayer(routeLine);
      routeLine = window.L.polyline(coords, { color: '#0f7a62', weight: 5, opacity: 0.85 }).addTo(map);
      map.fitBounds(routeLine.getBounds(), { padding: [20, 20] });
      $(`route-info`).innerHTML = `<b>${(route.distance / 1000).toFixed(1)} km</b> · ${Math.floor(route.duration / 60)} min (driving, OSRM)`;
      addMarker(data.from[0], data.from[1], 'From');
      addMarker(data.to[0], data.to[1], 'To');
    } catch (e) {
      $(`route-info`).textContent = 'Route failed: ' + e.message;
    }
  }

  function calcDistance() {
    const lat1 = Number($(`lat1`).value);
    const lng1 = Number($(`lng1`).value);
    const lat2 = Number($(`lat2`).value);
    const lng2 = Number($(`lng2`).value);
    if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) return toast('Enter all lat/lng');
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    const dist = R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    $(`dist-out`).innerHTML = `<b>${dist.toFixed(2)} km</b> straight line · ${(dist * 0.621371).toFixed(2)} mi`;
  }

  $(`go`).onclick = () => searchPlace($(`search`).value.trim());
  $(`search`).addEventListener('keydown', e => { if (e.key === 'Enter') searchPlace($(`search`).value.trim()); });
  $(`loc`).onclick = () => {
    if (!navigator.geolocation) return toast('Geolocation not available');
    $(`meta`).textContent = 'Getting location…';
    navigator.geolocation.getCurrentPosition(pos => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      map.setView([lat, lng], 15);
      addMarker(lat, lng, `Accuracy ~${pos.coords.accuracy.toFixed(0)} m`);
      $(`from`).value = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
      $(`meta`).textContent = `Location ${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    }, err => { $(`meta`).textContent = 'Location failed: ' + err.message; });
  };
  $(`clear`).onclick = clearMarkers;
  body.querySelectorAll('[data-near]').forEach(b => { b.onclick = () => findNearby(b.dataset.near); });
  $(`route`).onclick = getRoute;
  $(`swap`).onclick = () => { const f = $(`from`).value; $(`from`).value = $(`to`).value; $(`to`).value = f; };
  $(`dist`).onclick = calcDistance;
  initMap();
}

/** @param {Record<string, Function>} handlers */
export function register(handlers) {
  handlers['Maps'] = mountMaps;
}
