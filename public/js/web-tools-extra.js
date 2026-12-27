/**
 * Web tools replacements (WS-J §3.1):
 * - Connection Information (was Network Speed Test Interface)
 * - Public Page Text Extractor (was Webpage Asset Saver)
 */
import { downloadText, esc, inspect, mountShell, setOut, toast } from './kit.js';

function connectionSnapshot() {
  const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;
  return {
    online: navigator.onLine,
    effectiveType: c?.effectiveType || null,
    downlinkMbps: typeof c?.downlink === 'number' ? c.downlink : null,
    deviceRttMs: typeof c?.rtt === 'number' ? c.rtt : null,
    saveData: c?.saveData ?? null
  };
}

function renderConnPanel(el, snap, probe) {
  const rows = [
    ['Browser online', snap.online ? 'yes' : 'no'],
    ['Network type (if reported)', snap.effectiveType || 'not reported'],
    ['Downlink estimate (if reported)', snap.downlinkMbps != null ? `${snap.downlinkMbps} Mbps` : 'not reported'],
    ['Device RTT (if reported)', snap.deviceRttMs != null ? `${snap.deviceRttMs} ms` : 'not reported'],
    ['Data saver', snap.saveData == null ? 'not reported' : (snap.saveData ? 'on' : 'off')]
  ];
  if (probe) {
    rows.push(
      ['Probe URL', probe.url],
      ['HTTP status', String(probe.status ?? '—')],
      ['Page title', probe.title || '—'],
      ['Round-trip (this request)', `${probe.rttMs} ms`],
      ['Final URL', probe.finalUrl || '—']
    );
  }
  el.innerHTML = rows.map(([k, v]) =>
    `<div class="panel" style="padding:10px;margin:0 0 8px"><b>${esc(k)}</b><div class="muted" style="margin-top:4px;word-break:break-all">${esc(v)}</div></div>`
  ).join('');
}

