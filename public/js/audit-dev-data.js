/**
 * MegaPLAN audit fixes for Developer, Calculators, Text, and Files & Data.
 *
 * WS-INT wires register(handlers) last so these overrides win without large
 * edits to engines.js / engines-rest.js. Customer copy stays plain and honest.
 *
 * Contract: export function register(handlers)
 */

import * as kit from './kit.js';
import { textTool, fileTool } from './engines.js';
import { wrapXlsx } from './pdf-ops.js';

const {
  mountShell, setOut, calcForm, fileForm, nums, downloadBlob,
  downloadText, parseCsv, toCsv, loadJSZip, clamp, wireDrop, setProgress
} = kit;

/* ------------------------------------------------------------------ *
 * Pure helpers (also useful for Node tests)
 * ------------------------------------------------------------------ */

export function countSentences(s) {
  const t = String(s || '').trim();
  if (!t) return 0;
  const parts = t
    .replace(/\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|vs|etc|e\.g|i\.e)\./gi, m => m.replace(/\./g, ''))
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'“(\[])|(?<=[.!?])$/)
    .map(x => x.trim())
    .filter(x => /[A-Za-z0-9]/.test(x));
  if (parts.length) return parts.length;
  return /[.!?]/.test(t) ? 1 : (t.length ? 1 : 0);
}

export function businessDaysBetween(a, b) {
  const start = new Date(a); const end = new Date(b);
  if (Number.isNaN(start) || Number.isNaN(end)) throw Error('Choose two dates.');
  let lo = start <= end ? start : end;
  let hi = start <= end ? end : start;
  let n = 0;
  const cur = new Date(lo);
  while (cur <= hi) {
    const d = cur.getDay();
    if (d !== 0 && d !== 6) n++;
    cur.setDate(cur.getDate() + 1);
  }
  // Inclusive count of weekdays in the closed interval; difference style:
  // days from start morning to end morning excludes end if same calendar span
  // as "difference". Match common UX: number of weekdays from A to B exclusive of end.
  if (start.getTime() === end.getTime()) return 0;
  // recount exclusive of end date
  lo = start < end ? start : end;
  hi = start < end ? end : start;
  n = 0;
  const c = new Date(lo);
  while (c < hi) {
    const d = c.getDay();
    if (d !== 0 && d !== 6) n++;
    c.setDate(c.getDate() + 1);
  }
  return n;
}

export function rgbToHsl(r, g, b) {
  r = clamp(r, 0, 255) / 255; g = clamp(g, 0, 255) / 255; b = clamp(b, 0, 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = ((g - b) / d + (g < b ? 6 : 0)); break;
      case g: h = ((b - r) / d + 2); break;
      default: h = ((r - g) / d + 4); break;
    }
    h /= 6;
  }
  return {
    h: Math.round(h * 360),
    s: Math.round(s * 1000) / 10,
    l: Math.round(l * 1000) / 10
  };
}

export function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360 / 360;
  s = clamp(s, 0, 100) / 100;
  l = clamp(l, 0, 100) / 100;
  if (s === 0) {
    const v = Math.round(l * 255);
    return { r: v, g: v, b: v };
  }
  const hue2rgb = (p, q, t) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return {
    r: Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, h) * 255),
    b: Math.round(hue2rgb(p, q, h - 1 / 3) * 255)
  };
}

export function applyCase(s, mode) {
  const t = String(s ?? '');
  switch (mode) {
    case 'upper': return t.toUpperCase();
    case 'lower': return t.toLowerCase();
    case 'sentence': {
      const low = t.toLowerCase();
      return low.replace(/(^\s*[a-z])|([.!?]\s+[a-z])/g, m => m.toUpperCase());
    }
    case 'title':
    default:
      return t.toLowerCase().replace(/\b[\p{L}\p{N}]+/gu, w => w[0].toUpperCase() + w.slice(1));
  }
}

