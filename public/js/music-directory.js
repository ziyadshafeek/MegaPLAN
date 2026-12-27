/**
 * Music Directory — published MusicBrainz snapshot + on-demand public search.
 */
import { esc, mountShell, toast } from './kit.js';

export function mountMusicDirectory(root, tool) {
  const id = 'md-' + Math.random().toString(36).slice(2, 6);
  root.innerHTML = '';
  const body = mountShell(root, tool, `
    <div style="display:grid;grid-template-columns:minmax(260px,340px) 1fr;gap:0;min-height:70vh;border:1px solid var(--line);border-radius:var(--radius);overflow:hidden;max-width:1100px">
      <aside class="panel" style="padding:12px;overflow:auto;display:flex;flex-direction:column;gap:12px;border-radius:0;border:0;border-right:1px solid var(--line)">
        <div>
          <b>Music metadata search</b>
          <p class="muted" style="margin:4px 0 8px;font-size:13px">MusicBrainz recording names — not a Spotify catalogue dump, and not Trivandrum venue data.</p>
          <div style="display:flex;gap:6px;margin-top:6px">
            <input id="${id}-q" class="field" placeholder="Search recordings…" style="flex:1">
            <button class="btn primary" id="${id}-search" type="button">Search</button>
          </div>
        </div>
        <div class="panel" style="padding:10px">
          <b>Published snapshot</b>
          <div id="${id}-progress" class="note" style="margin-top:6px">Loading…</div>
        </div>
        <p id="${id}-log" class="note" style="font-size:12px">Empty results mean no verified match — rows are never invented.</p>
      </aside>
      <div style="padding:12px;overflow:auto;background:var(--paper-2)">
        <div id="${id}-info" class="muted">Enter a search term.</div>
        <div id="${id}-tracks" style="margin-top:12px;display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px"></div>
      </div>
    </div>
    <p class="muted" style="margin-top:10px;max-width:1100px">MusicBrainz CC0 metadata. Spotify search links are unverified shortcuts when present.</p>
  `);

  const $ = sid => body.querySelector('#' + id + '-' + sid);

  async function updateProgress() {
    try {
      const r = await fetch('/api/music-directory?action=stats');
      const j = await r.json();
      if (!j.ok) throw Error(j.error || 'Stats unavailable');
      const idx = j.index || {};
      $(`progress`).innerHTML = `<b>${esc(idx.totalTracks || 0)}</b> tracks in snapshot` +
        (idx.lastScannedAt ? ` · last ${esc(new Date(idx.lastScannedAt).toLocaleString())}` : '');
    } catch (e) {
      $(`progress`).textContent = e.message;
    }
  }

  async function search(term) {
    if (!term) return toast('Enter a search term');
    $(`info`).textContent = `Searching for “${term}”…`;
    try {
      const local = await fetch(`/api/music-directory?action=search&q=${encodeURIComponent(term)}`);
      const localData = await local.json();
      let tracks = local.ok ? (localData.results || []) : [];
      let origin = 'published snapshot';
      if (!tracks.length) {
        const live = await fetch(`/api/open-music?q=${encodeURIComponent(term)}`);
        const liveData = await live.json();
        if (!live.ok) throw Error(liveData.error || 'Open music search unavailable');
        tracks = liveData.results || [];
        origin = liveData.source || 'MusicBrainz live search';
      }
      $(`info`).textContent = `${tracks.length} matches from ${origin}`;
      $(`tracks`).innerHTML = tracks.slice(0, 20).map(t => `
        <article class="panel" style="padding:10px">
          <b>${esc(t.name || 'Unnamed')}</b>
          <div class="muted" style="margin-top:4px">${esc(t.artists || '')}${t.album ? ` · ${esc(t.album)}` : ''}</div>
          ${t.external_url ? `<a href="${esc(t.external_url)}" target="_blank" rel="noopener noreferrer">MusicBrainz</a>` : ''}
          ${t.spotifySearchUrl ? ` · <a href="${esc(t.spotifySearchUrl)}" target="_blank" rel="noopener noreferrer">Search Spotify (unverified)</a>` : ''}
        </article>
      `).join('') || '<p class="muted">No tracks found.</p>';
    } catch (e) {
      $(`info`).textContent = `Search failed: ${e.message}`;
    }
  }

  $(`search`).onclick = () => search($(`q`).value.trim());
  $(`q`).addEventListener('keydown', e => { if (e.key === 'Enter') search($(`q`).value.trim()); });
  updateProgress();
}

/** @param {Record<string, Function>} handlers */
export function register(handlers) {
  handlers['Music Directory — Worldwide Open Search'] = mountMusicDirectory;
  handlers['Music Directory'] = mountMusicDirectory;
}
