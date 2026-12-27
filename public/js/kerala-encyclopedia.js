/**
 * Kerala Encyclopedia — browse Wikidata + Wikipedia extracts by kind / search.
 */
import { esc, mountShell, toast } from './kit.js';

const KINDS = ['district', 'town', 'landmark', 'temple', 'river', 'institution'];

export function mountKeralaEncyclopedia(root, tool) {
  const id = 'ke-' + Math.random().toString(36).slice(2, 6);
  root.innerHTML = '';
  const body = mountShell(root, tool, `
    <p class="lede" style="margin-top:0">Open encyclopedic notes for Kerala from Wikidata and English Wikipedia extracts. Not a government registry.</p>
    <div class="panel" style="padding:14px;max-width:960px">
      <div class="chip-row" id="${id}-kinds" style="display:flex;flex-wrap:wrap;gap:8px"></div>
      <div class="field-row" style="margin-top:12px">
        <input id="${id}-q" class="field" placeholder="Search names and summaries">
        <button class="btn primary" id="${id}-search" type="button">Search</button>
        <button class="btn secondary" id="${id}-browse" type="button">Browse kind</button>
      </div>
      <div id="${id}-stats" class="note" style="margin-top:10px">Loading…</div>
      <div id="${id}-results" style="margin-top:12px"></div>
      <p class="muted" style="margin-top:12px">Attribution: Wikidata (CC0) · Wikipedia extracts (CC BY-SA).</p>
    </div>
  `);

  const $ = sid => body.querySelector('#' + id + '-' + sid);
  let kind = 'district';

  function setKindButtons() {
    $(`kinds`).innerHTML = KINDS.map(k =>
      `<button class="btn ${k === kind ? 'primary' : 'ghost'}" type="button" data-kind="${esc(k)}">${esc(k)}</button>`
    ).join('');
    $(`kinds`).querySelectorAll('[data-kind]').forEach(btn => {
      btn.onclick = () => {
        kind = btn.dataset.kind;
        setKindButtons();
        browse();
      };
    });
  }

  function renderEntities(rows, empty) {
    $(`results`).innerHTML = rows.length
      ? rows.map(e => `
        <article class="panel" style="padding:12px;margin:8px 0">
          <b>${esc(e.name || e.id)}</b>
          <div class="muted">${esc(e.kind || '')}${e.id ? ` · ${esc(e.id)}` : ''}</div>
          ${e.summary ? `<p style="margin:8px 0 0">${esc(e.summary)}</p>` : '<p class="muted" style="margin:8px 0 0">No summary stored yet.</p>'}
          <div class="muted" style="margin-top:8px">
            ${e.wikidataUrl ? `<a href="${esc(e.wikidataUrl)}" target="_blank" rel="noopener noreferrer">Wikidata</a>` : ''}
            ${e.wikipediaUrl ? ` · <a href="${esc(e.wikipediaUrl)}" target="_blank" rel="noopener noreferrer">Wikipedia</a>` : ''}
            ${e.attribution ? ` · ${esc(e.attribution)}` : ''}
          </div>
        </article>
      `).join('')
      : `<p class="muted">${esc(empty || 'No entries.')}</p>`;
  }

  async function refreshStats() {
    try {
      const r = await fetch('/api/kerala-encyclopedia?action=stats');
      const j = await r.json();
      if (!r.ok) throw Error(j.error || 'Stats failed');
      if (j.empty) {
        $(`stats`).textContent = 'Encyclopedia snapshot not published yet.';
        return;
      }
      const parts = Object.entries(j.kinds || {}).map(([k, meta]) =>
        `${k}: ${meta.count || 0}${meta.withSummary != null ? ` (${meta.withSummary} summaries)` : ''}`
      );
      $(`stats`).innerHTML = parts.length
        ? `Kinds — ${esc(parts.join(' · '))}${j.lastScannedAt ? ` · last ${esc(new Date(j.lastScannedAt).toLocaleString())}` : ''}`
        : 'No kinds published yet.';
    } catch (e) {
      $(`stats`).textContent = e.message;
    }
  }

  async function browse() {
    $(`results`).textContent = 'Loading…';
    try {
      const r = await fetch(`/api/kerala-encyclopedia?action=list&kind=${encodeURIComponent(kind)}&limit=60`);
      const j = await r.json();
      if (!r.ok) throw Error(j.error || 'List failed');
      renderEntities(j.entities || [], `No ${kind} entries yet.`);
    } catch (e) {
      $(`results`).textContent = e.message;
      toast(e.message);
    }
  }

  async function search() {
    const q = $(`q`).value.trim();
    if (!q) return toast('Enter a search term');
    $(`results`).textContent = 'Searching…';
    try {
      const r = await fetch(`/api/kerala-encyclopedia?action=search&q=${encodeURIComponent(q)}&kind=${encodeURIComponent(kind)}&limit=40`);
      const j = await r.json();
      if (!r.ok) throw Error(j.error || 'Search failed');
      renderEntities(j.results || [], 'No matches.');
    } catch (e) {
      $(`results`).textContent = e.message;
      toast(e.message);
    }
  }

  $(`search`).onclick = search;
  $(`browse`).onclick = browse;
  setKindButtons();
  refreshStats();
  browse();
}

export function register(handlers) {
  handlers['Kerala Encyclopedia'] = mountKeralaEncyclopedia;
}