export function mountConnectionInformation(root, tool) {
  const id = 'ci-' + Math.random().toString(36).slice(2, 6);
  root.innerHTML = '';
  const body = mountShell(root, tool, `
    <p class="lede">Shows what this browser knows about the connection, and measures round-trip time to a public URL you paste. This is not a bandwidth speed test.</p>
    <div class="panel" style="padding:14px;max-width:720px">
      <label class="muted" for="${id}-url">Public URL to probe</label>
      <div class="field-row" style="margin-top:6px">
        <input id="${id}-url" class="field" type="url" placeholder="https://example.com" value="https://example.com" autocomplete="off">
        <button class="btn primary" id="${id}-probe" type="button">Measure RTT</button>
        <button class="btn secondary" id="${id}-refresh" type="button">Refresh local</button>
      </div>
      <p class="note" style="margin-top:10px">Private hosts and private IPs are blocked on the server. Only http(s) public pages.</p>
    </div>
    <div id="${id}-panel" style="margin-top:12px;max-width:720px"></div>
    <pre id="tool-out" class="out" style="margin-top:12px;min-height:120px"></pre>
  `);

  const $ = sid => body.querySelector('#' + id + '-' + sid);
  const panel = $(`panel`);

  function showLocal() {
    const snap = connectionSnapshot();
    renderConnPanel(panel, snap, null);
    setOut(body, [
      `online=${snap.online}`,
      `effectiveType=${snap.effectiveType ?? 'n/a'}`,
      `downlinkMbps=${snap.downlinkMbps ?? 'n/a'}`,
      `deviceRttMs=${snap.deviceRttMs ?? 'n/a'}`,
      `saveData=${snap.saveData ?? 'n/a'}`
    ].join('\n'));
  }

  async function probe() {
    let raw = $(`url`).value.trim();
    if (!raw) return toast('Paste a public URL');
    if (!/^https?:\/\//i.test(raw)) raw = 'https://' + raw;
    const snap = connectionSnapshot();
    setOut(body, 'Probing…');
    const t0 = performance.now();
    try {
      const j = await inspect('metadata', { url: raw });
      const rttMs = Math.round(performance.now() - t0);
      const probeInfo = {
        url: raw,
        status: j.status,
        title: j.title,
        finalUrl: j.finalUrl,
        rttMs
      };
      renderConnPanel(panel, snap, probeInfo);
      setOut(body, [
        `online=${snap.online}`,
        `effectiveType=${snap.effectiveType ?? 'n/a'}`,
        `probe=${raw}`,
        `status=${j.status}`,
        `title=${j.title || ''}`,
        `finalUrl=${j.finalUrl || ''}`,
        `rttMs=${rttMs}`,
        '',
        'Not a download-speed test. RTT is one HTTP request through /api/inspect.'
      ].join('\n'));
    } catch (e) {
      renderConnPanel(panel, snap, null);
      setOut(body, `Probe failed: ${e.message}`);
      toast(e.message);
    }
  }

  $(`refresh`).onclick = showLocal;
  $(`probe`).onclick = probe;
  $(`url`).addEventListener('keydown', e => { if (e.key === 'Enter') probe(); });
  window.addEventListener('online', showLocal);
  window.addEventListener('offline', showLocal);
  showLocal();
}

export function mountPublicPageTextExtractor(root, tool) {
  const id = 'pt-' + Math.random().toString(36).slice(2, 6);
  root.innerHTML = '';
  const body = mountShell(root, tool, `
    <p class="lede">Fetches a public page and returns title, description, and a readable text snippet. Private networks are blocked.</p>
    <div class="panel" style="padding:14px;max-width:820px">
      <label class="muted" for="${id}-url">Public page URL</label>
      <div class="field-row" style="margin-top:6px">
        <input id="${id}-url" class="field" type="url" placeholder="https://example.com" value="https://example.com" autocomplete="off">
        <button class="btn primary" id="${id}-run" type="button">Extract text</button>
        <button class="btn secondary" id="${id}-copy" type="button">Copy</button>
        <button class="btn ghost" id="${id}-dl" type="button">Download</button>
      </div>
      <p class="note" style="margin-top:10px">Uses /api/inspect. Scripts and styles are stripped. Long pages are truncated.</p>
    </div>
    <div id="${id}-meta" class="panel" style="padding:12px;margin-top:12px;max-width:820px"></div>
    <pre id="tool-out" class="out" style="margin-top:12px;min-height:220px;white-space:pre-wrap"></pre>
  `);

  const $ = sid => body.querySelector('#' + id + '-' + sid);
  let lastText = '';

  async function run() {
    let raw = $(`url`).value.trim();
    if (!raw) return toast('Paste a public URL');
    if (!/^https?:\/\//i.test(raw)) raw = 'https://' + raw;
    setOut(body, 'Fetching…');
    $(`meta`).textContent = '';
    try {
      const j = await inspect('readable', { url: raw });
      lastText = j.text || '';
      $(`meta`).innerHTML = `
        <div><b>Status</b> ${esc(j.status)} · <b>Chars</b> ${esc(j.charCount)}${j.truncated ? ' (truncated)' : ''}</div>
        <div style="margin-top:6px"><b>Title</b> ${esc(j.title || j.ogTitle || '—')}</div>
        <div style="margin-top:4px"><b>Description</b> ${esc(j.description || '—')}</div>
        <div style="margin-top:4px;word-break:break-all"><b>Final URL</b> ${esc(j.finalUrl || raw)}</div>
      `;
      setOut(body, lastText || '(no readable text found)');
    } catch (e) {
      lastText = '';
      setOut(body, `Extract failed: ${e.message}`);
      toast(e.message);
    }
  }

  $(`run`).onclick = run;
  $(`url`).addEventListener('keydown', e => { if (e.key === 'Enter') run(); });
  $(`copy`).onclick = async () => {
    const t = body.querySelector('#tool-out')?.textContent || '';
    if (!t) return toast('Nothing to copy');
    await navigator.clipboard.writeText(t);
    toast('Copied');
  };
  $(`dl`).onclick = () => {
    if (!lastText) return toast('Extract a page first');
    downloadText(lastText, 'megaplan-page-text.txt', 'text/plain;charset=utf-8');
    toast('Downloaded');
  };
}

/** @param {Record<string, Function>} handlers */
export function register(handlers) {
  handlers['Connection Information'] = mountConnectionInformation;
  handlers['Public Page Text Extractor'] = mountPublicPageTextExtractor;
  // Keep old titles runnable until WS-K rewrites the registry.
  handlers['Network Speed Test Interface'] = mountConnectionInformation;
  handlers['Webpage Asset Saver'] = mountPublicPageTextExtractor;
}