export function amortizationSchedule(principal, annualPct, months) {
  const p = Number(principal), r = Number(annualPct), n = Math.max(1, Math.floor(Number(months) || 0));
  if (!Number.isFinite(p) || !Number.isFinite(r) || !n) throw Error('Enter principal, rate, and months.');
  const m = r / 1200;
  const pay = m ? p * m * Math.pow(1 + m, n) / (Math.pow(1 + m, n) - 1) : p / n;
  let bal = p;
  const rows = [['Month', 'Payment', 'Interest', 'Principal', 'Balance']];
  for (let i = 1; i <= n; i++) {
    const interest = bal * m;
    let princ = pay - interest;
    if (i === n) princ = bal;
    bal = Math.max(0, bal - princ);
    rows.push([
      String(i),
      pay.toFixed(2),
      interest.toFixed(2),
      princ.toFixed(2),
      bal.toFixed(2)
    ]);
  }
  return {
    summary: `Monthly: ${pay.toFixed(2)}\nTotal paid: ${(pay * n).toFixed(2)}\nInterest: ${(pay * n - p).toFixed(2)}`,
    csv: toCsv(rows),
    rows
  };
}

export function folderTreeFromPaths(text) {
  const lines = String(text || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  if (!lines.length) return '';
  // If no path separators, keep a simple list tree
  if (!lines.some(l => /[\\/]/.test(l))) {
    return lines.map((x, i, a) => (i === a.length - 1 ? '└─ ' : '├─ ') + x).join('\n');
  }
  const root = { name: '', kids: new Map() };
  for (const line of lines) {
    const parts = line.replace(/\\/g, '/').split('/').filter(Boolean);
    let node = root;
    for (const part of parts) {
      if (!node.kids.has(part)) node.kids.set(part, { name: part, kids: new Map() });
      node = node.kids.get(part);
    }
  }
  const out = [];
  const walk = (node, prefix, isLast) => {
    if (node.name) {
      out.push(prefix + (isLast ? '└─ ' : '├─ ') + node.name);
      prefix += isLast ? '   ' : '│  ';
    }
    const kids = [...node.kids.values()];
    kids.forEach((k, i) => walk(k, prefix, i === kids.length - 1));
  };
  walk(root, '', true);
  return out.join('\n');
}

export function formatYamlLite(s) {
  // Lightweight formatter: expand tabs, trim trailing space, keep structure.
  // Not a full YAML parser — honest about that in the UI note.
  const lines = String(s || '').replace(/\t/g, '  ').split(/\r?\n/);
  const out = [];
  let prevBlank = false;
  for (let raw of lines) {
    let line = raw.replace(/\s+$/, '');
    if (!line.trim()) {
      if (!prevBlank && out.length) out.push('');
      prevBlank = true;
      continue;
    }
    prevBlank = false;
    // Ensure "key:value" becomes "key: value" when not a URL-ish value
    line = line.replace(/^(\s*[^:#\s][^:]*):\s*(?=\S)/, '$1: ');
    out.push(line);
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.join('\n');
}

export function decodeDataUri(s) {
  const m = String(s || '').trim().match(/^data:([^;,]+)?((?:;[^,]*)*);base64,(.+)$/i)
    || String(s || '').trim().match(/^data:([^;,]+)?((?:;[^,]*)*),(.+)$/i);
  if (!m) throw Error('Paste a data: URI (with ,payload).');
  const mime = m[1] || 'application/octet-stream';
  const meta = m[2] || '';
  const payload = m[3] || '';
  const isB64 = /;base64/i.test(meta) || /;base64/i.test(String(s));
  let bytes;
  if (isB64) {
    const bin = atob(payload.replace(/\s+/g, ''));
    bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(payload));
  }
  let textPreview = '';
  try {
    if (/^text\/|json|xml|javascript|svg/i.test(mime) && bytes.length <= 200000) {
      textPreview = new TextDecoder().decode(bytes);
    }
  } catch { /* binary */ }
  return { mime, bytes, textPreview, isB64 };
}

/** Parse first worksheet of a minimal XLSX (shared strings + inlineStr + numbers). */
export async function xlsxToRows(arrayBuffer) {
  const JSZip = await loadJSZip();
  const z = await JSZip.loadAsync(arrayBuffer);
  const sheetName = Object.keys(z.files).find(k => /xl\/worksheets\/sheet\d+\.xml$/i.test(k));
  if (!sheetName) throw Error('No worksheet found in this XLSX.');
  const sheetXml = await z.file(sheetName).async('text');
  let shared = [];
  const ss = Object.keys(z.files).find(k => /xl\/sharedStrings\.xml$/i.test(k));
  if (ss) {
    const ssXml = await z.file(ss).async('text');
    shared = [...ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/gi)].map(m => {
      const texts = [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/gi)].map(x => decodeXml(x[1]));
      return texts.join('');
    });
  }
  const rows = [];
  for (const rm of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gi)) {
    const cells = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/gi)) {
      const attrs = cm[1];
      const body = cm[2];
      const ref = (attrs.match(/\br="([A-Z]+)(\d+)"/i) || [])[1];
      const col = ref ? colLettersToIndex(ref) : cells.length;
      const t = (attrs.match(/\bt="([^"]+)"/i) || [])[1] || '';
      let val = '';
      if (t === 'inlineStr') {
        const tm = body.match(/<t[^>]*>([\s\S]*?)<\/t>/i);
        val = tm ? decodeXml(tm[1]) : '';
      } else if (t === 's') {
        const vm = body.match(/<v[^>]*>([\s\S]*?)<\/v>/i);
        const idx = vm ? Number(vm[1]) : -1;
        val = shared[idx] ?? '';
      } else {
        const is = body.match(/<is\b[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>/i);
        if (is) val = decodeXml(is[1]);
        else {
          const vm = body.match(/<v[^>]*>([\s\S]*?)<\/v>/i);
          val = vm ? decodeXml(vm[1]) : '';
        }
      }
      cells[col] = val;
    }
    // fill holes
    for (let i = 0; i < cells.length; i++) if (cells[i] == null) cells[i] = '';
    if (cells.some(c => String(c).trim())) rows.push(cells);
  }
  if (!rows.length) throw Error('Worksheet has no cell values.');
  return rows;
}

