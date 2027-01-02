/**
 * Public web / domain checks only. No locating, tracking, or profiling private individuals.
 */
import { esc, mountShell, setOut, toast } from './kit.js';

const PLATFORMS = [
  { name: 'GitHub', url: 'https://github.com/{username}' },
  { name: 'Reddit', url: 'https://www.reddit.com/user/{username}/' },
  { name: 'YouTube', url: 'https://www.youtube.com/@{username}' },
  { name: 'Twitter/X', url: 'https://x.com/{username}' },
  { name: 'Instagram', url: 'https://www.instagram.com/{username}/' },
  { name: 'Medium', url: 'https://medium.com/@{username}' },
  { name: 'Pinterest', url: 'https://www.pinterest.com/{username}/' },
  { name: 'Twitch', url: 'https://www.twitch.tv/{username}' },
  { name: 'Vimeo', url: 'https://vimeo.com/{username}' },
  { name: 'SoundCloud', url: 'https://soundcloud.com/{username}' },
  { name: 'Keybase', url: 'https://keybase.io/{username}' },
  { name: 'ProductHunt', url: 'https://www.producthunt.com/@{username}' }
];

async function inspectMeta(url) {
  const r = await fetch('/api/inspect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'metadata', url })
  });
  const j = await r.json();
  if (!r.ok) throw Error(j.error || 'Lookup failed');
  return j;
}

export function mountInstagramOSINT(root, tool) {
  const id = 'ig-' + Math.random().toString(36).slice(2, 6);
  root.innerHTML = '';
  const body = mountShell(root, tool, `
    <p class="lede">Checks whether a public profile URL responds. No login, no private data.</p>
    <div class="field-row" style="margin-top:8px;max-width:720px">
      <input id="${id}-user" class="field" placeholder="Username without @" style="grid-column:span 2">
      <button class="btn primary" id="${id}-check" type="button">Check Instagram URL</button>
    </div>
    <div class="button-row">
      <button class="btn secondary" id="${id}-all" type="button">Check common platforms</button>
      <button class="btn ghost" id="${id}-copy" type="button">Copy results</button>
    </div>
    <p id="${id}-meta" class="note" style="margin-top:12px">Public HTTP checks only. Sites may show a login wall even for public pages.</p>
    <div id="${id}-results" style="margin-top:12px;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px"></div>
    <pre id="tool-out" class="out" style="margin-top:12px;min-height:100px"></pre>
  `);

  const $ = sid => body.querySelector('#' + id + '-' + sid);

  async function checkPlatform(platform, username) {
    const url = platform.url.replace('{username}', encodeURIComponent(username));
    try {
      const j = await inspectMeta(url);
      // Many profile sites return HTTP 200 (or a login wall) for ANY username,
      // so a bare 200 here is "responds, unconfirmed" — never "found".
      const exists = j.status === 404 ? false : null;
      return { platform: platform.name, url, exists, status: j.status, title: j.title };
    } catch (e) {
      return { platform: platform.name, url, exists: null, status: e.message };
    }
  }

  async function checkInstagram(username) {
    if (!username) return toast('Enter a username');
    const url = `https://www.instagram.com/${encodeURIComponent(username)}/`;
    $(`meta`).textContent = 'Checking…';
    try {
      const j = await inspectMeta(url);
      const exists = j.status === 404 ? false : null; // login wall / shell proves nothing
      setOut(body, [
        `Instagram: ${username}`,
        `URL: ${url}`,
        `Status: ${j.status}`,
        `Title: ${j.title || '(none)'}`,
        `Public profile confirmed: ${exists === false ? 'no (404)' : 'unknown — Instagram shows a login wall / shell page for real and fake usernames alike'}`,
        '',
        'Public URL check only. Open the link yourself to confirm.'
      ].join('\n'));
      $(`results`).innerHTML = `
        <div class="panel" style="padding:10px">
          <b>Instagram</b> · ${exists === false ? 'Not found (404)' : 'Unknown (login wall)'}<br>
          <a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>
        </div>`;
    } catch (e) {
      setOut(body, `Check failed: ${e.message}\nURL: ${url}`);
      $(`results`).innerHTML = `<div class="panel" style="padding:10px"><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a></div>`;
    }
  }

  async function checkAll(username) {
    if (!username) return toast('Enter a username');
    $(`meta`).textContent = `Checking ${PLATFORMS.length} platforms…`;
    const results = [];
    // Evidence-based backend check for the platforms it knows; the rest get
    // an honest "responds, unconfirmed" from the metadata probe below.
    const backend = { GitHub: 'github', Reddit: 'reddit', YouTube: 'youtube', 'Twitter/X': 'twitter', Instagram: 'instagram', Medium: 'medium', Pinterest: 'pinterest', Twitch: 'twitch', Vimeo: 'vimeo' };
    try {
      const r = await fetch('/api/osint', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, platforms: Object.values(backend) })
      });
      const j = await r.json();
      if (r.ok) {
        for (const x of j.results || []) {
          const name = Object.keys(backend).find(k => backend[k] === x.platform) || x.platform;
          results.push({ platform: name, url: x.url, exists: x.exists, status: x.status });
        }
      }
    } catch { /* fall through to per-platform probes */ }
    for (const plat of PLATFORMS) {
      if (results.some(x => x.platform === plat.name)) continue;
      const res = await checkPlatform(plat, username);
      results.push(res);
      $(`results`).innerHTML = results.map(r => `
        <div class="panel" style="padding:8px">
          <b>${esc(r.platform)}</b> · ${r.exists === true ? 'found' : r.exists === false ? 'not found' : 'unknown'}<br>
          <a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer" style="font-size:12px;word-break:break-all">${esc(r.url)}</a>
        </div>
      `).join('');
      await new Promise(r => setTimeout(r, 250));
    }
    const found = results.filter(r => r.exists).length;
    setOut(body, `Username: ${username}\nChecked: ${results.length}\nConfirmed: ${found}\n\n` +
      results.map(r => `${r.platform}: ${r.exists ? 'FOUND' : r.exists === false ? 'not found' : 'unknown'} — ${r.url}`).join('\n'));
    $(`meta`).textContent = `Done — ${found}/${results.length} confirmed. "unknown" sites block bots or return the same page for every username; confirm by opening links.`;
  }

  $(`check`).onclick = () => checkInstagram($(`user`).value.trim().replace(/^@/, ''));
  $(`all`).onclick = () => checkAll($(`user`).value.trim().replace(/^@/, ''));
  $(`copy`).onclick = async () => {
    const txt = body.querySelector('#tool-out')?.textContent || '';
    if (!txt) return toast('Nothing to copy');
    await navigator.clipboard.writeText(txt);
    toast('Copied');
  };
  $(`user`).addEventListener('keydown', e => {
    if (e.key === 'Enter') checkInstagram($(`user`).value.trim().replace(/^@/, ''));
  });
}

