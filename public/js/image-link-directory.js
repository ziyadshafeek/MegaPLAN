/**
 * Reviewed Image Link Directory — read-only search of human-approved link metadata.
 * Never stores or embeds image bytes; only published URLs + license/attribution.
 */
import { esc, mountShell, toast } from './kit.js';

export function mountImageLinkDirectory(root, tool) {
  const body = mountShell(root, tool, `
    <p class="note">Only human-reviewed, licensed, non-explicit Wikimedia <b>links</b> appear here. Unreviewed candidates are never published. No image files are stored on MegaPLAN.</p>
    <div class="field-row" style="margin:12px 0">
      <input id="il-q" class="field" type="search" placeholder="Filter by title, creator, or license" aria-label="Filter reviewed image links" style="flex:1">
      <button id="il-refresh" class="btn secondary" type="button">Refresh</button>
    </div>
    <div id="il-stats" class="muted" style="margin-bottom:8px"></div>
    <div id="il-results" class="a-list" role="status" aria-live="polite"></div>
    <pre id="tool-out" class="out hidden"></pre>
  `);
  const $ = id => body.querySelector('#' + id);
  let items = [];

  async function load() {
    $('il-stats').textContent = 'Loading reviewed links…';
    $('il-results').innerHTML = '';
    try {
      const r = await fetch('/data/image-links/index.json', { cache: 'no-store' });
      if (!r.ok) throw Error('Could not load the reviewed image-link index.');
      const data = await r.json();
      items = Array.isArray(data.items) ? data.items : [];
      $('il-stats').textContent = items.length
        ? `${items.length} reviewed link(s). ${data.reviewPolicy || ''}`.trim()
        : 'No reviewed links published yet. Candidates stay private until a human approves them.';
      render();
    } catch (e) {
      $('il-stats').textContent = e.message;
      toast(e.message);
    }
  }

  function render() {
    const q = ($('il-q').value || '').trim().toLowerCase();
    const hits = !q ? items : items.filter(it =>
      `${it.title || ''} ${it.creator || ''} ${it.license || ''} ${it.url || it.landingUrl || ''}`.toLowerCase().includes(q)
    );
    if (!hits.length) {
      $('il-results').innerHTML = `<p class="muted" style="padding:12px">${items.length ? 'No matches for that filter.' : 'Empty index — nothing to show.'}</p>`;
      return;
    }
    $('il-results').innerHTML = hits.slice(0, 80).map(it => {
      const href = esc(it.landingUrl || it.url || '#');
      const title = esc(it.title || 'Untitled');
      const meta = esc([it.creator, it.license].filter(Boolean).join(' · ') || 'Licensed Wikimedia link');
      return `<a class="a-row" href="${href}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;color:inherit">
        <span><b>${title}</b><div class="muted">${meta}</div></span>
      </a>`;
    }).join('');
  }

  $('il-refresh').onclick = load;
  $('il-q').oninput = render;
  load();
}

export function register(handlers) {
  handlers['Reviewed Image Link Directory'] = (root, tool) => mountImageLinkDirectory(root, tool);
}
