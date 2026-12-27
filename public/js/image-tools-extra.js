/**
 * Image tool replacements (§3.1):
 * - Open Graph Image Maker (was Placeholder Image Generator)
 * - Color-vision simulation (was grayscale-only Color Blindness Simulator)
 * - Image URL Saver (was Public Image Downloader that only printed the URL)
 */
import {
  esc, downloadBlob, mountShell, setOut, toast, canvasToFile, loadImageFile, fileForm, wireDrop
} from './kit.js';

export const OG_PRESETS = {
  'og-1200x630': { w: 1200, h: 630, label: 'Open Graph 1200×630' },
  'square-1080': { w: 1080, h: 1080, label: 'Square 1080×1080' },
  'twitter-1200x600': { w: 1200, h: 600, label: 'Wide 1200×600' }
};

/**
 * Draw a social share image onto a canvas.
 * @returns {{ canvas: HTMLCanvasElement, width: number, height: number }}
 */
export function drawOgImage({
  title = 'Title',
  subtitle = '',
  width = 1200,
  height = 630,
  bg = '#121614',
  accent = '#0f7a62',
  ink = '#f3efe6',
  muted = '#b7c0b8',
  canvas = undefined
} = {}) {
  const w = Math.max(64, Math.round(Number(width) || 1200));
  const h = Math.max(64, Math.round(Number(height) || 630));
  const c = canvas === undefined
    ? (typeof document !== 'undefined' ? document.createElement('canvas') : null)
    : canvas;
  let ctx = null;
  try { ctx = c && typeof c.getContext === 'function' ? c.getContext('2d') : null; } catch { ctx = null; }
  if (!c || !ctx) return { canvas: null, width: w, height: h };
  c.width = w;
  c.height = h;

  // Backdrop
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, accent + '33');
  grad.addColorStop(1, 'transparent');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 18, h);

  const pad = Math.round(w * 0.07);
  const maxTextW = w - pad * 2;

  // Brand mark
  ctx.fillStyle = accent;
  ctx.font = `600 ${Math.round(h * 0.045)}px "Segoe UI", ui-sans-serif, system-ui, sans-serif`;
  ctx.fillText('MegaPLAN', pad, pad + Math.round(h * 0.04));

  // Title (wrap)
  const titleSize = Math.round(Math.min(72, h * 0.11));
  ctx.fillStyle = ink;
  ctx.font = `700 ${titleSize}px "Segoe UI", ui-sans-serif, system-ui, sans-serif`;
  const titleLines = wrapCanvasText(ctx, String(title || 'Untitled').slice(0, 120), maxTextW);
  let y = pad + Math.round(h * 0.22);
  for (const line of titleLines.slice(0, 4)) {
    ctx.fillText(line, pad, y);
    y += Math.round(titleSize * 1.15);
  }

  if (subtitle) {
    y += Math.round(h * 0.04);
    const subSize = Math.round(Math.min(32, h * 0.045));
    ctx.fillStyle = muted;
    ctx.font = `400 ${subSize}px "Segoe UI", ui-sans-serif, system-ui, sans-serif`;
    for (const line of wrapCanvasText(ctx, String(subtitle).slice(0, 180), maxTextW).slice(0, 3)) {
      ctx.fillText(line, pad, y);
      y += Math.round(subSize * 1.25);
    }
  }

  // Size caption
  ctx.fillStyle = muted;
  ctx.font = `400 ${Math.round(h * 0.028)}px ui-monospace, monospace`;
  ctx.fillText(`${w}×${h}`, pad, h - pad / 2);

  return { canvas: c, width: w, height: h };
}

function wrapCanvasText(ctx, text, maxWidth) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const trial = line ? `${line} ${w}` : w;
    if (ctx.measureText(trial).width <= maxWidth) line = trial;
    else {
      if (line) lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

/**
 * Machado et al. / Brettel-style linear RGB matrices for dichromacy simulation.
 * Values are applied in linear RGB after sRGB decode.
 */
export const CVD_MATRICES = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998]
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.241040, 0.737759, 0.021201],
    [-0.074311, 0.081346, 0.993001]
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.303900]
  ],
  achromatopsia: [
    [0.2126, 0.7152, 0.0722],
    [0.2126, 0.7152, 0.0722],
    [0.2126, 0.7152, 0.0722]
  ]
};

function srgbToLinear(c) {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(c) {
  const x = Math.min(1, Math.max(0, c));
  const v = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(255, Math.max(0, v * 255)));
}

/**
 * Apply a CVD matrix to ImageData in place (or to a copy).
 * @param {ImageData} imageData
 * @param {'protanopia'|'deuteranopia'|'tritanopia'|'achromatopsia'} type
 * @param {{ copy?: boolean }} [opts]
 */
