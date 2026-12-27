/**
 * Audit fixes for OSINT / Productivity / Privacy / Design / Misc / Health /
 * Media / Games / Maps / AI categories. register() wins over engines-rest stubs.
 * Keep OSINT on public web/domain data only.
 */
import {
  esc, downloadBlob, downloadText, inspect, mountShell, setOut, toast, parseCsv,
  loadImageFile, loadJSZip, wireDrop, fileForm
} from './kit.js';

function noteEducational(body) {
  const n = document.createElement('p');
  n.className = 'note';
  n.style.marginTop = '10px';
  n.textContent = 'Educational only — not medical advice.';
  body.appendChild(n);
}

function businessDaysBetween(start, end) {
  const a = new Date(start + 'T00:00:00');
  const b = new Date(end + 'T00:00:00');
  if (Number.isNaN(+a) || Number.isNaN(+b)) throw Error('Pick both dates.');
  let lo = a <= b ? a : b;
  let hi = a <= b ? b : a;
  let days = 0;
  const cur = new Date(lo);
  while (cur <= hi) {
    const d = cur.getDay();
    if (d !== 0 && d !== 6) days++;
    cur.setDate(cur.getDate() + 1);
  }
  return { days, start: lo.toISOString().slice(0, 10), end: hi.toISOString().slice(0, 10), swapped: a > b };
}

export function mountBusinessDaysCounter(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Count weekdays (Mon–Fri) between two dates. Weekends are skipped; holidays are not.</p>
    <div class="field-row" style="max-width:520px">
      <input id="a" class="field" type="date">
      <input id="b" class="field" type="date">
    </div>
    <div class="button-row"><button class="btn primary" id="run" type="button">Count business days</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
    <p class="note">Public calendar math only — no holiday calendars.</p>
  `);
  const today = new Date();
  body.querySelector('#a').value = new Date(today.getFullYear(), today.getMonth(), 1).toISOString().slice(0, 10);
  body.querySelector('#b').value = today.toISOString().slice(0, 10);
  body.querySelector('#run').onclick = () => {
    try {
      const r = businessDaysBetween(body.querySelector('#a').value, body.querySelector('#b').value);
      setOut(body, [
        `From ${r.start} to ${r.end}`,
        `Business days (Mon–Fri): ${r.days}`,
        r.swapped ? '(Dates were reordered.)' : '',
        'Weekends excluded. Holidays not subtracted.'
      ].filter(Boolean).join('\n'));
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

export function mountDecisionTableMaker(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Score options against weighted criteria. One criterion per line: name | weight. Options in the box as comma-separated names, then scores as option|c1|c2|…</p>
    <label class="muted">Criteria (name | weight)</label>
    <textarea id="crit" class="input-area" style="min-height:90px">Cost | 2
Speed | 3
Quality | 4</textarea>
    <label class="muted" style="margin-top:8px;display:block">Scores (option | score per criterion)</label>
    <textarea id="tool-in" class="input-area" style="min-height:120px">Alpha | 3 | 4 | 5
Beta | 5 | 3 | 4
Gamma | 2 | 5 | 3</textarea>
    <div class="button-row"><button class="btn primary" id="run" type="button">Rank options</button><button class="btn secondary" id="copy" type="button">Copy</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = () => {
    try {
      const criteria = body.querySelector('#crit').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
        const [name, w] = l.split('|').map(x => x.trim());
        const weight = Number(w);
        if (!name || !Number.isFinite(weight) || weight <= 0) throw Error('Each criterion needs name | positive weight.');
        return { name, weight };
      });
      if (!criteria.length) throw Error('Add at least one criterion.');
      const rows = body.querySelector('#tool-in').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
        const parts = l.split('|').map(x => x.trim());
        const name = parts[0];
        const scores = parts.slice(1).map(Number);
        if (!name || scores.length !== criteria.length || scores.some(n => !Number.isFinite(n))) {
          throw Error(`Row "${l}" must be option | ${criteria.length} numeric scores.`);
        }
        const total = scores.reduce((sum, s, i) => sum + s * criteria[i].weight, 0);
        return { name, scores, total };
      });
      if (!rows.length) throw Error('Add at least one option row.');
      rows.sort((a, b) => b.total - a.total);
      const head = ['Option', ...criteria.map(c => `${c.name} (×${c.weight})`), 'Weighted total'];
      const table = [
        '| ' + head.join(' | ') + ' |',
        '| ' + head.map(() => '---').join(' | ') + ' |',
        ...rows.map(r => `| ${r.name} | ${r.scores.join(' | ')} | ${r.total.toFixed(2)} |`)
      ].join('\n');
      setOut(body, table + `\n\nBest: ${rows[0].name} (${rows[0].total.toFixed(2)})`);
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
  body.querySelector('#copy').onclick = async () => {
    const t = body.querySelector('#tool-out').textContent || '';
    if (!t) return toast('Nothing to copy');
    await navigator.clipboard.writeText(t);
    toast('Copied');
  };
}

export function mountTaskPriorityMatrix(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Sort tasks into an Eisenhower matrix. One line each: task | urgency 1–5 | importance 1–5</p>
    <textarea id="tool-in" class="input-area" placeholder="Ship fix | 5 | 5">Ship fix | 5 | 5
Write docs | 2 | 4
Inbox zero | 4 | 2
Nice-to-have polish | 1 | 2</textarea>
    <div class="button-row"><button class="btn primary" id="run" type="button">Build matrix</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = () => {
    try {
      const buckets = {
        do: [], schedule: [], delegate: [], drop: []
      };
      const lines = body.querySelector('#tool-in').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      if (!lines.length) throw Error('Add tasks.');
      for (const line of lines) {
        const [task, uRaw, iRaw] = line.split('|').map(x => x.trim());
        const u = Number(uRaw), i = Number(iRaw);
        if (!task || !Number.isFinite(u) || !Number.isFinite(i)) throw Error(`Use "task | urgency | importance" — bad line: ${line}`);
        const item = `${task} (U${u}/I${i})`;
        if (u >= 3 && i >= 3) buckets.do.push(item);
        else if (u < 3 && i >= 3) buckets.schedule.push(item);
        else if (u >= 3 && i < 3) buckets.delegate.push(item);
        else buckets.drop.push(item);
      }
      setOut(body, [
        'Do first (urgent + important)',
        ...(buckets.do.length ? buckets.do.map(x => '• ' + x) : ['• —']),
        '',
        'Schedule (important, not urgent)',
        ...(buckets.schedule.length ? buckets.schedule.map(x => '• ' + x) : ['• —']),
        '',
        'Delegate (urgent, less important)',
        ...(buckets.delegate.length ? buckets.delegate.map(x => '• ' + x) : ['• —']),
        '',
        'Drop / backlog (neither)',
        ...(buckets.drop.length ? buckets.drop.map(x => '• ' + x) : ['• —'])
      ].join('\n'));
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function hexToRgb(hex) {
  const h = String(hex || '').replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(h)) throw Error('Use a 6-digit hex color like #0f7a62.');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map(v => clampByte(v).toString(16).padStart(2, '0')).join('');
}
function clampByte(v) { return Math.max(0, Math.min(255, Math.round(v))); }
function mix(a, b, t) { return a.map((v, i) => v + (b[i] - v) * t); }

export function mountColorPaletteGenerator(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Build a CSS palette from a seed color: tints, shades, and a complement.</p>
    <div class="field-row" style="max-width:420px">
      <input id="seed" class="field" type="color" value="#0f7a62">
      <input id="hex" class="field" value="#0f7a62" placeholder="#0f7a62">
      <button class="btn primary" id="run" type="button">Make palette</button>
    </div>
    <div id="swatches" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px"></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  const sync = (from) => {
    if (from === 'seed') body.querySelector('#hex').value = body.querySelector('#seed').value;
    else {
      try {
        const h = body.querySelector('#hex').value.trim();
        hexToRgb(h);
        body.querySelector('#seed').value = h.startsWith('#') ? h : '#' + h;
      } catch { /* ignore while typing */ }
    }
  };
  body.querySelector('#seed').oninput = () => sync('seed');
  body.querySelector('#hex').oninput = () => sync('hex');
  body.querySelector('#run').onclick = () => {
    try {
      const seedHex = body.querySelector('#hex').value.trim().startsWith('#')
        ? body.querySelector('#hex').value.trim()
        : '#' + body.querySelector('#hex').value.trim();
      const rgb = hexToRgb(seedHex);
      const white = [255, 255, 255], black = [0, 0, 0];
      const complement = rgbToHex(255 - rgb[0], 255 - rgb[1], 255 - rgb[2]);
      const tints = [0.2, 0.4, 0.6].map(t => rgbToHex(...mix(rgb, white, t)));
      const shades = [0.2, 0.4, 0.6].map(t => rgbToHex(...mix(rgb, black, t)));
      const colors = [
        ['seed', seedHex],
        ['tint-20', tints[0]], ['tint-40', tints[1]], ['tint-60', tints[2]],
        ['shade-20', shades[0]], ['shade-40', shades[1]], ['shade-60', shades[2]],
        ['complement', complement]
      ];
      body.querySelector('#swatches').innerHTML = colors.map(([name, hex]) =>
        `<div class="panel" style="padding:10px;min-width:100px"><div style="height:36px;border-radius:8px;background:${esc(hex)};border:1px solid var(--line)"></div><div class="muted" style="margin-top:6px">${esc(name)}</div><code>${esc(hex)}</code></div>`
      ).join('');
      const css = colors.map(([name, hex]) => `  --${name}: ${hex};`).join('\n');
      setOut(body, `:root {\n${css}\n}\n\n/* Tailwind-ish tokens */\n${colors.map(([n, h]) => `${n}: ${h}`).join('\n')}`);
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
  body.querySelector('#run').click();
}

export function mountBoxShadowGenerator(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Tune a CSS box-shadow and copy the rule.</p>
    <div class="field-row" style="max-width:640px">
      <input id="x" class="num" type="number" value="0" title="X">
      <input id="y" class="num" type="number" value="12" title="Y">
      <input id="blur" class="num" type="number" value="40" title="Blur">
      <input id="spread" class="num" type="number" value="0" title="Spread">
      <input id="alpha" class="num" type="number" min="0" max="1" step="0.05" value="0.18" title="Alpha">
    </div>
    <div class="button-row"><button class="btn primary" id="run" type="button">Update shadow</button></div>
    <div id="preview" class="panel" style="margin-top:12px;padding:28px;max-width:280px;background:var(--paper-2)">Preview card</div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  const run = () => {
    const x = Number(body.querySelector('#x').value) || 0;
    const y = Number(body.querySelector('#y').value) || 0;
    const blur = Number(body.querySelector('#blur').value) || 0;
    const spread = Number(body.querySelector('#spread').value) || 0;
    const a = Math.max(0, Math.min(1, Number(body.querySelector('#alpha').value) || 0.18));
    const rule = `box-shadow: ${x}px ${y}px ${blur}px ${spread}px rgba(28,25,22,${a});`;
    body.querySelector('#preview').style.boxShadow = `${x}px ${y}px ${blur}px ${spread}px rgba(28,25,22,${a})`;
    setOut(body, rule);
  };
  body.querySelector('#run').onclick = run;
  run();
}

export function mountCssFlexboxGenerator(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Pick flex alignment and copy the CSS.</p>
    <div class="field-row" style="max-width:720px">
      <select id="dir" class="sel"><option value="row">row</option><option value="column">column</option><option value="row-reverse">row-reverse</option></select>
      <select id="justify" class="sel"><option>flex-start</option><option selected>space-between</option><option>center</option><option>space-around</option><option>flex-end</option></select>
      <select id="align" class="sel"><option selected>center</option><option>flex-start</option><option>flex-end</option><option>stretch</option></select>
      <input id="gap" class="num" type="number" value="12" title="Gap">
    </div>
    <div class="button-row"><button class="btn primary" id="run" type="button">Make CSS</button></div>
    <div id="preview" class="panel" style="margin-top:12px;padding:12px;min-height:80px;max-width:480px">
      <div style="background:var(--accent);color:var(--paper);padding:8px">A</div>
      <div style="background:var(--accent-2);color:var(--ink);padding:8px">B</div>
      <div style="background:var(--line);color:var(--paper);padding:8px">C</div>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  const run = () => {
    const dir = body.querySelector('#dir').value;
    const justify = body.querySelector('#justify').value;
    const align = body.querySelector('#align').value;
    const gap = Number(body.querySelector('#gap').value) || 0;
    const css = `display: flex;\nflex-direction: ${dir};\njustify-content: ${justify};\nalign-items: ${align};\ngap: ${gap}px;`;
    Object.assign(body.querySelector('#preview').style, {
      display: 'flex', flexDirection: dir, justifyContent: justify, alignItems: align, gap: gap + 'px'
    });
    setOut(body, css);
  };
  body.querySelector('#run').onclick = run;
  run();
}

export function mountCspHelper(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Build a starter Content-Security-Policy from hosts you trust.</p>
    <textarea id="tool-in" class="input-area" placeholder="One host per line">https://cdn.example.com
https://api.example.com</textarea>
    <div class="field-row" style="margin-top:8px;max-width:520px">
      <label class="muted"><input type="checkbox" id="inline" checked> Allow unsafe-inline styles</label>
      <label class="muted"><input type="checkbox" id="imgs" checked> Allow https: images</label>
    </div>
    <div class="button-row"><button class="btn primary" id="run" type="button">Build CSP</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
    <p class="note">Starter only — tighten before production.</p>
  `);
  body.querySelector('#run').onclick = () => {
    const hosts = body.querySelector('#tool-in').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const style = body.querySelector('#inline').checked ? "'self' 'unsafe-inline'" : "'self'";
    const img = body.querySelector('#imgs').checked ? "'self' data: https:" : "'self' data:";
    const extra = hosts.length ? ' ' + hosts.join(' ') : '';
    setOut(body, [
      `default-src 'self';`,
      `script-src 'self'${extra};`,
      `style-src ${style};`,
      `img-src ${img};`,
      `connect-src 'self'${extra};`,
      `font-src 'self' data:;`,
      `object-src 'none';`,
      `base-uri 'self';`,
      `frame-ancestors 'none';`
    ].join('\n'));
  };
  body.querySelector('#run').click();
}

