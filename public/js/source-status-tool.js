import { esc, mountShell } from './kit.js';

export function mountSourceStatus(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Coverage of published snapshots only. Job success is not worldwide completeness.</p>
    <button id="status-refresh" class="btn secondary" type="button">Refresh coverage</button>
    <div id="status-grid" aria-live="polite" style="margin-top:16px;max-width:900px"></div>
  `);
  const out = body.querySelector('#status-grid');

  async function refresh() {
    out.textContent = 'Reading source status…';
    try {
      const response = await fetch('/api/source-status');
      const data = await response.json();
      if (!response.ok) throw Error(data.error || 'Status unavailable');
      const s = data.sources;
      const rows = [
        ['Recording names', `${s.worldwideSongNames.indexed} MusicBrainz CC0 names · ${s.worldwideSongNames.coverage}. Not Spotify’s full catalogue.`, s.worldwideSongNames.lastSuccessAt],
        ['Map places', `${s.localMap.cells} OSM cells · ${s.localMap.placeOccurrences} place occurrences.`, s.localMap.lastSuccessAt],
        ['Trivandrum shops / music places', `${s.trivandrumPlaces.localShops} shops · ${s.trivandrumPlaces.localMusicPlaces} music places.`, null],
        ['Product catalog', `${s.retailerProducts.indexed} open-metadata rows. ${s.retailerProducts.provider}. No invented retail prices.`, s.retailerProducts.lastSuccessAt],
        ['Image links', `${s.imageLinks.candidateLinks} candidates · ${s.imageLinks.publicReviewedLinks} approved. No image bytes stored.`, null],
        ['Research helpers', `Wikipedia ${s.research.wikipedia}; broader web ${s.research.braveSearch}; Openverse ${s.research.openverse}.`, null]
      ];
      out.innerHTML = rows.map(([name, detail, last]) => `
        <div class="panel" style="padding:12px;margin:8px 0">
          <b>${esc(name)}</b>
          <p style="margin:6px 0">${esc(detail)}</p>
          <small class="muted">${last ? `Last verified: ${esc(last)}` : 'Limited coverage or no successful refresh yet.'}</small>
        </div>
      `).join('') + `<p class="muted">${esc(data.note)}</p>`;
    } catch (error) {
      out.textContent = error.message;
    }
  }

  body.querySelector('#status-refresh').onclick = refresh;
  refresh();
}

/** @param {Record<string, Function>} handlers */
export function register(handlers) {
  handlers['Data Sources — Coverage & Health'] = mountSourceStatus;
}