function colLettersToIndex(letters) {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function decodeXml(s) {
  return String(s || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

const UNIT_FAMILIES = {
  Length: { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048, yd: 0.9144, km: 1000, mi: 1609.344 },
  Weight: { kg: 1, g: 0.001, mg: 1e-6, lb: 0.45359237, oz: 0.0283495231 },
  Area: { m2: 1, cm2: 0.0001, ft2: 0.09290304, yd2: 0.83612736, acre: 4046.8564224, ha: 10000 },
  Volume: { L: 1, mL: 0.001, gal: 3.785411784, qt: 0.946352946, pint: 0.473176473, cup: 0.2365882365 },
  Speed: { 'm/s': 1, 'km/h': 1 / 3.6, mph: 0.44704, knot: 1852 / 3600 },
  Data: { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 }
};

function mountUnitFamily(root, tool) {
  const families = Object.keys(UNIT_FAMILIES);
  const body = mountShell(root, tool, `
    <div class="field-row">
      <select class="sel" id="family">${families.map(f => `<option>${f}</option>`).join('')}</select>
      <input class="num" id="n0" type="number" step="any" value="1">
      <select class="sel" id="from"></select>
      <select class="sel" id="to"></select>
    </div>
    <div class="button-row"><button class="btn primary" id="run">Convert</button></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
    <p class="note">Pick a family (length, weight, temperature-style data sizes, and more), then convert.</p>`);
  const fill = () => {
    const map = UNIT_FAMILIES[body.querySelector('#family').value];
    const opts = Object.keys(map).map(x => `<option>${x}</option>`).join('');
    body.querySelector('#from').innerHTML = opts;
    body.querySelector('#to').innerHTML = opts;
    const keys = Object.keys(map);
    if (keys[1]) body.querySelector('#to').value = keys[1];
  };
  fill();
  body.querySelector('#family').onchange = fill;
  body.querySelector('#run').onclick = () => {
    const fam = body.querySelector('#family').value;
    const map = UNIT_FAMILIES[fam];
    const v = Number(body.querySelector('#n0').value);
    const f = body.querySelector('#from').value, t = body.querySelector('#to').value;
    const r = v * map[f] / map[t];
    setOut(body, `${r} ${t}  (${fam.toLowerCase()})`);
  };
}

function zonedInstant(localIso, timeZone) {
  // Interpret datetime-local parts as wall time in `timeZone`, return Date (UTC instant).
  const m = String(localIso || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) throw Error('Choose a date and time.');
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]), h = Number(m[4]), mi = Number(m[5]), s = Number(m[6] || 0);
  // Guess UTC then refine with Intl offset in the target zone.
  let guess = Date.UTC(y, mo - 1, d, h, mi, s);
  for (let i = 0; i < 3; i++) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(new Date(guess));
    const get = t => Number(parts.find(p => p.type === t)?.value);
    const asUTC = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
    guess += Date.UTC(y, mo - 1, d, h, mi, s) - asUTC;
  }
  return new Date(guess);
}