export function mountIpAsnLookup(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Look up public ASN / org data for an IP or hostname. Public directory only.</p>
    <div class="field-row" style="max-width:640px">
      <input id="tool-in" class="field" placeholder="8.8.8.8 or dns.google" value="8.8.8.8">
      <button class="btn primary" id="run" type="button">Lookup IP / ASN</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
    <p class="note">Public sources only. No private accounts or bypasses.</p>
  `);
  body.querySelector('#run').onclick = async () => {
    const q = body.querySelector('#tool-in').value.trim();
    if (!q) return toast('Enter an IP or hostname');
    setOut(body, 'Looking up…');
    try {
      const j = await inspect('ip', { ip: q });
      setOut(body, [
        `IP: ${j.ip}`,
        j.hostname ? `Hostname: ${j.hostname}` : null,
        j.asn ? `ASN: ${j.asn}` : null,
        j.org ? `Org: ${j.org}` : null,
        [j.city, j.region, j.country].filter(Boolean).join(', ') || null,
        j.timezone ? `Timezone: ${j.timezone}` : null,
        j.anycast ? 'Anycast: yes' : null,
        '',
        j.note || 'Public IP directory data only.'
      ].filter(v => v != null).join('\n'));
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

export function mountDomainWhois(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Public RDAP summary for a domain (registrar status, nameservers). Not a full legacy WHOIS dump.</p>
    <div class="field-row" style="max-width:640px">
      <input id="tool-in" class="field" placeholder="example.com" value="example.com">
      <button class="btn primary" id="run" type="button">Lookup domain</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
    <p class="note">Public RDAP only. Some TLDs thin-register and hide contacts.</p>
  `);
  body.querySelector('#run').onclick = async () => {
    const q = body.querySelector('#tool-in').value.trim();
    if (!q) return toast('Enter a domain');
    setOut(body, 'Looking up…');
    try {
      const j = await inspect('rdap', { host: q });
      const ents = (j.entities || []).map(e => `${(e.roles || []).join('/')}: ${e.name || e.handle || '—'}`).join('\n');
      const events = (j.events || []).map(e => `${e.eventAction}: ${e.eventDate}`).join('\n');
      setOut(body, [
        `Domain: ${j.ldhName || j.domain}`,
        `Source: ${j.source}`,
        j.status ? `Status: ${[].concat(j.status).join(', ')}` : null,
        j.nameservers?.length ? `Nameservers:\n${j.nameservers.join('\n')}` : null,
        ents ? `Entities:\n${ents}` : null,
        events ? `Events:\n${events}` : null,
        '',
        'Public RDAP summary. Open a WHOIS client if you need registrar-specific fields.'
      ].filter(Boolean).join('\n'));
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

export function mountEmailDomainHygiene(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Check public MX / SPF / DMARC DNS for a mail domain.</p>
    <div class="field-row" style="max-width:640px">
      <input id="tool-in" class="field" placeholder="user@example.com or example.com" value="example.com">
      <button class="btn primary" id="run" type="button">Check domain</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
    <p class="note">Public DNS only. Does not send mail or validate mailboxes.</p>
  `);
  body.querySelector('#run').onclick = async () => {
    let q = body.querySelector('#tool-in').value.trim();
    if (!q) return toast('Enter an email or domain');
    if (q.includes('@')) q = q.split('@').pop();
    q = q.replace(/^https?:\/\//, '').split('/')[0];
    setOut(body, 'Checking DNS…');
    try {
      const j = await inspect('dns', { host: q });
      const mx = j.records?.MX || [];
      const txt = j.records?.TXT || [];
      const spf = txt.filter(t => /v=spf1/i.test(t));
      const dmarcHost = `_dmarc.${q}`;
      let dmarc = [];
      try {
        const d = await inspect('dns', { host: dmarcHost });
        dmarc = (d.records?.TXT || []).filter(t => /v=DMARC1/i.test(t));
      } catch { /* no DMARC host */ }
      setOut(body, [
        `Domain: ${q}`,
        `A/AAAA: ${(j.addresses || []).join(', ') || 'none'}`,
        `MX: ${mx.length ? mx.join(' | ') : 'none found'}`,
        `SPF: ${spf.length ? spf.join(' | ') : 'none found in TXT'}`,
        `DMARC (_dmarc): ${dmarc.length ? dmarc.join(' | ') : 'none found'}`,
        '',
        mx.length ? 'MX present — domain can receive mail (public DNS).' : 'No MX — mail for this domain may bounce.',
        'Public DNS hygiene only. Not a deliverability guarantee.'
      ].join('\n'));
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

export function mountDnsRecordViewer(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Resolve public A/AAAA plus MX, TXT, and NS when available.</p>
    <div class="field-row" style="max-width:640px">
      <input id="tool-in" class="field" placeholder="example.com" value="example.com">
      <button class="btn primary" id="run" type="button">Lookup DNS</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = async () => {
    const q = body.querySelector('#tool-in').value.trim();
    if (!q) return toast('Enter a hostname');
    setOut(body, 'Looking up…');
    try {
      const j = await inspect('dns', { host: q.replace(/^https?:\/\//, '').split('/')[0] });
      const lines = [`Host: ${j.host}`, `Addresses: ${(j.addresses || []).join(', ')}`];
      const rec = j.records || {};
      for (const [k, v] of Object.entries(rec)) {
        if (k === 'A') continue;
        lines.push(`${k}: ${[].concat(v).join(' | ') || '—'}`);
      }
      setOut(body, lines.join('\n'));
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

export function mountFaviconExtractor(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">List common favicon URLs for a public site and probe the page for icon links.</p>
    <div class="field-row" style="max-width:720px">
      <input id="tool-in" class="field" placeholder="https://example.com" value="https://example.com">
      <button class="btn primary" id="run" type="button">Find favicons</button>
    </div>
    <div id="icons" style="display:flex;flex-wrap:wrap;gap:10px;margin-top:12px"></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = async () => {
    let raw = body.querySelector('#tool-in').value.trim();
    if (!raw) return toast('Paste a URL');
    if (!/^https?:\/\//i.test(raw)) raw = 'https://' + raw;
    setOut(body, 'Checking…');
    try {
      const u = new URL(raw);
      const candidates = [
        new URL('/favicon.ico', u.origin).href,
        new URL('/apple-touch-icon.png', u.origin).href,
        `https://www.google.com/s2/favicons?domain=${encodeURIComponent(u.hostname)}&sz=64`
      ];
      let metaNote = '';
      try {
        const j = await inspect('readable', { url: u.href });
        metaNote = `Page title: ${j.title || '—'}\nStatus: ${j.status}`;
      } catch (e) {
        metaNote = `Metadata probe: ${e.message}`;
      }
      body.querySelector('#icons').innerHTML = candidates.map(href =>
        `<a class="panel" style="padding:10px;display:block" href="${esc(href)}" target="_blank" rel="noopener noreferrer"><img src="${esc(href)}" alt="" width="32" height="32" style="image-rendering:pixelated" onerror="this.style.opacity=.2"><div class="muted" style="margin-top:6px;max-width:180px;word-break:break-all">${esc(href)}</div></a>`
      ).join('');
      setOut(body, [metaNote, '', 'Candidates:', ...candidates].filter(Boolean).join('\n'));
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

export function mountCalendarGenerator(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Generate a printable month calendar.</p>
    <div class="field-row" style="max-width:420px">
      <input id="ym" class="field" type="month">
      <button class="btn primary" id="run" type="button">Make calendar</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px;font-variant-numeric:tabular-nums"></pre>
  `);
  const now = new Date();
  body.querySelector('#ym').value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  body.querySelector('#run').onclick = () => {
    const v = body.querySelector('#ym').value;
    if (!v) return toast('Pick a month');
    const [y, m] = v.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const days = new Date(y, m, 0).getDate();
    const start = first.getDay();
    const title = first.toLocaleString('default', { month: 'long', year: 'numeric' });
    const head = 'Su Mo Tu We Th Fr Sa';
    const cells = [];
    for (let i = 0; i < start; i++) cells.push('  ');
    for (let d = 1; d <= days; d++) cells.push(String(d).padStart(2, ' '));
    const lines = [title, head];
    for (let i = 0; i < cells.length; i += 7) {
      lines.push(cells.slice(i, i + 7).join(' '));
    }
    setOut(body, lines.join('\n'));
  };
  body.querySelector('#run').click();
}

export function mountPrintableRuler(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">On-screen ruler marks in centimeters and inches. Print at 100% and check against a real ruler.</p>
    <div class="button-row"><button class="btn primary" id="run" type="button">Draw ruler</button><button class="btn secondary" id="print" type="button">Print</button></div>
    <div id="ruler" class="panel" style="margin-top:12px;padding:12px;overflow:auto"></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
    <p class="note">CSS pixels are not physical units. Verify before cutting.</p>
  `);
  const draw = () => {
    const cm = 37.8; // approx CSS px per cm at 96dpi
    const widthCm = 20;
    const w = Math.round(widthCm * cm);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="90" viewBox="0 0 ${w} 90">
      <rect width="${w}" height="90" fill="#fffdf8" stroke="#2a332e"/>
      ${Array.from({ length: widthCm * 10 + 1 }, (_, i) => {
        const x = (i / 10) * cm;
        const major = i % 10 === 0;
        const mid = i % 5 === 0;
        const h = major ? 36 : mid ? 24 : 14;
        return `<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="#1a1f1c" stroke-width="1"/>${major ? `<text x="${x + 2}" y="52" font-size="11" fill="#1a1f1c">${i / 10}</text>` : ''}`;
      }).join('')}
      <text x="4" y="78" font-size="12" fill="#5f675f">cm (approx @ 96dpi) · 1 in ≈ ${Math.round(cm * 2.54)} px</text>
    </svg>`;
    body.querySelector('#ruler').innerHTML = svg;
    setOut(body, `Ruler length: ${widthCm} cm ≈ ${w} CSS px\n1 inch ≈ ${Math.round(cm * 2.54)} CSS px at 96dpi\nPrint at 100% scale and verify against a physical ruler.`);
  };
  body.querySelector('#run').onclick = draw;
  body.querySelector('#print').onclick = () => window.print();
  draw();
}

export function mountDecisionWheel(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Spin a wheel to pick among the options you list.</p>
    <textarea id="tool-in" class="input-area" style="min-height:100px">Ship it
Keep iterating
Ask a friend
Take a walk</textarea>
    <div class="button-row"><button class="btn primary" id="run" type="button">Spin</button></div>
    <canvas id="wheel" width="320" height="320" style="margin-top:12px;max-width:100%;background:var(--paper-2);border-radius:50%"></canvas>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  const canvas = body.querySelector('#wheel');
  const ctx = canvas.getContext('2d');
  let angle = 0;
  let spinning = false;
  const colors = ['#0f7a62', '#d7a441', '#3d4ea8', '#b42318', '#1f8a4c', '#5f675f'];

  function options() {
    return body.querySelector('#tool-in').value.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  }

  function draw(opts, rot) {
    const n = Math.max(opts.length, 1);
    const r = 150;
    ctx.clearRect(0, 0, 320, 320);
    ctx.save();
    ctx.translate(160, 160);
    ctx.rotate(rot);
    for (let i = 0; i < n; i++) {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.fillStyle = colors[i % colors.length];
      ctx.arc(0, 0, r, (i / n) * Math.PI * 2, ((i + 1) / n) * Math.PI * 2);
      ctx.closePath();
      ctx.fill();
      ctx.save();
      ctx.rotate(((i + 0.5) / n) * Math.PI * 2);
      ctx.fillStyle = '#fffdf8';
      ctx.font = '14px Segoe UI, sans-serif';
      ctx.fillText((opts[i] || '?').slice(0, 18), 40, 5);
      ctx.restore();
    }
    ctx.restore();
    ctx.beginPath();
    ctx.moveTo(160, 12);
    ctx.lineTo(148, 36);
    ctx.lineTo(172, 36);
    ctx.closePath();
    ctx.fillStyle = '#1a1f1c';
    ctx.fill();
  }

  draw(options(), angle);

  body.querySelector('#run').onclick = () => {
    const opts = options();
    if (opts.length < 2) return toast('Add at least two options');
    if (spinning) return;
    spinning = true;
    const extra = Math.PI * 4 + Math.random() * Math.PI * 2;
    const start = angle;
    const t0 = performance.now();
    const dur = 2200;
    const tick = (now) => {
      const t = Math.min(1, (now - t0) / dur);
      const ease = 1 - Math.pow(1 - t, 3);
      angle = start + extra * ease;
      draw(opts, angle);
      if (t < 1) requestAnimationFrame(tick);
      else {
        spinning = false;
        const n = opts.length;
        const slice = (Math.PI * 2) / n;
        // pointer at top (−π/2); invert rotation
        const idx = Math.floor(((-angle - Math.PI / 2) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) / slice) % n;
        setOut(body, `Selected: ${opts[idx]}`);
        toast(opts[idx]);
      }
    };
    requestAnimationFrame(tick);
  };
}

export function mountPhoneCountryAnalyzer(root, tool) {
  const map = {
    '1': 'United States / Canada (NANP)',
    '7': 'Russia / Kazakhstan',
    '20': 'Egypt',
    '27': 'South Africa',
    '33': 'France',
    '34': 'Spain',
    '39': 'Italy',
    '44': 'United Kingdom',
    '49': 'Germany',
    '52': 'Mexico',
    '55': 'Brazil',
    '61': 'Australia',
    '81': 'Japan',
    '82': 'South Korea',
    '86': 'China',
    '91': 'India',
    '92': 'Pakistan',
    '93': 'Afghanistan',
    '94': 'Sri Lanka',
    '95': 'Myanmar',
    '971': 'United Arab Emirates',
    '972': 'Israel',
    '974': 'Qatar',
    '966': 'Saudi Arabia',
    '880': 'Bangladesh',
    '977': 'Nepal'
  };
  const body = mountShell(root, tool, `
    <p class="lede">Read the country calling code from a phone number. Public numbering plan labels only.</p>
    <div class="field-row" style="max-width:520px">
      <input id="tool-in" class="field" placeholder="+91 98765 43210" value="+91 98765 43210">
      <button class="btn primary" id="run" type="button">Analyze</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = () => {
    const raw = body.querySelector('#tool-in').value.trim();
    const digits = raw.replace(/[^\d+]/g, '');
    if (!digits.startsWith('+')) {
      setOut(body, 'Include a +country code (example: +44 7700 900123).');
      return;
    }
    const num = digits.slice(1);
    let hit = null;
    for (const len of [3, 2, 1]) {
      const code = num.slice(0, len);
      if (map[code]) { hit = { code, label: map[code] }; break; }
    }
    if (!hit) {
      setOut(body, `Digits: +${num}\nCountry code not in the built-in table. Check ITU E.164 lists.`);
      return;
    }
    setOut(body, `Number: +${num}\nCountry code: +${hit.code}\nRegion: ${hit.label}\n\nPublic calling-code label only — not a subscriber lookup.`);
  };
};

export function mountHealthUnitConversion(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Convert common clinical units. Educational only — not advice.</p>
    <div class="field-row" style="max-width:640px">
      <input id="n0" class="num" type="number" step="any" value="70">
      <select id="kind" class="sel">
        <option value="mass">Mass (mg/g/kg/lb)</option>
        <option value="vol">Volume (mL/L)</option>
        <option value="temp">Temperature (°C/°F)</option>
        <option value="len">Length (cm/in)</option>
      </select>
      <select id="from" class="sel"></select>
      <select id="to" class="sel"></select>
    </div>
    <div class="button-row"><button class="btn primary" id="run" type="button">Convert</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  noteEducational(body);
  const sets = {
    mass: ['mg', 'g', 'kg', 'lb'],
    vol: ['mL', 'L'],
    temp: ['C', 'F'],
    len: ['cm', 'in']
  };
  const fill = () => {
    const kind = body.querySelector('#kind').value;
    const opts = sets[kind].map(u => `<option value="${u}">${u}</option>`).join('');
    body.querySelector('#from').innerHTML = opts;
    body.querySelector('#to').innerHTML = opts;
    body.querySelector('#to').selectedIndex = Math.min(1, sets[kind].length - 1);
  };
  fill();
  body.querySelector('#kind').onchange = fill;
  body.querySelector('#run').onclick = () => {
    const v = Number(body.querySelector('#n0').value);
    const kind = body.querySelector('#kind').value;
    const from = body.querySelector('#from').value;
    const to = body.querySelector('#to').value;
    if (!Number.isFinite(v)) return setOut(body, 'Enter a number.');
    let out;
    if (kind === 'temp') {
      const c = from === 'C' ? v : (v - 32) * 5 / 9;
      out = to === 'C' ? c : c * 9 / 5 + 32;
    } else if (kind === 'len') {
      const cm = from === 'cm' ? v : v * 2.54;
      out = to === 'cm' ? cm : cm / 2.54;
    } else if (kind === 'vol') {
      const ml = from === 'mL' ? v : v * 1000;
      out = to === 'mL' ? ml : ml / 1000;
    } else {
      const toMg = { mg: 1, g: 1000, kg: 1e6, lb: 453592.37 };
      out = v * toMg[from] / toMg[to];
    }
    setOut(body, `${v} ${from} = ${Number(out.toPrecision(8))} ${to}\n\nEducational only — not medical advice.`);
  };
}

export function mountSvgPatternGenerator(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Generate a seamless SVG pattern tile you can use as a CSS background.</p>
    <div class="field-row" style="max-width:640px">
      <select id="kind" class="sel"><option value="dots">Dots</option><option value="grid">Grid</option><option value="diag">Diagonal</option><option value="checks">Checks</option></select>
      <input id="fg" class="field" type="color" value="#0f7a62">
      <input id="bg" class="field" type="color" value="#f3efe6">
      <input id="size" class="num" type="number" value="40" min="8" max="120">
      <button class="btn primary" id="run" type="button">Make pattern</button>
    </div>
    <div id="preview" style="margin-top:12px;height:120px;border:1px solid var(--line);border-radius:12px"></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = () => {
    const kind = body.querySelector('#kind').value;
    const fg = body.querySelector('#fg').value;
    const bg = body.querySelector('#bg').value;
    const size = Number(body.querySelector('#size').value) || 40;
    let inner = '';
    if (kind === 'dots') inner = `<circle cx="${size / 2}" cy="${size / 2}" r="${Math.max(2, size / 8)}" fill="${fg}"/>`;
    else if (kind === 'grid') inner = `<path d="M ${size} 0 L ${size} ${size} M 0 ${size} L ${size} ${size}" stroke="${fg}" stroke-width="1" fill="none"/>`;
    else if (kind === 'diag') inner = `<path d="M0 ${size} L${size} 0" stroke="${fg}" stroke-width="2"/>`;
    else inner = `<rect width="${size / 2}" height="${size / 2}" fill="${fg}"/><rect x="${size / 2}" y="${size / 2}" width="${size / 2}" height="${size / 2}" fill="${fg}"/>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="100%" height="100%" fill="${bg}"/>${inner}</svg>`;
    const url = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
    body.querySelector('#preview').style.backgroundImage = url;
    setOut(body, svg + `\n\n/* CSS */\nbackground-image: ${url};\nbackground-size: ${size}px ${size}px;`);
  };
  body.querySelector('#run').click();
}

export function mountResponsiveBreakpointHelper(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Emit media queries for MegaPLAN desk breakpoints plus custom widths.</p>
    <div class="field-row" style="max-width:520px">
      <input id="custom" class="field" placeholder="Extra breakpoints, comma-separated" value="480, 1024, 1440">
      <button class="btn primary" id="run" type="button">Make queries</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = () => {
    const extras = body.querySelector('#custom').value.split(',').map(x => Number(x.trim())).filter(n => n > 0);
    const lines = [
      '/* MegaPLAN desk */',
      '@media (max-width: 840px) { /* android files layout */ }',
      '@media (min-width: 841px) { /* desktop desk */ }',
      '',
      '/* Custom */',
      ...extras.map(n => `@media (min-width: ${n}px) { /* ≥ ${n}px */ }`)
    ];
    setOut(body, lines.join('\n'));
  };
  body.querySelector('#run').click();
}

export function mountRobotsMetaGenerator(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Build a robots meta tag from index/follow choices.</p>
    <div class="field-row" style="max-width:520px">
      <label class="muted"><input type="checkbox" id="index" checked> index</label>
      <label class="muted"><input type="checkbox" id="follow" checked> follow</label>
      <label class="muted"><input type="checkbox" id="snipp"> max-snippet:-1</label>
      <button class="btn primary" id="run" type="button">Make tag</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = () => {
    const parts = [
      body.querySelector('#index').checked ? 'index' : 'noindex',
      body.querySelector('#follow').checked ? 'follow' : 'nofollow'
    ];
    if (body.querySelector('#snipp').checked) parts.push('max-snippet:-1');
    setOut(body, `<meta name="robots" content="${parts.join(',')}">`);
  };
  body.querySelector('#run').click();
}

export function mountBorderRadiusGenerator(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Set corner radii and copy the CSS.</p>
    <div class="field-row" style="max-width:640px">
      <input id="tl" class="num" type="number" value="14" title="TL">
      <input id="tr" class="num" type="number" value="14" title="TR">
      <input id="br" class="num" type="number" value="14" title="BR">
      <input id="bl" class="num" type="number" value="14" title="BL">
      <button class="btn primary" id="run" type="button">Update</button>
    </div>
    <div id="preview" class="panel" style="margin-top:12px;width:160px;height:100px;background:var(--accent)"></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  const run = () => {
    const tl = Number(body.querySelector('#tl').value) || 0;
    const tr = Number(body.querySelector('#tr').value) || 0;
    const br = Number(body.querySelector('#br').value) || 0;
    const bl = Number(body.querySelector('#bl').value) || 0;
    const css = tl === tr && tr === br && br === bl
      ? `border-radius: ${tl}px;`
      : `border-radius: ${tl}px ${tr}px ${br}px ${bl}px;`;
    body.querySelector('#preview').style.borderRadius = `${tl}px ${tr}px ${br}px ${bl}px`;
    setOut(body, css);
  };
  body.querySelector('#run').onclick = run;
  run();
}

export function mountRobotsTxtViewer(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Fetch a public site’s robots.txt and summarize allow/disallow rules.</p>
    <div class="field-row" style="max-width:640px">
      <input id="tool-in" class="field" placeholder="https://example.com" value="https://www.iana.org">
      <button class="btn primary" id="run" type="button">Fetch robots.txt</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = async () => {
    let raw = body.querySelector('#tool-in').value.trim();
    if (!raw) return toast('Enter a site URL or domain');
    if (!/^https?:\/\//i.test(raw)) raw = 'https://' + raw;
    setOut(body, 'Fetching…');
    try {
      const j = await inspect('robots', { url: raw });
      const text = String(j.body || '');
      const looksHtml = /<!doctype html|<html[\s>]/i.test(text);
      if (j.status >= 400 || looksHtml) {
        setOut(body, [
          `URL: ${j.url}`,
          `HTTP ${j.status}`,
          looksHtml ? 'Host returned HTML instead of robots.txt (often a soft 404).' : 'No robots.txt body.',
          '',
          'Try another public site, or open the robots URL yourself.'
        ].join('\n'));
        return;
      }
      const sitemaps = [...text.matchAll(/^\s*Sitemap:\s*(\S+)/gim)].map(m => m[1]);
      const agents = [...text.matchAll(/^\s*User-agent:\s*(.+)$/gim)].map(m => m[1].trim());
      setOut(body, [
        `URL: ${j.url}`,
        `HTTP ${j.status}`,
        agents.length ? `User-agents: ${[...new Set(agents)].join(', ')}` : 'User-agents: (none listed)',
        sitemaps.length ? `Sitemaps:\n${sitemaps.join('\n')}` : 'Sitemaps: (none listed)',
        '',
        text.slice(0, 12000)
      ].join('\n'));
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

export function mountSitemapViewer(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Fetch a public sitemap.xml and list &lt;loc&gt; entries.</p>
    <div class="field-row" style="max-width:640px">
      <input id="tool-in" class="field" placeholder="https://example.com" value="https://www.sitemaps.org">
      <button class="btn primary" id="run" type="button">Fetch sitemap</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = async () => {
    let raw = body.querySelector('#tool-in').value.trim();
    if (!raw) return toast('Enter a site URL or domain');
    if (!/^https?:\/\//i.test(raw)) raw = 'https://' + raw;
    setOut(body, 'Fetching…');
    try {
      const j = await inspect('sitemap', { url: raw });
      const text = String(j.body || '');
      const looksHtml = /<!doctype html|<html[\s>]/i.test(text);
      if (j.status >= 400 || looksHtml) {
        setOut(body, [
          `URL: ${j.url}`,
          `HTTP ${j.status}`,
          looksHtml ? 'Host returned HTML instead of XML (often missing sitemap).' : 'Empty body.',
          '',
          'Paste a direct sitemap URL if the site uses a non-default path.'
        ].join('\n'));
        return;
      }
      const locs = [...text.matchAll(/<loc>\s*([^<]+)\s*<\/loc>/gi)].map(m => m[1].trim());
      setOut(body, [
        `URL: ${j.url}`,
        `HTTP ${j.status}`,
        `Entries: ${locs.length}`,
        '',
        ...(locs.slice(0, 100).length ? locs.slice(0, 100) : [text.slice(0, 8000)]),
        locs.length > 100 ? `\n… ${locs.length - 100} more` : ''
      ].filter(Boolean).join('\n'));
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

export function mountHttpSecurityHeaderViewer(root, tool) {
  const CHECKS = [
    ['strict-transport-security', 'HSTS'],
    ['content-security-policy', 'CSP'],
    ['x-frame-options', 'X-Frame-Options'],
    ['x-content-type-options', 'X-Content-Type-Options'],
    ['referrer-policy', 'Referrer-Policy'],
    ['permissions-policy', 'Permissions-Policy'],
    ['cross-origin-opener-policy', 'COOP'],
    ['cross-origin-resource-policy', 'CORP']
  ];
  const body = mountShell(root, tool, `
    <p class="lede">Check whether common security headers are present on a public URL.</p>
    <div class="field-row" style="max-width:640px">
      <input id="tool-in" class="field" placeholder="https://example.com" value="https://example.com">
      <button class="btn primary" id="run" type="button">Check headers</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = async () => {
    let raw = body.querySelector('#tool-in').value.trim();
    if (!raw) return toast('Paste a URL');
    if (!/^https?:\/\//i.test(raw)) raw = 'https://' + raw;
    setOut(body, 'Checking…');
    try {
      const j = await inspect('headers', { url: raw });
      const headers = {};
      Object.entries(j.headers || {}).forEach(([k, v]) => { headers[k.toLowerCase()] = v; });
      const lines = [
        `URL: ${j.finalUrl || raw}`,
        `Status: ${j.status}`,
        `Title: ${j.title || '—'}`,
        '',
        'Security header report:'
      ];
      let present = 0;
      for (const [key, label] of CHECKS) {
        const val = headers[key];
        if (val) { present++; lines.push(`✓ ${label}: ${val}`); }
        else lines.push(`✗ ${label}: missing`);
      }
      lines.push('', `Present: ${present}/${CHECKS.length}`, '', 'Raw headers:', JSON.stringify(j.headers || {}, null, 2));
      setOut(body, lines.join('\n'));
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

function isoWeekNumber(d) {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return { week: Math.ceil((((date - yearStart) / 86400000) + 1) / 7), year: date.getUTCFullYear() };
}

export function mountCalendarWeekNumber(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Show the ISO week number for a date (or today).</p>
    <div class="field-row" style="max-width:420px">
      <input id="d" class="field" type="date">
      <button class="btn primary" id="run" type="button">Week number</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#d').value = new Date().toISOString().slice(0, 10);
  body.querySelector('#run').onclick = () => {
    const v = body.querySelector('#d').value;
    if (!v) return toast('Pick a date');
    const d = new Date(v + 'T12:00:00');
    const { week, year } = isoWeekNumber(d);
    setOut(body, `Date: ${v}\nISO week: ${week}\nISO week-year: ${year}`);
  };
  body.querySelector('#run').click();
}

export function mountTimezoneMeetingPlanner(root, tool) {
  const zones = ['UTC', 'Asia/Kolkata', 'Europe/London', 'America/New_York', 'Asia/Dubai', 'Asia/Tokyo', 'America/Los_Angeles', 'Australia/Sydney'];
  const body = mountShell(root, tool, `
    <p class="lede">Convert a meeting time from one time zone to another.</p>
    <input id="time" class="field" type="datetime-local" style="max-width:320px">
    <div class="field-row" style="margin-top:8px;max-width:640px">
      <select id="from" class="sel">${zones.map(z => `<option value="${z}">${z}</option>`).join('')}</select>
      <select id="to" class="sel">${zones.map(z => `<option value="${z}">${z}</option>`).join('')}</select>
    </div>
    <div class="button-row"><button class="btn primary" id="run" type="button">Convert</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  const pad = n => String(n).padStart(2, '0');
  const now = new Date();
  body.querySelector('#time').value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
  body.querySelector('#from').value = 'America/New_York';
  body.querySelector('#to').value = 'Asia/Tokyo';
  body.querySelector('#run').onclick = () => {
    const v = body.querySelector('#time').value;
    if (!v) return setOut(body, 'Choose a time.');
    const from = body.querySelector('#from').value;
    const to = body.querySelector('#to').value;
    // Interpret datetime-local parts as wall time in the "from" zone.
    const [datePart, timePart] = v.split('T');
    const [y, mo, d] = datePart.split('-').map(Number);
    const [hh, mm] = timePart.split(':').map(Number);
    // Find UTC instant whose from-zone wall clock matches y-mo-d hh:mm
    let guess = Date.UTC(y, mo - 1, d, hh, mm);
    for (let i = 0; i < 4; i++) {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: from, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
      }).formatToParts(new Date(guess));
      const get = t => Number(parts.find(p => p.type === t)?.value);
      const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
      const target = Date.UTC(y, mo - 1, d, hh, mm);
      guess += target - asUtc;
    }
    const fmt = (tz) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, dateStyle: 'full', timeStyle: 'long' }).format(new Date(guess));
    setOut(body, [
      `Input wall time: ${v} (${from})`,
      `In ${from}: ${fmt(from)}`,
      `In ${to}: ${fmt(to)}`,
      `UTC: ${fmt('UTC')}`
    ].join('\n'));
  };
}

export function mountDatePlanner(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Plan dates from a start day. One line: label | +N days (or an absolute YYYY-MM-DD).</p>
    <div class="field-row" style="max-width:360px">
      <label class="muted">Start</label>
      <input id="start" class="field" type="date">
    </div>
    <textarea id="tool-in" class="input-area" style="margin-top:8px">Kickoff | +0
Draft due | +7
Review | +14
Ship | +30</textarea>
    <div class="button-row"><button class="btn primary" id="run" type="button">Build plan</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#start').value = new Date().toISOString().slice(0, 10);
  body.querySelector('#run').onclick = () => {
    const start = body.querySelector('#start').value;
    if (!start) return toast('Pick a start date');
    const base = new Date(start + 'T12:00:00');
    const lines = body.querySelector('#tool-in').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (!lines.length) return toast('Add plan lines');
    const out = lines.map((line, i) => {
      const [label, rest] = line.split('|').map(x => x.trim());
      let when = new Date(base);
      if (/^\d{4}-\d{2}-\d{2}$/.test(rest || '')) when = new Date(rest + 'T12:00:00');
      else {
        const m = String(rest || '').match(/([+-]?\d+)/);
        const days = m ? Number(m[1]) : i;
        when.setDate(when.getDate() + days);
      }
      return `${when.toISOString().slice(0, 10)}  ${label || 'Item'}`;
    });
    setOut(body, `Start: ${start}\n\n` + out.join('\n'));
  };
}

export function mountFileNameCleaner(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Clean file names for common filesystems. One name per line.</p>
    <textarea id="tool-in" class="input-area">My Report (final) v2 !!.PDF
invoice #12?.docx
  spaced   name.txt</textarea>
    <div class="button-row"><button class="btn primary" id="run" type="button">Clean names</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = () => {
    const lines = body.querySelector('#tool-in').value.split(/\r?\n/).filter(l => l.trim());
    const cleaned = lines.map(name => {
      const trimmed = name.trim();
      const dot = trimmed.lastIndexOf('.');
      const base = dot > 0 ? trimmed.slice(0, dot) : trimmed;
      const ext = dot > 0 ? trimmed.slice(dot) : '';
      const safe = base
        .replace(/[\\/:*?"<>|#%!]+/g, '-')
        .replace(/[()[\]{}]+/g, '')
        .replace(/[\x00-\x1f]/g, '')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-+|-+$/g, '')
        .replace(/[. ]+$/g, '')
        .trim() || 'file';
      return safe + ext.toLowerCase();
    });
    setOut(body, cleaned.join('\n'));
  };
}

export function mountTableMaker(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Turn delimited rows into a Markdown table. Use commas, tabs, or pipes.</p>
    <textarea id="tool-in" class="input-area">Name, Role, City
Ada, Engineer, London
Grace, Admiral, New York</textarea>
    <div class="button-row"><button class="btn primary" id="run" type="button">Make table</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = () => {
    const raw = body.querySelector('#tool-in').value.trim();
    if (!raw) return toast('Paste rows');
    const rows = raw.split(/\r?\n/).filter(Boolean).map(line => {
      if (line.includes('|')) return line.split('|').map(x => x.trim());
      if (line.includes('\t')) return line.split('\t').map(x => x.trim());
      return (parseCsv(line)[0] || line.split(',')).map(x => String(x ?? '').trim());
    });
    const width = Math.max(...rows.map(r => r.length));
    const norm = rows.map(r => Array.from({ length: width }, (_, i) => String(r[i] || '').trim().replace(/\|/g, '\\|')));
    const head = norm[0];
    const bodyRows = norm.slice(1);
    const md = [
      '| ' + head.join(' | ') + ' |',
      '| ' + head.map(() => '---').join(' | ') + ' |',
      ...bodyRows.map(r => '| ' + r.join(' | ') + ' |')
    ].join('\n');
    setOut(body, md);
  };
}

export function mountCsvPreviewer(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Preview the first rows of a CSV as a simple table.</p>
    <textarea id="tool-in" class="input-area">name,age,city
Ada,36,London
Grace,45,New York
Linus,54,Portland</textarea>
    <div class="button-row"><button class="btn primary" id="run" type="button">Preview</button></div>
    <div id="table" style="margin-top:12px;overflow:auto"></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = () => {
    const rows = parseCsv(body.querySelector('#tool-in').value).slice(0, 50);
    if (!rows.length) return toast('Paste CSV');
    const head = rows[0];
    const html = `<table style="border-collapse:collapse;width:100%;font-size:14px">
      <thead><tr>${head.map(c => `<th style="border:1px solid var(--line);padding:6px;text-align:left;background:var(--paper-2)">${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${rows.slice(1).map(r => `<tr>${head.map((_, i) => `<td style="border:1px solid var(--line);padding:6px">${esc(r[i] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody>
    </table>`;
    body.querySelector('#table').innerHTML = html;
    setOut(body, `${rows.length} row(s) · ${head.length} column(s)\n` + rows.map(r => r.join('\t')).join('\n'));
  };
}

export function mountQrLandingPageMaker(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Build a tiny HTML landing page with a QR code pointing at your URL.</p>
    <div class="field-row" style="max-width:640px">
      <input id="url" class="field" placeholder="https://example.com" value="https://example.com">
      <input id="title" class="field" placeholder="Page title" value="MegaPLAN link">
    </div>
    <textarea id="blurb" class="input-area" style="min-height:70px;margin-top:8px">Scan the code or use the button to open the link.</textarea>
    <div class="button-row"><button class="btn primary" id="run" type="button">Make landing page</button></div>
    <div id="preview" style="margin-top:12px"></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = async () => {
    const url = body.querySelector('#url').value.trim();
    const title = body.querySelector('#title').value.trim() || 'Link';
    const blurb = body.querySelector('#blurb').value.trim();
    if (!url) return toast('Enter a URL');
    try {
      const QR = (await import('https://cdn.jsdelivr.net/npm/qrcode@1.5.3/+esm')).default;
      const dataUrl = await QR.toDataURL(url, { width: 280, margin: 1 });
      const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
body{margin:0;font:16px/1.5 system-ui,sans-serif;background:#f3efe6;color:#1a1f1c;display:grid;place-items:center;min-height:100dvh}
main{max-width:28rem;padding:2rem;text-align:center;background:#fffdf8;border:1px solid #2a332e22;border-radius:14px}
img{width:200px;height:200px} a.btn{display:inline-block;margin-top:1rem;padding:.7rem 1.1rem;background:#0f7a62;color:#fffdf8;text-decoration:none;border-radius:10px}
</style></head><body><main>
<h1>${esc(title)}</h1>
<p>${esc(blurb)}</p>
<img src="${dataUrl}" alt="QR code">
<p><a class="btn" href="${esc(url)}">Open link</a></p>
</main></body></html>`;
      body.querySelector('#preview').innerHTML = `<img src="${dataUrl}" alt="QR" width="160" height="160"><p class="muted">${esc(url)}</p>`;
      downloadText(html, 'megaplan-qr-landing.html', 'text/html;charset=utf-8');
      setOut(body, `Saved megaplan-qr-landing.html\nTarget: ${url}\nTitle: ${title}`);
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
}

export function mountMedicalAbbreviationHelper(root, tool) {
  const map = {
    BP: 'blood pressure', HR: 'heart rate', RR: 'respiratory rate', BMI: 'body mass index',
    Hx: 'history', Tx: 'treatment', Dx: 'diagnosis', Rx: 'prescription',
    HTN: 'hypertension', DM: 'diabetes mellitus', DM2: 'type 2 diabetes mellitus',
    CHF: 'congestive heart failure', BID: 'twice daily', TID: 'three times daily',
    QID: 'four times daily', PRN: 'as needed', PO: 'by mouth', IV: 'intravenous',
    IM: 'intramuscular', NPO: 'nothing by mouth', SOB: 'shortness of breath',
    CBC: 'complete blood count', BMP: 'basic metabolic panel', WBC: 'white blood cell',
    pt: 'patient', Pts: 'patients'
  };
  const body = mountShell(root, tool, `
    <p class="lede">Expand common clinical abbreviations in pasted text. Educational only — not advice.</p>
    <textarea id="tool-in" class="input-area">pt with HTN, DM2 and CHF on BID meds PRN</textarea>
    <div class="button-row"><button class="btn primary" id="run" type="button">Expand abbreviations</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  noteEducational(body);
  body.querySelector('#run').onclick = () => {
    const s = body.querySelector('#tool-in').value;
    const found = [];
    const expanded = s.replace(/\b([A-Za-z][A-Za-z0-9]{0,5})\b/g, (w) => {
      const hit = map[w] || map[w.toUpperCase()] || map[w[0].toUpperCase() + w.slice(1)];
      if (hit) { found.push(`${w} = ${hit}`); return `${w} (${hit})`; }
      return w;
    });
    setOut(body, [
      expanded,
      '',
      found.length ? 'Glossary:\n' + [...new Set(found)].join('\n') : 'No known abbreviations matched. Try HTN, DM2, BID, PRN, BP, Hx…'
    ].join('\n'));
  };
}

export function mountClinicalNoteFormatter(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Format notes into a SOAP outline. Paste free text or labelled Subjective/Objective/Assessment/Plan lines.</p>
    <textarea id="tool-in" class="input-area">Subjective: mild headache for 2 days
Objective: BP 120/80, alert
Assessment: tension-type headache likely
Plan: hydration, follow up if worsens</textarea>
    <div class="button-row"><button class="btn primary" id="run" type="button">Format SOAP</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  noteEducational(body);
  body.querySelector('#run').onclick = () => {
    const raw = body.querySelector('#tool-in').value.trim();
    if (!raw) return toast('Paste a note');
    const sections = { S: [], O: [], A: [], P: [], other: [] };
    const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    let mode = 'other';
    for (const line of lines) {
      const m = line.match(/^(subjective|objective|assessment|plan|s|o|a|p)\s*[:\-]\s*(.*)$/i);
      if (m) {
        const key = m[1][0].toUpperCase();
        mode = key;
        if (m[2]) sections[key].push(m[2]);
        continue;
      }
      sections[mode] ? sections[mode].push(line) : sections.other.push(line);
    }
    if (!sections.S.length && sections.other.length) sections.S = sections.other;
    setOut(body, [
      'SOAP',
      '',
      'S:',
      ...(sections.S.length ? sections.S.map(x => '- ' + x) : ['- ']),
      '',
      'O:',
      ...(sections.O.length ? sections.O.map(x => '- ' + x) : ['- ']),
      '',
      'A:',
      ...(sections.A.length ? sections.A.map(x => '- ' + x) : ['- ']),
      '',
      'P:',
      ...(sections.P.length ? sections.P.map(x => '- ' + x) : ['- ']),
      '',
      'Educational only — not medical advice.'
    ].join('\n'));
  };
}

export function mountYoutubeThumbnailDownloader(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">List public YouTube thumbnail URLs for a watch link. Does not download the video.</p>
    <div class="field-row" style="max-width:720px">
      <input id="tool-in" class="field" placeholder="https://www.youtube.com/watch?v=…" value="https://www.youtube.com/watch?v=jNQXAC9IVRw">
      <button class="btn primary" id="run" type="button">Get thumbnails</button>
    </div>
    <div id="thumbs" style="display:flex;flex-wrap:wrap;gap:10px;margin-top:12px"></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
    <p class="note">Public thumbnail CDN only. Some sizes 404 when YouTube never generated them.</p>
  `);
  body.querySelector('#run').onclick = async () => {
    const s = body.querySelector('#tool-in').value.trim();
    const m = s.match(/[?&]v=([^&]+)/) || s.match(/youtu\.be\/([^?&/]+)/) || s.match(/^([\w-]{11})$/);
    const id = m?.[1];
    if (!id) return setOut(body, 'Error: Paste a YouTube watch URL or 11-character video id.');
    const sizes = ['maxresdefault', 'sddefault', 'hqdefault', 'mqdefault', 'default'];
    const urls = sizes.map(sz => ({ sz, href: `https://img.youtube.com/vi/${id}/${sz}.jpg` }));
    body.querySelector('#thumbs').innerHTML = urls.map(u =>
      `<a class="panel" style="padding:8px;display:block" href="${esc(u.href)}" target="_blank" rel="noopener"><img src="${esc(u.href)}" alt="${esc(u.sz)}" width="160" style="display:block;background:#ddd" onerror="this.parentElement.style.opacity=.35"><div class="muted">${esc(u.sz)}</div></a>`
    ).join('');
    // Probe which exist via inspect metadata (optional)
    const ok = [];
    for (const u of urls) {
      try {
        const j = await inspect('headers', { url: u.href });
        if (j.status === 200 && !/text\/html/i.test(j.contentType || '')) ok.push(u.href);
      } catch { /* skip */ }
    }
    setOut(body, [
      `Video id: ${id}`,
      '',
      'All public candidates:',
      ...urls.map(u => u.href),
      '',
      ok.length ? `Confirmed HTTP 200:\n${ok.join('\n')}` : 'Could not confirm sizes from here — open the candidates above (hqdefault usually exists).',
      '',
      'This does not download the video.'
    ].join('\n'));
  };
}

export function mountPublicSocialLinkExtractor(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Pull http(s) links out of pasted HTML or text.</p>
    <textarea id="tool-in" class="input-area"><a href="https://twitter.com/x">X</a>
<a href="https://instagram.com/y">IG</a>
See also https://github.com/z and https://linkedin.com/company/acme">LI</a></textarea>
    <div class="button-row"><button class="btn primary" id="run" type="button">Extract links</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = () => {
    const s = body.querySelector('#tool-in').value;
    const found = new Set();
    for (const m of s.matchAll(/https?:\/\/[^\s"'<>]+/gi)) {
      let url = m[0].replace(/[),.;]+$/g, '');
      url = url.replace(/["'].*$/, '');
      try {
        const u = new URL(url);
        found.add(u.href);
      } catch { /* skip */ }
    }
    setOut(body, found.size ? [...found].join('\n') : 'No URLs found.');
  };
}

export function mountDiceRoller(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Roll dice with common RPG notation such as 2d6, d20, or 3d8+2.</p>
    <div class="field-row" style="max-width:420px">
      <input id="tool-in" class="field" value="2d6" placeholder="NdM±K">
      <button class="btn primary" id="run" type="button">Roll</button>
    </div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = () => {
    const raw = body.querySelector('#tool-in').value.trim().toLowerCase() || '1d6';
    const m = raw.match(/^(\d*)d(\d+)([+-]\d+)?$/i);
    if (!m) return setOut(body, 'Error: Use NdM or NdM+K (example: 2d6, d20, 3d8+1).');
    const n = Math.min(100, Math.max(1, Number(m[1] || 1)));
    const sides = Math.min(1000, Math.max(2, Number(m[2])));
    const mod = Number(m[3] || 0);
    const rolls = Array.from({ length: n }, () => 1 + Math.floor(Math.random() * sides));
    const total = rolls.reduce((a, b) => a + b, 0) + mod;
    setOut(body, `Roll: ${n}d${sides}${mod ? (mod > 0 ? '+' + mod : mod) : ''}\nDice: ${rolls.join(', ')}\nTotal: ${total}`);
  };
}

const FAVICON_SIZES = [
  { name: 'favicon-16.png', size: 16 },
  { name: 'favicon-32.png', size: 32 },
  { name: 'favicon-48.png', size: 48 },
  { name: 'apple-touch-icon-180.png', size: 180 },
  { name: 'android-chrome-192.png', size: 192 },
  { name: 'android-chrome-512.png', size: 512 }
];

function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(Error('PNG encode failed'))), 'image/png');
  });
}

/** Minimal ICO with one 32×32 PNG payload (PNG-in-ICO). */
async function buildIcoFromPngBlob(pngBlob) {
  const png = new Uint8Array(await pngBlob.arrayBuffer());
  const header = new Uint8Array(6 + 16 + png.length);
  const view = new DataView(header.buffer);
  view.setUint16(0, 0, true); // reserved
  view.setUint16(2, 1, true); // type icon
  view.setUint16(4, 1, true); // count
  header[6] = 32; // width
  header[7] = 32; // height
  header[8] = 0; // colors
  header[9] = 0;
  view.setUint16(10, 1, true); // planes
  view.setUint16(12, 32, true); // bit count
  view.setUint32(14, png.length, true);
  view.setUint32(18, 22, true); // offset
  header.set(png, 22);
  return new Blob([header], { type: 'image/x-icon' });
}

export function mountFaviconPackGenerator(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Upload a square image and download a ZIP with common favicon sizes plus a web manifest snippet.</p>
    ${fileForm({ accept: 'image/*', label: 'Choose an image', run: 'Make favicon pack' })}
    <p class="note">Pack includes 16 / 32 / 48 / 180 / 192 / 512 PNGs, favicon.ico, and site.webmanifest.</p>
    <div id="preview" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px"></div>
  `);
  const drop = wireDrop(body);
  body.querySelector('#run').onclick = async () => {
    try {
      const files = drop.getFiles();
      if (!files[0]) throw Error('Choose an image first.');
      setOut(body, 'Building pack…');
      const src = await loadImageFile(files[0]);
      const zip = new (await loadJSZip())();
      const preview = body.querySelector('#preview');
      preview.innerHTML = '';
      let png32 = null;
      for (const { name, size } of FAVICON_SIZES) {
        const c = document.createElement('canvas');
        c.width = size;
        c.height = size;
        const ctx = c.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(src, 0, 0, size, size);
        const blob = await canvasToPngBlob(c);
        zip.file(name, blob);
        if (size === 32) png32 = blob;
        const url = URL.createObjectURL(blob);
        preview.insertAdjacentHTML('beforeend',
          `<div class="panel" style="padding:8px;text-align:center"><img src="${url}" width="${Math.min(64, size)}" height="${Math.min(64, size)}" alt="${esc(name)}"><div class="muted">${esc(String(size))}px</div></div>`);
        setTimeout(() => URL.revokeObjectURL(url), 20000);
      }
      if (png32) zip.file('favicon.ico', await buildIcoFromPngBlob(png32));
      const manifest = {
        name: 'MegaPLAN app',
        short_name: 'MegaPLAN',
        icons: [
          { src: '/android-chrome-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/android-chrome-512.png', sizes: '512x512', type: 'image/png' }
        ],
        theme_color: '#0f7a62',
        background_color: '#f3efe6',
        display: 'standalone'
      };
      zip.file('site.webmanifest', JSON.stringify(manifest, null, 2));
      zip.file('README.txt', [
        'MegaPLAN favicon pack',
        '',
        'Files:',
        ...FAVICON_SIZES.map(f => `- ${f.name}`),
        '- favicon.ico',
        '- site.webmanifest',
        '',
        'HTML snippet:',
        '<link rel="icon" href="/favicon.ico" sizes="any">',
        '<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">',
        '<link rel="apple-touch-icon" href="/apple-touch-icon-180.png">',
        '<link rel="manifest" href="/site.webmanifest">'
      ].join('\n'));
      const out = await zip.generateAsync({ type: 'blob' });
      downloadBlob(out, 'megaplan-favicon-pack.zip');
      setOut(body, `Saved megaplan-favicon-pack.zip\n${FAVICON_SIZES.length} PNGs + favicon.ico + site.webmanifest\nSource: ${files[0].name} · ${src.width}×${src.height}`);
      toast('Favicon pack downloaded');
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

export function mountIpAddressParser(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Parse IPv4 or IPv6 addresses (one per line).</p>
    <textarea id="tool-in" class="input-area">8.8.8.8
2001:4860:4860::8888</textarea>
    <div class="button-row"><button class="btn primary" id="run" type="button">Parse</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = () => {
    const lines = body.querySelector('#tool-in').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (!lines.length) return toast('Enter an IP');
    const out = lines.map(s => {
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) {
        const p = s.split('.').map(Number);
        if (p.some(n => n > 255)) return `${s}: invalid IPv4 octet`;
        const int = (((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3]) >>> 0;
        return `${s}\n  Octets: ${p.join(', ')}\n  Integer: ${int}\n  Class-ish: ${p[0] < 128 ? 'A' : p[0] < 192 ? 'B' : p[0] < 224 ? 'C' : 'other'}`;
      }
      if (s.includes(':')) {
        return `${s}\n  Kind: IPv6\n  Compressed form kept as entered. Expand in a dedicated IPv6 tool if needed.`;
      }
      return `${s}: not recognized as IPv4 or IPv6`;
    });
    setOut(body, out.join('\n\n'));
  };
}

/** @param {Record<string, Function>} handlers */
export function register(handlers) {
  handlers['Business Days Counter'] = mountBusinessDaysCounter;
  handlers['Business Days Calculator'] = mountBusinessDaysCounter;
  handlers['Decision Table Maker'] = mountDecisionTableMaker;
  handlers['Task Priority Matrix'] = mountTaskPriorityMatrix;
  handlers['Color Palette Generator'] = mountColorPaletteGenerator;
  handlers['Box Shadow Generator'] = mountBoxShadowGenerator;
  handlers['CSS Flexbox Generator'] = mountCssFlexboxGenerator;
  handlers['Border Radius Generator'] = mountBorderRadiusGenerator;
  handlers['CSP Helper'] = mountCspHelper;
  handlers['IP/ASN Lookup Interface'] = mountIpAsnLookup;
  handlers['ASN Lookup'] = mountIpAsnLookup;
  handlers['Domain WHOIS Interface'] = mountDomainWhois;
  handlers['Email Domain Hygiene Checker'] = mountEmailDomainHygiene;
  handlers['DNS Record Viewer'] = mountDnsRecordViewer;
  handlers['DNS Lookup'] = mountDnsRecordViewer;
  handlers['Favicon Extractor'] = mountFaviconExtractor;
  handlers['Calendar Generator'] = mountCalendarGenerator;
  handlers['Printable Ruler'] = mountPrintableRuler;
  handlers['Decision Wheel'] = mountDecisionWheel;
  handlers['Phone Country Analyzer'] = mountPhoneCountryAnalyzer;
  handlers['Unit Conversion'] = mountHealthUnitConversion;
  handlers['SVG Pattern Generator'] = mountSvgPatternGenerator;
  handlers['Responsive Breakpoint Helper'] = mountResponsiveBreakpointHelper;
  handlers['Robots Meta Generator'] = mountRobotsMetaGenerator;
  handlers['Robots.txt Viewer'] = mountRobotsTxtViewer;
  handlers['Robots.txt Inspector'] = mountRobotsTxtViewer;
  handlers['Sitemap Viewer'] = mountSitemapViewer;
  handlers['Sitemap Inspector'] = mountSitemapViewer;
  handlers['HTTP Security Header Viewer'] = mountHttpSecurityHeaderViewer;
  handlers['HTTP Headers Inspector'] = mountHttpSecurityHeaderViewer;
  handlers['Calendar Week Number'] = mountCalendarWeekNumber;
  handlers['Timezone Meeting Planner'] = mountTimezoneMeetingPlanner;
  handlers['Time Zone Converter'] = mountTimezoneMeetingPlanner;
  handlers['Date Planner'] = mountDatePlanner;
  handlers['File Name Cleaner'] = mountFileNameCleaner;
  handlers['Table Maker'] = mountTableMaker;
  handlers['CSV Previewer'] = mountCsvPreviewer;
  handlers['QR Landing Page Maker'] = mountQrLandingPageMaker;
  handlers['Medical Abbreviation Helper'] = mountMedicalAbbreviationHelper;
  handlers['Clinical Note Formatter'] = mountClinicalNoteFormatter;
  handlers['YouTube Thumbnail Downloader'] = mountYoutubeThumbnailDownloader;
  handlers['Public Social Link Extractor'] = mountPublicSocialLinkExtractor;
  handlers['Dice Roller'] = mountDiceRoller;
  handlers['IP Address Parser'] = mountIpAddressParser;
  handlers['Favicon Pack Generator'] = mountFaviconPackGenerator;
  handlers['Favicon Generator'] = mountFaviconPackGenerator;
  handlers['ICO Converter'] = mountFaviconPackGenerator;
}