export function mountOSINTAdvanced(root, tool) {
  const id = 'osint-' + Math.random().toString(36).slice(2, 6);
  root.innerHTML = '';
  const body = mountShell(root, tool, `
    <p class="lede">Public username URL checks, page metadata, and domain DNS/TLS. No private-person tracking.</p>
    <div class="field-row" style="margin-top:8px;max-width:820px">
      <input id="${id}-user" class="field" placeholder="Username, URL, or domain">
      <select id="${id}-type" class="sel">
        <option value="username">Username on platforms</option>
        <option value="url">URL metadata</option>
        <option value="domain">Domain DNS / TLS</option>
      </select>
      <button class="btn primary" id="${id}-run" type="button">Run check</button>
    </div>
    <div class="button-row">
      <button class="btn secondary" data-fill="nasa" type="button">Sample: nasa</button>
      <button class="btn secondary" data-fill="github" type="button">Sample: github</button>
      <button class="btn ghost" id="${id}-copy" type="button">Copy</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px;min-height:180px"></pre>
    <div id="${id}-extra" style="margin-top:12px"></div>
  `);

  const $ = sid => body.querySelector('#' + id + '-' + sid);

  async function run() {
    const input = $(`user`).value.trim();
    const type = $(`type`).value;
    if (!input) return setOut(body, 'Enter a username, URL, or domain');

    if (type === 'username') {
      const username = input.replace(/^@/, '');
      if (!/^[a-zA-Z0-9._-]{1,30}$/.test(username)) {
        return setOut(body, 'Username must be letters, numbers, ., _, - (max 30).');
      }
      setOut(body, `Checking ${username}…`);
      try {
        const r = await fetch('/api/osint', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, platforms: ['github', 'reddit', 'youtube', 'twitter', 'instagram', 'medium'] })
        });
        const j = await r.json();
        if (!r.ok) throw Error(j.error || 'OSINT failed');
        setOut(body, `Username: ${j.username}\nChecked: ${j.checked}\nFound: ${j.found}\n\n` +
          (j.results || []).map(x => `${x.platform}: ${x.exists ? 'FOUND' : x.exists === false ? 'not found' : 'unknown'} (${x.status}) — ${x.url}`).join('\n') +
          `\n\n${j.note || ''}`);
        $(`extra`).innerHTML = (j.results || []).map(x => `
          <div class="panel" style="padding:8px;margin:6px 0">
            <b>${esc(x.platform)}</b> · <a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.url)}</a>
          </div>
        `).join('');
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
      }
      return;
    }

    if (type === 'url') {
      try {
        const url = input.startsWith('http') ? input : 'https://' + input;
        const j = await inspectMeta(url);
        setOut(body, `URL: ${j.finalUrl}\nStatus: ${j.status}\nTitle: ${j.title}\nContent-Type: ${j.contentType}\n\nHeaders:\n${JSON.stringify(j.headers, null, 2).slice(0, 2000)}`);
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
      }
      return;
    }

    try {
      const domain = input.replace(/^https?:\/\//, '').split('/')[0];
      const [dnsRes, tlsRes] = await Promise.all([
        fetch('/api/inspect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'dns', host: domain }) }).then(r => r.json()),
        fetch('/api/inspect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'tls', host: domain }) }).then(r => r.json())
      ]);
      setOut(body, `Domain: ${domain}\n\nDNS:\n${JSON.stringify(dnsRes, null, 2)}\n\nTLS:\n${JSON.stringify(tlsRes, null, 2)}\n\nWHOIS is not proxied here — use a public WHOIS service if needed.`);
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  }

  $(`run`).onclick = run;
  $(`copy`).onclick = async () => {
    const txt = body.querySelector('#tool-out')?.textContent || '';
    if (!txt) return toast('Nothing to copy');
    await navigator.clipboard.writeText(txt);
    toast('Copied');
  };
  body.querySelectorAll('[data-fill]').forEach(b => {
    b.onclick = () => { $(`user`).value = b.dataset.fill; $(`type`).value = 'username'; };
  });
  $(`user`).addEventListener('keydown', e => { if (e.key === 'Enter') run(); });
}

/** @param {Record<string, Function>} handlers */
export function register(handlers) {
  handlers['Instagram OSINT Checker'] = mountInstagramOSINT;
  handlers['OSINT Advanced'] = mountOSINTAdvanced;
}