async function loadScriptOnce(src, globalName) {
  if (globalName && globalThis[globalName]) return globalThis[globalName];
  await new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(Error('Could not load QR decoder.'));
    document.head.appendChild(s);
  });
  return globalName ? globalThis[globalName] : null;
}

async function decodeQrFromFile(file) {
  if (!file) throw Error('Choose a QR image.');
  if (typeof BarcodeDetector === 'function') {
    try {
      const det = new BarcodeDetector({ formats: ['qr_code'] });
      const bmp = await createImageBitmap(file);
      const codes = await det.detect(bmp);
      if (codes?.[0]?.rawValue) return codes[0].rawValue;
    } catch { /* fall through */ }
  }
  // jsQR UMD build (more reliable than bare ESM in some browsers)
  const jsQR = await loadScriptOnce('https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js', 'jsQR');
  if (typeof jsQR !== 'function') throw Error('QR decoder unavailable offline.');
  const bmp = await createImageBitmap(file);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(bmp, 0, 0);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const code = jsQR(img.data, img.width, img.height);
  if (!code?.data) throw Error('No QR code found in that image.');
  return code.data;
}

/* ------------------------------------------------------------------ *
 * register()
 * ------------------------------------------------------------------ */

/**
 * @param {Record<string, Function>} handlers
 */
