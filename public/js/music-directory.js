/**
 * Music Directory — browse and search the published metadata snapshot,
 * with on-demand public MusicBrainz search when the snapshot has no match.
 */
import { esc, mountShell, toast } from './kit.js';

const LANGS = [
  ['all', 'All'],
  ['malayalam', 'Malayalam'],
  ['hindi', 'Hindi'],
  ['tamil', 'Tamil'],
  ['telugu', 'Telugu'],
  ['kannada', 'Kannada'],
  ['bengali', 'Bengali'],
  ['marathi', 'Marathi'],
  ['punjabi', 'Punjabi'],
  ['gujarati', 'Gujarati'],
  ['urdu', 'Urdu']
];

export function mountMusicDirectory(root, tool) {
  const id = 'md-' + Math.random().toString(36).slice(2, 6);
  root.innerHTML = '';
  const body = mountShell(root, tool, `
    <p class="note">Metadata only. This is an openly licensed MusicBrainz and Wikidata sample focused on Malayalam and Indian music. It is not a full Spotify catalogue, and it is not Trivandrum venue data. No audio files are stored.</p>
    <div class="panel" style="margin-top:12px">
      <b>Language</b>
      <div class="chip-row" id="${id}-langs">
        ${LANGS.map(([value, label], i) => `<button class="btn ${i === 0 ? 'primary' : 'ghost'}" type="button" data-lang="${value}">${label}</button>`).join('')}
      </div>
      <label class="field-label" for="${id}-q">Search recordings
        <input id="${id}-q" class="field" placeholder="Title, artist, or album">
      </label>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px">
        <button class="btn primary" id="${id}-search" type="button">Search</button>
        <button class="btn secondary" id="${id}-browse" type="button">Browse snapshot</button>
      </div>
    </div>
    <div class="panel" style="margin-top:12px">
      <b>Published snapshot</b>
      <div id="${id}-progress" class="note" style="margin-top:6px">Loading…</div>
    </div>
    <p id="${id}-info" class="muted" style="margin-top:12px">Choose a language and browse, or search by name.</p>
    <div id="${id}-tracks" style="margin-top:12px;display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px"></div>
    <div id="${id}-pager" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px">
      <button class="btn ghost" id="${id}-prev" type="button">Previous page</button>
      <button class="btn ghost" id="${id}-next" type="button">Next page</button>
    </div>
    <p class="muted" style="margin-top:10px">MusicBrainz and Wikidata supply the published names. Spotify search links, when shown, are unverified shortcuts.</p>
  `);

  const $ = sid => body.querySelector('#' + id + '-' + sid);
  let lang = 'all';
  let offset = 0;
  let nextOffset = null;
  let mode = 'browse';

  function setLangButtons() {
    body.querySelectorAll('[data-lang]').forEach(btn => {
      const active = btn.dataset.lang === lang;
      btn.classList.toggle('primary', active);
      btn.classList.toggle('ghost', !active);
    });
  }

  function linkHtml(t) {
    const mb = t.musicbrainzUrl || (/musicbrainz\.org/i.test(t.external_url || '') ? t.external_url : '');
    const wd = t.wikidataUrl || t.wikidata_url || (/wikidata\.org/i.test(t.external_url || '') ? t.external_url : '');
    const parts = [];
    if (mb) parts.push(`<a href="${esc(mb)}" target="_blank" rel="noopener noreferrer">MusicBrainz</a>`);
    if (wd) parts.push(`<a href="${esc(wd)}" target="_blank" rel="noopener noreferrer">Wikidata</a>`);
    return parts.join(' · ');
  }

  function setPagerVisible(show) {
    $(`pager`).style.display = show ? 'flex' : 'none';
  }

  function renderTracks(tracks, emptyText) {
    $(`tracks`).innerHTML = tracks.map(t => `
      <article class="panel" style="padding:10px">
        <b>${esc(t.name || 'Unnamed')}</b>
        <div class="muted" style="margin-top:4px">${esc(t.artists || '')}${t.album ? ` · ${esc(t.album)}` : ''}${t.language ? ` · ${esc(t.language)}` : ''}</div>
        ${linkHtml(t)}
        ${t.spotifySearchUrl ? ` · <a href="${esc(t.spotifySearchUrl)}" target="_blank" rel="noopener noreferrer">Search Spotify (unverified)</a>` : ''}
      </article>
    `).join('') || `<p class="muted">${esc(emptyText)}</p>`;
  }

  async function updateProgress() {
    try {
      const r = await fetch('/api/music-directory?action=stats');
      const j = await r.json();
      if (!j.ok) throw Error(j.error || 'Stats unavailable');
      const idx = j.index || {};
      const shards = idx.coverage?.shards || (Array.isArray(j.shardManifest) ? j.shardManifest.length : null);
      $(`progress`).innerHTML = `<b>${esc(idx.totalTracks || 0)}</b> recordings in the published snapshot` +
        (shards ? ` · ${esc(shards)} shards` : '') +
        (idx.lastScannedAt ? ` · last ${esc(new Date(idx.lastScannedAt).toLocaleString())}` : '');
    } catch (e) {
      $(`progress`).textContent = e.message;
    }
  }

  async function browse(next = 0) {
    mode = 'browse';
    offset = Math.max(0, next);
    setPagerVisible(true);
    $(`info`).textContent = 'Loading published recordings…';
    renderTracks([], 'Loading…');
    try {
      const params = new URLSearchParams({ action: 'browse', lang, offset: String(offset) });
      const r = await fetch(`/api/music-directory?${params}`);
      const j = await r.json();
      if (!r.ok || !j.ok) throw Error(j.error || 'Browse unavailable');
      nextOffset = j.nextOffset;
      const tracks = j.results || [];
      const langLabel = (LANGS.find(([value]) => value === lang) || [lang, lang])[1];
      const scope = lang === 'all' ? 'in the published snapshot' : `in ${langLabel}`;
      $(`info`).textContent = `${j.total || 0} recordings ${scope} · showing ${tracks.length} from offset ${offset}`;
      renderTracks(tracks, lang === 'all' ? 'No recordings in the published snapshot.' : 'No recordings in this language.');
    } catch (e) {
      $(`info`).textContent = `Browse failed: ${e.message}`;
      renderTracks([], 'No recordings to show.');
    }
  }

  async function search(term) {
    if (!term) return toast('Enter a search term');
    mode = 'search';
    nextOffset = null;
    setPagerVisible(false);
    $(`info`).textContent = `Searching for “${term}”…`;
    renderTracks([], 'Searching…');
    try {
      const params = new URLSearchParams({ action: 'search', q: term, lang });
      const local = await fetch(`/api/music-directory?${params}`);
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
      renderTracks(tracks.slice(0, 20), 'No tracks found.');
    } catch (e) {
      $(`info`).textContent = `Search failed: ${e.message}`;
      renderTracks([], 'No tracks found.');
    }
  }

  body.querySelectorAll('[data-lang]').forEach(btn => {
    btn.onclick = () => {
      lang = btn.dataset.lang || 'all';
      setLangButtons();
      if (mode === 'search' && $(`q`).value.trim()) search($(`q`).value.trim());
      else browse(0);
    };
  });
  $(`search`).onclick = () => search($(`q`).value.trim());
  $(`browse`).onclick = () => browse(0);
  $(`prev`).onclick = () => { if (mode === 'browse') browse(Math.max(0, offset - 24)); };
  $(`next`).onclick = () => { if (mode === 'browse' && nextOffset != null) browse(nextOffset); };
  $(`q`).addEventListener('keydown', e => { if (e.key === 'Enter') search($(`q`).value.trim()); });
  updateProgress();
  browse(0);
}

/** @param {Record<string, Function>} handlers */
export function register(handlers) {
  handlers['Music Directory — Worldwide Open Search'] = mountMusicDirectory;
  handlers['Music Directory'] = mountMusicDirectory;
}