export function applyCvdToImageData(imageData, type, opts = {}) {
  const m = CVD_MATRICES[type];
  if (!m) throw Error('Unknown simulation type.');
  const src = imageData.data;
  const outData = opts.copy ? new Uint8ClampedArray(src) : src;
  for (let i = 0; i < src.length; i += 4) {
    const r = srgbToLinear(src[i]);
    const g = srgbToLinear(src[i + 1]);
    const b = srgbToLinear(src[i + 2]);
    const R = m[0][0] * r + m[0][1] * g + m[0][2] * b;
    const G = m[1][0] * r + m[1][1] * g + m[1][2] * b;
    const B = m[2][0] * r + m[2][1] * g + m[2][2] * b;
    outData[i] = linearToSrgb(R);
    outData[i + 1] = linearToSrgb(G);
    outData[i + 2] = linearToSrgb(B);
    outData[i + 3] = src[i + 3];
  }
  if (opts.copy) return new ImageData(outData, imageData.width, imageData.height);
  return imageData;
}

export function simulateColorVision(sourceCanvas, type) {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const srcCtx = sourceCanvas.getContext('2d');
  const imageData = srcCtx.getImageData(0, 0, w, h);
  applyCvdToImageData(imageData, type);
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  out.getContext('2d').putImageData(imageData, 0, 0);
  return out;
}

/**
 * Fetch a public image URL the user has rights to.
 * Returns a Blob on success; throws when CORS/network blocks.
 */
export async function fetchPublicImage(url, { fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  const raw = String(url || '').trim();
  if (!raw) throw Error('Paste an image URL.');
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw Error('That does not look like a valid URL.');
  }
  if (!/^https?:$/i.test(parsed.protocol)) throw Error('Only http(s) image URLs are supported.');
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i.test(parsed.hostname)) {
    throw Error('Localhost and loopback addresses are blocked.');
  }
  if (/^(10\.|192\.168\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(parsed.hostname) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(parsed.hostname)) {
    throw Error('Private network addresses are blocked.');
  }

  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  let res;
  try {
    res = await fetchImpl(parsed.toString(), {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      signal: ctrl?.signal
    });
  } catch (e) {
    if (e?.name === 'AbortError') throw Error('Timed out fetching the image.');
    throw Error('Fetch failed. The host may block cross-origin downloads (CORS).');
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!res.ok) throw Error(`Image host returned HTTP ${res.status}.`);
  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (type && !type.startsWith('image/') && type !== 'application/octet-stream') {
    throw Error(`URL did not return an image (got ${type || 'unknown type'}).`);
  }
  const buf = await res.arrayBuffer();
  if (!buf.byteLength) throw Error('Empty response from image host.');
  if (buf.byteLength > 25 * 1024 * 1024) throw Error('Image is larger than 25 MB.');
  const ext = guessExt(type, parsed.pathname);
  const blob = new Blob([buf], { type: type.startsWith('image/') ? type : 'application/octet-stream' });
  return { blob, contentType: blob.type, byteLength: buf.byteLength, filename: `megaplan-image${ext}` };
}

function guessExt(type, pathname) {
  if (type.includes('jpeg') || type.includes('jpg')) return '.jpg';
  if (type.includes('png')) return '.png';
  if (type.includes('webp')) return '.webp';
  if (type.includes('gif')) return '.gif';
  if (type.includes('svg')) return '.svg';
  const m = String(pathname).match(/\.(jpe?g|png|gif|webp|svg)$/i);
  return m ? `.${m[1].toLowerCase().replace('jpeg', 'jpg')}` : '.bin';
}