export function register(handlers) {
  if (!handlers || typeof handlers !== 'object') throw Error('register(handlers) needs an object');

  /* TEXT */
  handlers['Sentence Counter'] = (r, t) => textTool(r, t, s => `Sentences: ${countSentences(s)}`);

  handlers['Case Converter'] = (r, t) => textTool(r, t, (s, body) => applyCase(s, body.querySelector('#case')?.value || 'title'),
    `<select id="case" class="sel" style="margin-top:8px"><option value="title">Title case</option><option value="upper">UPPERCASE</option><option value="lower">lowercase</option><option value="sentence">Sentence case</option></select>`);

  handlers['List to CSV'] = (r, t) => textTool(r, t, s => {
    const rows = s.split(/\r?\n/).filter(l => l.length);
    return toCsv(rows.map(line => [line]));
  }, '<p class="muted">Each line becomes one CSV cell (quoted when needed).</p>');

  handlers['Find and Replace'] = (r, t) => textTool(r, t, (s, body) => {
    const find = body.querySelector('#find').value;
    if (!find) throw Error('Enter text to find.');
    return s.replaceAll(find, body.querySelector('#repl').value);
  }, `<div class="field-row" style="margin-top:8px"><input id="find" class="field" placeholder="Find"><input id="repl" class="field" placeholder="Replace with"></div>`);

  handlers['QR to Text'] = (r, t) => {
    const body = mountShell(r, t, `
      <p class="note">Reads a QR image in this browser (BarcodeDetector when available, otherwise a local decoder). Paste is not enough — choose an image.</p>
      ${fileForm({ accept: 'image/*', label: 'Choose a QR image', run: 'Read QR' })}`);
    const drop = wireDrop(body);
    body.querySelector('#run').onclick = async () => {
      try {
        setProgress(body, 20, 'Reading…');
        const files = drop.getFiles();
        const text = await decodeQrFromFile(files[0]);
        setOut(body, text);
        setProgress(body, 100, 'Done');
        setTimeout(() => setProgress(body, null), 600);
      } catch (e) {
        setProgress(body, null);
        setOut(body, 'Error: ' + e.message);
      }
    };
  };

  /* DEVELOPER */
  handlers['YAML Formatter'] = (r, t) => textTool(r, t, s => formatYamlLite(s),
    '<p class="muted">Indents and spacing cleaner for YAML-like text. Not a full schema validator.</p>');

  handlers['RGB HSL Converter'] = (r, t) => {
    const body = mountShell(r, t, `
      <div class="field-row">
        <label class="field-label">Mode
          <select id="mode" class="sel"><option value="rgb">RGB → HSL</option><option value="hsl">HSL → RGB</option></select>
        </label>
        <label class="field-label">A<input class="num" id="n0" type="number" step="any" value="255"></label>
        <label class="field-label">B<input class="num" id="n1" type="number" step="any" value="0"></label>
        <label class="field-label">C<input class="num" id="n2" type="number" step="any" value="0"></label>
      </div>
      <div class="button-row"><button class="btn primary" id="run">Convert</button></div>
      <pre id="tool-out" class="out" style="margin-top:12px"></pre>
      <p class="muted">A/B/C are R/G/B (0–255) or H/S/L (H 0–360, S/L 0–100).</p>`);
    body.querySelector('#run').onclick = () => {
      const [a, b, c] = nums(body, 3);
      if (body.querySelector('#mode').value === 'hsl') {
        const { r: rr, g, b: bb } = hslToRgb(a, b, c);
        const hex = [rr, g, bb].map(x => clamp(x, 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase();
        setOut(body, `hsl(${a}, ${b}%, ${c}%)\nrgb(${rr}, ${g}, ${bb})\nHEX: #${hex}`);
      } else {
        const hsl = rgbToHsl(a, b, c);
        const hex = [a, b, c].map(x => clamp(x, 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase();
        setOut(body, `rgb(${a}, ${b}, ${c})\nHSL: hsl(${hsl.h}, ${hsl.s}%, ${hsl.l}%)\nHEX: #${hex}`);
      }
    };
  };

  handlers['XML Formatter'] = (r, t) => textTool(r, t, s => {
    const doc = new DOMParser().parseFromString(s, 'application/xml');
    if (doc.querySelector('parsererror')) throw Error(doc.querySelector('parsererror').textContent);
    const ser = new XMLSerializer().serializeToString(doc);
    // Indent roughly
    let pad = 0;
    return ser.replace(/(>)(<)(\/*)/g, '$1\n$2$3').split('\n').map(line => {
      if (/^<\//.test(line)) pad = Math.max(0, pad - 1);
      const out = '  '.repeat(pad) + line;
      if (/^<[^!?/][^>]*[^/]>$/.test(line)) pad++;
      return out;
    }).join('\n');
  });

  /* CALCULATORS */
  handlers['Business Days Calculator'] = (r, t) => {
    const body = mountShell(r, t, `
      <div class="field-row">
        <label class="field-label">From<input id="a" class="field" type="date"></label>
        <label class="field-label">To<input id="b" class="field" type="date"></label>
      </div>
      <div class="button-row"><button class="btn primary" id="run">Count business days</button></div>
      <pre id="tool-out" class="out" style="margin-top:12px"></pre>
      <p class="note">Counts Monday–Friday between the dates (end date excluded). Holidays are not subtracted.</p>`);
    body.querySelector('#run').onclick = () => {
      try {
        const a = body.querySelector('#a').value, b = body.querySelector('#b').value;
        if (!a || !b) throw Error('Choose two dates.');
        const n = businessDaysBetween(a + 'T00:00:00', b + 'T00:00:00');
        const cal = Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000);
        setOut(body, `Business days: ${n}\nCalendar days: ${cal}`);
      } catch (e) { setOut(body, 'Error: ' + e.message); }
    };
  };

  handlers['Time Zone Converter'] = (r, t) => {
    const z = ['UTC', 'Asia/Kolkata', 'Europe/London', 'America/New_York', 'Asia/Dubai', 'Asia/Tokyo', 'America/Los_Angeles', 'Australia/Sydney'];
    const body = mountShell(r, t, `
      <input id="time" class="field" type="datetime-local">
      <div class="field-row">
        <label class="field-label">From<select id="from" class="sel">${z.map(x => `<option>${x}</option>`).join('')}</select></label>
        <label class="field-label">To<select id="to" class="sel">${z.map((x, i) => `<option ${i === 1 ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      </div>
      <div class="button-row"><button class="btn primary" id="run">Convert</button></div>
      <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
    body.querySelector('#run').onclick = () => {
      try {
        const v = body.querySelector('#time').value;
        const from = body.querySelector('#from').value;
        const to = body.querySelector('#to').value;
        const instant = zonedInstant(v, from);
        const fmt = tz => new Intl.DateTimeFormat('en-GB', { timeZone: tz, dateStyle: 'full', timeStyle: 'long' }).format(instant);
        setOut(body, `From (${from}):\n${fmt(from)}\n\nTo (${to}):\n${fmt(to)}\n\nUTC: ${instant.toISOString()}`);
      } catch (e) { setOut(body, 'Error: ' + e.message); }
    };
  };

  handlers['Loan Amortization'] = (r, t) => {
    const body = mountShell(r, t, calcForm(['Principal', 'Annual %', 'Months']));
    body.querySelector('#run').onclick = () => {
      try {
        const [p, rate, months] = nums(body, 3);
        const { summary, csv } = amortizationSchedule(p, rate, months);
        downloadText(csv, 'megaplan-amortization.csv', 'text/csv');
        setOut(body, summary + '\n\nSchedule CSV downloaded (first months):\n' + csv.split('\n').slice(0, 8).join('\n') + (Number(months) > 6 ? '\n…' : ''));
      } catch (e) { setOut(body, 'Error: ' + e.message); }
    };
  };

  handlers['Unit Converter'] = (r, t) => mountUnitFamily(r, t);

  /* FILES & DATA */
  handlers['CSV Cleaner'] = (r, t) => textTool(r, t, s => {
    const rows = parseCsv(s).map(row => row.map(c => String(c ?? '').trim()));
    if (!rows.length) return '';
    rows[0] = rows[0].map(h => h.toLowerCase().replace(/\s+/g, '_').replace(/[^\w.-]/g, ''));
    return toCsv(rows);
  }, '<p class="muted">Trims cells and normalizes the header row to snake_case.</p>');

  handlers['TXT to CSV'] = (r, t) => textTool(r, t, (s, body) => {
    const mode = body.querySelector('#delim')?.value || 'ws';
    const lines = s.split(/\r?\n/).filter(l => l.length);
    if (mode === 'line') return toCsv(lines.map(l => [l]));
    if (mode === 'comma') return toCsv(lines.map(l => l.split(',').map(x => x.trim())));
    if (mode === 'tab') return toCsv(lines.map(l => l.split('\t')));
    return toCsv(lines.map(l => l.trim().split(/\s+/)));
  }, `<select id="delim" class="sel" style="margin-top:8px"><option value="ws">Split on spaces</option><option value="comma">Split on commas</option><option value="tab">Split on tabs</option><option value="line">One cell per line</option></select>`);

  handlers['CSV to XLSX'] = (r, t) => textTool(r, t, async s => {
    const rows = parseCsv(s);
    if (!rows.length) throw Error('Paste CSV first.');
    const JSZip = await loadJSZip();
    const blob = await wrapXlsx(JSZip, rows);
    downloadBlob(blob, 'megaplan.xlsx');
    return `Wrote megaplan.xlsx (${rows.length} row${rows.length === 1 ? '' : 's'}).`;
  });

  handlers['XLSX to CSV'] = (r, t) => fileTool(r, t, { accept: '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', label: 'Choose XLSX', run: 'Extract CSV' }, async files => {
    if (!files[0]) throw Error('Choose a file.');
    const rows = await xlsxToRows(await files[0].arrayBuffer());
    const csv = toCsv(rows);
    downloadText(csv, 'megaplan.csv', 'text/csv');
    return csv.slice(0, 20000);
  });

  handlers['Folder Tree Generator'] = (r, t) => textTool(r, t, s => folderTreeFromPaths(s),
    '<p class="muted">Paste paths like <code>src/a.js</code> (one per line). Nested folders get tree prefixes.</p>');

  handlers['File Size Calculator'] = (r, t) => {
    const shell = mountShell(r, t, `
      <div class="field-row">
        <input class="num" id="n0" type="number" step="any" value="2048" placeholder="Value">
        <select class="sel" id="from"><option selected>B</option><option>KB</option><option>MB</option><option>GB</option><option>TB</option></select>
        <select class="sel" id="to"><option>B</option><option selected>KB</option><option>MB</option><option>GB</option><option>TB</option></select>
      </div>
      <div class="dropzone" id="drop" data-label="Choose files (optional)"><div class="dz-label">Choose files (optional)</div>
        <div class="muted" style="margin-top:6px">Drop files to sum sizes. They stay on this device.</div>
        <input id="file" class="hidden" type="file" multiple>
      </div>
      <div id="file-chips" class="chip-row"></div>
      <div class="button-row"><button class="btn primary" id="run">Calculate</button></div>
      <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
    const drop = wireDrop(shell);
    const map = UNIT_FAMILIES.Data;
    shell.querySelector('#run').onclick = () => {
      const files = drop.getFiles();
      if (files.length) {
        const total = files.reduce((n, f) => n + f.size, 0);
        setOut(shell, files.map(f => `${f.name}: ${f.size} B (${(f.size / 1024).toFixed(2)} KB)`).join('\n')
          + `\n\nTotal: ${total} B\nKB: ${(total / 1024).toFixed(2)}\nMB: ${(total / 1048576).toFixed(4)}`);
        return;
      }
      const v = Number(shell.querySelector('#n0').value);
      const f = shell.querySelector('#from').value, to = shell.querySelector('#to').value;
      const bytes = v * map[f];
      setOut(shell, `${v} ${f} = ${bytes / map[to]} ${to}\nBytes: ${bytes}`);
    };
  };

  handlers['Data URI Decoder'] = (r, t) => textTool(r, t, (s) => {
    const { mime, bytes, textPreview } = decodeDataUri(s);
    const name = 'megaplan-decoded' + (mime.includes('png') ? '.png' : mime.includes('jpeg') ? '.jpg' : mime.includes('json') ? '.json' : mime.includes('text') ? '.txt' : '.bin');
    downloadBlob(new Blob([bytes], { type: mime }), name);
    const head = `MIME: ${mime}\nBytes: ${bytes.length}\nDownloaded ${name}`;
    if (textPreview) return `${head}\n\nPreview:\n${textPreview.slice(0, 8000)}`;
    const hex = [...bytes.slice(0, 64)].map(b => b.toString(16).padStart(2, '0')).join(' ');
    return `${head}\n\nHex preview:\n${hex}${bytes.length > 64 ? ' …' : ''}`;
  });

  handlers['Data URI Encoder'] = (r, t) => fileTool(r, t, { label: 'Choose a file', run: 'Encode' }, async files => {
    if (!files[0]) throw Error('Choose a file.');
    const buf = new Uint8Array(await files[0].arrayBuffer());
    const max = 400000;
    const slice = buf.slice(0, max);
    const b64 = btoa(String.fromCharCode(...slice));
    const uri = `data:${files[0].type || 'application/octet-stream'};base64,${b64}`;
    if (buf.length > max) return `${uri}\n\nNote: truncated to ${max} bytes of ${buf.length} (browser safety cap).`;
    return uri;
  });

  handlers['File Extension Extractor'] = (r, t) => textTool(r, t, s => s.split(/\r?\n/).map(n => {
    const base = n.trim().split(/[\\/]/).pop() || '';
    if (!base.includes('.')) return '';
    const m = base.match(/(\.tar\.(?:gz|bz2|xz)|\.user\.js|\.[^.]+)$/i);
    return m ? m[1].replace(/^\./, '') : (base.split('.').pop() || '');
  }).join('\n'));

  handlers['File Renamer Pattern Generator'] = (r, t) => textTool(r, t, (s, body) => {
    const pat = body.querySelector('#p').value || 'file-{n}{ext}';
    return s.split(/\r?\n/).filter(Boolean).map((n, i) => {
      const base = n.trim().split(/[\\/]/).pop() || n;
      const dot = base.lastIndexOf('.');
      const stem = dot > 0 ? base.slice(0, dot) : base;
      const ext = dot > 0 ? base.slice(dot) : '';
      let out = pat
        .replaceAll('{n}', String(i + 1))
        .replaceAll('{name}', stem)
        .replaceAll('{ext}', ext)
        .replaceAll('{i}', String(i));
      // If the pattern never mentions {ext}, keep the original extension.
      if (!pat.includes('{ext}') && ext && !out.endsWith(ext)) out += ext;
      return out;
    }).join('\n');
  }, `<input id="p" class="field" style="margin-top:8px" value="file-{n}{ext}"><p class="muted">Tokens: {n} index, {name} stem, {ext} including dot.</p>`);

  // Round floating unit conversions for Speed (and keep Length/etc. precise enough).
  handlers['Speed Converter'] = (r, t) => {
    const units = UNIT_FAMILIES.Speed;
    const opts = Object.keys(units).map(x => `<option>${x}</option>`).join('');
    const body = mountShell(r, t, `
      <div class="field-row">
        <input class="num" id="n0" type="number" step="any" value="1">
        <select class="sel" id="from">${opts}</select>
        <select class="sel" id="to">${opts}</select>
      </div>
      <div class="button-row"><button class="btn primary" id="run">Convert</button></div>
      <pre id="tool-out" class="out" style="margin-top:12px"></pre>`);
    body.querySelector('#to').value = 'km/h';
    body.querySelector('#run').onclick = () => {
      const v = Number(body.querySelector('#n0').value);
      const f = body.querySelector('#from').value, to = body.querySelector('#to').value;
      const r0 = v * units[f] / units[to];
      const shown = Math.abs(r0) >= 1e6 || (Math.abs(r0) > 0 && Math.abs(r0) < 1e-6)
        ? r0.toExponential(6)
        : +r0.toFixed(8);
      setOut(body, `${shown} ${to}  (speed)`);
    };
  };
}