function ogMount(root, tool) {
  const presetOpts = Object.entries(OG_PRESETS)
    .map(([id, p]) => `<option value="${esc(id)}">${esc(p.label)}</option>`)
    .join('');
  const body = mountShell(root, tool, `
    <div class="field-row">
      <input class="field" id="title" placeholder="Title" value="Product launch notes" style="grid-column: span 2">
      <select id="preset" class="sel">${presetOpts}</select>
    </div>
    <input class="field" id="subtitle" placeholder="Subtitle (optional)" value="Optional subtitle" style="margin-top:8px;width:100%">
    <p class="note">PNG at the selected size (title + subtitle).</p>
    <div class="button-row">
      <button class="btn primary" id="run">Download OG PNG</button>
      <button class="btn secondary" id="preview-btn">Preview</button>
    </div>
    <div class="preview-stage" id="preview" style="margin-top:12px"><span class="muted">Preview</span></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);

  const render = async (download) => {
    const preset = OG_PRESETS[body.querySelector('#preset').value] || OG_PRESETS['og-1200x630'];
    const { canvas, width, height } = drawOgImage({
      title: body.querySelector('#title').value.trim(),
      subtitle: body.querySelector('#subtitle').value.trim(),
      width: preset.w,
      height: preset.h
    });
    const stage = body.querySelector('#preview');
    stage.innerHTML = '';
    const view = document.createElement('canvas');
    const scale = Math.min(1, 640 / width);
    view.width = Math.round(width * scale);
    view.height = Math.round(height * scale);
    view.getContext('2d').drawImage(canvas, 0, 0, view.width, view.height);
    stage.appendChild(view);
    if (download) {
      await canvasToFile(canvas, 'image/png', 1, `megaplan-og-${width}x${height}.png`);
      setOut(body, `Saved PNG · ${width}×${height}`);
      toast('Downloaded');
    } else {
      setOut(body, `Preview · ${width}×${height}`);
    }
  };

  body.querySelector('#run').onclick = () => render(true).catch(e => setOut(body, 'Error: ' + e.message));
  body.querySelector('#preview-btn').onclick = () => render(false).catch(e => setOut(body, 'Error: ' + e.message));
}

function colorVisionMount(root, tool) {
  const body = mountShell(root, tool, fileForm({
    accept: 'image/*',
    label: 'Choose an image',
    run: 'Simulate',
    extra: `
      <div class="field-row" style="margin-top:8px">
        <select id="cvd" class="sel">
          <option value="protanopia">Protanopia (red-weak)</option>
          <option value="deuteranopia" selected>Deuteranopia (green-weak)</option>
          <option value="tritanopia">Tritanopia (blue-weak)</option>
          <option value="achromatopsia">Achromatopsia (monochrome)</option>
        </select>
      </div>
      <p class="note">Protan / deutan / tritan / monochrome simulation on your image. Approximate only.</p>
      <div class="preview-stage" id="preview" style="margin-top:12px"><span class="muted">Preview</span></div>
    `
  }));
  const drop = wireDrop(body);
  body.querySelector('#run').onclick = async () => {
    try {
      const files = drop.getFiles();
      if (!files[0]) throw Error('Choose an image first.');
      const src = await loadImageFile(files[0]);
      const type = body.querySelector('#cvd').value;
      const out = simulateColorVision(src, type);
      const stage = body.querySelector('#preview');
      stage.innerHTML = '';
      const view = document.createElement('canvas');
      const scale = Math.min(1, 520 / Math.max(1, out.width));
      view.width = Math.max(1, Math.round(out.width * scale));
      view.height = Math.max(1, Math.round(out.height * scale));
      view.getContext('2d').drawImage(out, 0, 0, view.width, view.height);
      stage.appendChild(view);
      await canvasToFile(out, 'image/png', 1, `megaplan-cvd-${type}.png`);
      setOut(body, `Saved ${type} simulation · ${out.width}×${out.height}`);
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

function imageUrlSaverMount(root, tool) {
  const body = mountShell(root, tool, `
    <input class="field" id="url" placeholder="https://example.com/image.png" style="width:100%">
    <p class="note">Downloads the image if the host allows CORS. Blocks localhost and private IPs. Does not bypass hotlink protection.</p>
    <div class="button-row"><button class="btn primary" id="run">Save image</button></div>
    <div class="preview-stage" id="preview" style="margin-top:12px"><span class="muted">Preview</span></div>
    <pre id="tool-out" class="out" style="margin-top:12px"></pre>
  `);
  body.querySelector('#run').onclick = async () => {
    try {
      setOut(body, 'Fetching…');
      const result = await fetchPublicImage(body.querySelector('#url').value);
      downloadBlob(result.blob, result.filename);
      const stage = body.querySelector('#preview');
      stage.innerHTML = '';
      if (result.contentType.startsWith('image/') && result.contentType !== 'image/svg+xml') {
        const url = URL.createObjectURL(result.blob);
        const img = document.createElement('img');
        img.src = url;
        img.alt = 'Downloaded image';
        img.style.maxWidth = '100%';
        stage.appendChild(img);
        setTimeout(() => URL.revokeObjectURL(url), 12000);
      } else {
        stage.innerHTML = `<span class="muted">Saved ${esc(result.filename)} (${result.byteLength} bytes).</span>`;
      }
      setOut(body, `Saved ${result.filename} · ${result.byteLength} bytes · ${result.contentType}`);
      toast('Image saved');
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
}

/**
 * @param {Record<string, Function>} handlers
 */
export function register(handlers) {
  handlers['Open Graph Image Maker'] = ogMount;
  handlers['Placeholder Image Generator'] = ogMount; // replace until WS-K renames the row
  handlers['OG Image Maker'] = ogMount;
  handlers['Color-vision simulation'] = colorVisionMount;
  handlers['Color Blindness Simulator'] = colorVisionMount; // replace until WS-K renames the row
  handlers['Image URL Saver'] = imageUrlSaverMount;
  handlers['Public Image Downloader'] = imageUrlSaverMount; // replace until WS-K renames the row
}
