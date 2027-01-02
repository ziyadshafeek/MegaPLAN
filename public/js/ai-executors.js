/**
 * MegaPLAN AI Mode — executor runtime.
 *
 * Every planner step marked `auto` has a real implementation here.
 * Failures return `{ ok:false, summary }` — never a fabricated success.
 * Happy path does not require `/api/ai`.
 */
import { loadPdfLib as loadPdfLibBrowser, loadPdfJs as loadPdfJsBrowser, downloadBlob, downloadText, parseCsv, toCsv } from './kit.js';
import { draftToolSpec, normalizeRequest, PDF_RUNNABLE_OPS, pdfOpFor } from './planner.js';
import { runTool } from './toolbus.js';
import { createPresentation } from './presentation-tool.js';
import { buildCommercialPdf, parseLineItems, parseKeyValues } from './business-docs.js';
import { keyPoints, makeFlashcards, renderStudyGuide, summariseLongText } from './note-tools.js';

function ok(summary, extra = {}) { return { ok: true, summary, ...extra }; }
function fail(summary, extra = {}) { return { ok: false, summary, error: summary, ...extra }; }

/** Prefer the browser CDN helpers; fall back to the npm package in Node tests. */
async function loadPdfLib() {
  try {
    return await loadPdfLibBrowser();
  } catch {
    return import('pdf-lib');
  }
}

async function loadPdfJs() {
  try {
    return await loadPdfJsBrowser();
  } catch {
    throw Error('PDF.js is only available in the browser for this step.');
  }
}

export function triggerDownload(blob, name) {
  if (typeof document === 'undefined') return;
  try { downloadBlob(blob, name); } catch { /* Node / headless */ }
}

export function canExecute(executor) {
  return Boolean(EXECUTORS[executor]);
}

export const EXECUTOR_NAMES = [];

/** Read a File/Blob as text (Blob.text + FileReader fallback). */
export function readFileText(file) {
  if (typeof file?.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    if (typeof FileReader === 'undefined') return reject(Error('this browser cannot read files as text'));
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(Error('the file could not be read'));
    reader.readAsText(file);
  });
}

export function countWords(text) {
  const s = String(text || '').trim();
  if (!s) return 0;
  return s.split(/\s+/).filter(Boolean).length;
}

export function truncate(s, n = 6000) {
  const t = String(s || '');
  return t.length <= n ? t : t.slice(0, n) + '\n…';
}

/**
 * Pull the user's content out of a request without counting the instruction.
 * Sources, in order: quoted text, text after ":" / blank line / "---".
 * Lone instructions like "count words in this" return ''.
 */
export function extractPromptContent(prompt) {
  const raw = String(prompt || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return '';

  const quoted = raw.match(/["“”]([^"“”]{1,20000})["“”]/) || raw.match(/'([^']{1,20000})'/);
  if (quoted?.[1]?.trim()) return quoted[1].trim();

  const fence = raw.match(/```(?:\w+)?\n([\s\S]+?)```/);
  if (fence?.[1]?.trim()) return fence[1].trim();

  const parts = raw.split(/\n\s*\n/);
  if (parts.length >= 2) {
    const after = parts.slice(1).join('\n\n').trim();
    if (after) return after;
  }

  const dash = raw.match(/(?:^|\n)---+\s*\n([\s\S]+)$/);
  if (dash?.[1]?.trim()) return dash[1].trim();

  const colon = raw.match(/^[^\n]{0,160}:\s*\n?([\s\S]+)$/);
  if (colon?.[1]?.trim()) {
    const body = colon[1].trim();
    // Reject if the "body" is still just instructional filler.
    if (!/^(?:this|that|it|please|here|the text|the file|my text|my file)\.?$/i.test(body)) return body;
  }

  return '';
}

export const ASK_FOR_CONTENT =
  'No content to work on. Attach a text file, paste the text after a blank line, or put it in quotes.';

function isTextualFile(file) {
  if (!file) return false;
  return Boolean(
    file.type?.startsWith('text/') ||
    /^(application\/(json|xml|csv))$/i.test(file.type || '') ||
    /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|html?|css|js|mjs|ts|py|log|srt|vtt)$/i.test(file.name || '')
  );
}

/**
 * Resolve the text a tool should process.
 * Priority: attached text files → prior step output → quoted/delimited prompt content.
 * Never returns the bare instruction ("count words in this").
 */
export async function resolveToolContent(step, ctx = {}) {
  const files = ctx.files || step.ctx?.files || [];
  for (const entry of files) {
    const file = entry?.file instanceof Blob ? entry.file : entry;
    if (!isTextualFile(file)) continue;
    try {
      const text = await readFileText(file);
      if (String(text).trim()) return { text: String(text), source: 'file', name: file.name };
    } catch { /* try next */ }
  }

  const prior = textOf({ ...step, ctx: { ...ctx, results: ctx.results || step.ctx?.results || {} } });
  if (prior.trim()) return { text: prior, source: 'prior' };

  const fromPrompt = extractPromptContent(ctx.prompt || step.ctx?.prompt || step.params?.content || '');
  if (fromPrompt) return { text: fromPrompt, source: 'prompt' };

  // Explicit content param only when the planner/executor set it separately from the instruction.
  if (step.params?.content && String(step.params.content).trim()) {
    return { text: String(step.params.content).trim(), source: 'params' };
  }

  return { text: '', source: null };
}

/** Local runners for common text tools — used for chaining and Node tests. */
export function runLocalTextTool(slug, input) {
  const s = String(input ?? '');
  const titleCase = t => t.toLowerCase().replace(/\b[\p{L}\p{N}]+/gu, w => w[0].toUpperCase() + w.slice(1));
  switch (String(slug || '')) {
    case 'word-counter': {
      const n = countWords(s);
      return { text: `Words: ${n}`, words: n };
    }
    case 'character-counter':
      return { text: `Characters: ${s.length}\nWithout spaces: ${s.replace(/\s/g, '').length}`, characters: s.length };
    case 'sentence-counter':
      return { text: `Sentences: ${(s.match(/[.!?]+(?=\s|$)/g) || []).length}` };
    case 'paragraph-counter':
      return { text: `Paragraphs: ${s.trim() ? s.trim().split(/\n\s*\n/).length : 0}` };
    case 'reading-time-calculator': {
      const w = countWords(s);
      return { text: `Words: ${w}\nReading time: ${Math.max(1, Math.ceil(w / 200))} min`, words: w };
    }
    case 'case-converter':
    case 'title-case':
      return { text: titleCase(s) };
    case 'uppercase-converter':
      return { text: s.toUpperCase() };
    case 'lowercase-converter':
      return { text: s.toLowerCase() };
    case 'whitespace-cleaner':
      return { text: s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim() };
    case 'trim-lines':
      return { text: s.split(/\r?\n/).map(x => x.trim()).join('\n') };
    case 'remove-duplicate-lines':
      return { text: [...new Set(s.split(/\r?\n/))].join('\n') };
    case 'sort-lines':
      return { text: s.split(/\r?\n/).sort((a, b) => a.localeCompare(b)).join('\n') };
    case 'reverse-lines':
      return { text: s.split(/\r?\n/).reverse().join('\n') };
    case 'number-lines':
      return { text: s.split(/\r?\n/).map((x, i) => `${i + 1}. ${x}`).join('\n') };
    case 'list-to-csv':
      return { text: s.split(/\r?\n/).filter(Boolean).map(x => x.split(/\s+/).join(',')).join('\n') };
    case 'slug-generator':
      return { text: s.toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') };
    case 'markdown-cleaner':
      return { text: s.replace(/[#>*_`]/g, '').replace(/\[(.*?)\]\((.*?)\)/g, '$1') };
    default:
      return null;
  }
}

function upstream(step) {
  const results = step.ctx?.results || {};
  const ids = Array.isArray(step.requires) && step.requires.length ? step.requires : Object.keys(results);
  return ids.map(id => results[id]).filter(Boolean);
}

function textOf(step) {
  return upstream(step)
    .map(r => {
      if (typeof r === 'string') return r;
      // Prefer transformed body over summary lines like "Words: 4" only when
      // the prior step exposed `text` (tool output). That is the chain payload.
      return r?.text || r?.body || '';
    })
    .filter(Boolean)
    .join('\n\n');
}

async function apiPost(path, body, { timeoutMs = 45_000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON */ }
    if (!res.ok) throw Error(json?.error || `${path} failed (HTTP ${res.status})`);
    return json ?? {};
  } finally {
    clearTimeout(timer);
  }
}

function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function isPdf(f) {
  return /\.pdf$/i.test(f?.name || '') || f?.type === 'application/pdf';
}

function rawFile(f) {
  // ctx.files may be File objects or { file, name, type, size }
  return f?.file instanceof Blob ? f.file : f;
}

/** URL from params, attached links, or the prompt itself (AI often omits params.url). */
function stepUrl(step) {
  const direct = String(step.params?.url || step.params?.link || '').trim();
  if (/^https:\/\//i.test(direct)) return direct;
  for (const link of step.ctx?.links || []) {
    const u = String(link?.url || link || '').trim();
    if (/^https:\/\//i.test(u)) return u;
  }
  const inPrompt = String(step.ctx?.prompt || '').match(/https:\/\/[^\s"'<>]+/i);
  return inPrompt ? inPrompt[0].replace(/[).,]+$/, '') : direct;
}

/** Attached file by explicit index, else first file matching the predicate. */
function pickFile(step, predicate = () => true) {
  const files = (step.ctx?.files || []).map(rawFile).filter(Boolean);
  const idx = step.params?.fileIndex;
  if (Number.isInteger(idx) && files[idx]) return files[idx];
  return files.find(predicate) || null;
}

/* ------------------------------------------------------------------ *
 * Gather
 * ------------------------------------------------------------------ */

async function runResearch(step) {
  const query = String(step.params?.query || step.params?.topic || step.params?.subject || step.params?.place || '').trim()
    || extractPromptContent(step.ctx?.prompt || '');
  if (!query) return fail('No subject was detected to research.');
  // Internet search first: /api/research (web search + encyclopedia summary).
  // A long AI-written topic ("solar energy overview technology applications…")
  // is a fine search query but never an encyclopedia article title.
  try {
    const out = await apiPost('/api/research', { query }, { timeoutMs: 40_000 });
    const results = Array.isArray(out.results) ? out.results.filter(r => r?.title || r?.url) : [];
    const text = String(out.text || '').trim();
    if (text && results.length) {
      const wiki = results.find(r => r.source === 'Wikipedia') || results[0];
      return ok(`Researched “${query.slice(0, 80)}” — ${results.length} source(s)`, {
        text,
        article: { title: wiki.title || query, text, url: wiki.url || '' },
        items: results.map(r => ({
          kind: r.source === 'Wikipedia' ? 'wiki' : 'web',
          title: r.title || r.url, url: r.url || '', source: r.source || 'Web search', snippet: r.snippet || ''
        }))
      });
    }
  } catch { /* fall through to the direct encyclopedia lookup */ }
  const lang = step.params?.language || 'en';
  try {
    // Encyclopedia titles are short: search first, then fetch the best match.
    const search = await fetch(`https://${lang}.wikipedia.org/w/api.php?action=opensearch&limit=5&namespace=0&format=json&origin=*&search=${encodeURIComponent(query)}`);
    const titles = search.ok ? ((await search.json())?.[1] || []) : [];
    const title = titles[0] || query;
    const url = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`;
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return fail(`No internet results for “${query}” (encyclopedia answered HTTP ${res.status}).`);
    const j = await res.json();
    const text = [j.title, j.description, j.extract].filter(Boolean).join('\n\n');
    if (!text.trim()) return fail(`No readable extract for “${query}”.`);
    return ok(`Fetched “${j.title}” from Wikipedia`, {
      text,
      article: { title: j.title, text, url: j.content_urls?.desktop?.page || j.content_urls?.mobile?.page || '' },
      items: [{ kind: 'wiki', title: j.title, url: j.content_urls?.desktop?.page || '', source: 'Wikipedia', snippet: j.extract }]
    });
  } catch (err) {
    return fail(`Research failed: ${err?.message || 'network error'}`);
  }
}

async function runArticle(step) {
  // params:{url} means fetch that page; params:{topic} means research it.
  if (stepUrl(step)) return runWebRead(step);
  return runResearch(step);
}

async function runWebRead(step) {
  const url = stepUrl(step);
  if (!/^https:\/\//i.test(url)) return fail('Only public https links can be read.');
  try {
    const out = await apiPost('/api/inspect', { action: 'readable', url });
    const title = out.title || url;
    const body = String(out.text || out.body || out.snippet || '').trim();
    if (body.length < 40) return fail('The page returned almost no readable text.');
    return ok(`Read ${url.slice(0, 60)} — ${body.length} characters`, {
      text: `# ${title}\n\n${truncate(body, 60_000)}`,
      items: [{ id: `web:${url}`, kind: 'web', title, url, source: 'Web page' }]
    });
  } catch (err) {
    // Fallback: try a direct fetch (often blocked by CORS — report honestly).
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok) return fail(`The page answered HTTP ${res.status}.`);
      const html = await res.text();
      const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').trim().slice(0, 160);
      const body = html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (body.length < 200) return fail('The page returned almost no readable text (likely script-rendered).');
      return ok(`Read ${url.slice(0, 60)} — ${body.length} characters`, {
        text: `# ${title || url}\n\n${truncate(body, 60_000)}`,
        items: [{ id: `web:${url}`, kind: 'web', title: title || url, url, source: 'Web page' }]
      });
    } catch (e2) {
      return fail(`The browser could not read that page (${err?.message || e2?.message || 'blocked'}).`);
    }
  }
}

async function runYoutubeTranscript(step) {
  const url = stepUrl(step);
  if (!url) return fail('No YouTube URL was supplied.');
  try {
    const out = await apiPost('/api/youtube-transcript', { url, lang: step.params?.lang || 'en', format: 'text' });
    if (!out?.text) return fail('No captions were returned for that video.');
    const id = String(out.videoId || out.id || '').trim();
    const segments = Array.isArray(out.segments) ? out.segments.length : Number(out.count) || 0;
    return ok(`Captions for ${id || 'that video'} — ${segments} segment${segments === 1 ? '' : 's'}`, {
      text: out.text,
      segments: out.segments,
      videoId: id,
      language: out.language,
      items: [{
        id: `youtube:${id || url}`,
        kind: 'video',
        title: out.video?.title || out.title || `YouTube ${id}`.trim(),
        url: id ? `https://www.youtube.com/watch?v=${id}` : url,
        source: 'YouTube captions'
      }]
    });
  } catch (err) {
    return fail(`Captions failed: ${err?.message || 'unavailable'}`);
  }
}

async function runYoutubePlaylist(step) {
  const url = stepUrl(step);
  if (!url) return fail('No YouTube playlist URL was supplied.');
  try {
    const out = await apiPost('/api/youtube-playlist', { url });
    const videos = (out.videos || out.items || []).filter(v => v && (v.videoId || v.id || v.title));
    if (!videos.length) return fail('That playlist returned no public videos.');
    return ok(`${videos.length} video(s) in the playlist`, {
      videos,
      text: videos.map((v, i) => `${i + 1}. ${v.title || v.videoId || v.id}`).join('\n'),
      items: videos.map(v => ({
        id: `youtube:${v.videoId || v.id || v.title}`,
        kind: 'video',
        title: v.title || String(v.videoId || v.id),
        url: (v.videoId || v.id) ? `https://www.youtube.com/watch?v=${v.videoId || v.id}` : '',
        source: 'YouTube playlist'
      }))
    });
  } catch (err) {
    return fail(`Playlist failed: ${err?.message || 'unavailable'}`);
  }
}

async function runFileRead(step) {
  const file = pickFile(step, f => isTextualFile(f)) || pickFile(step);
  if (!file) return fail('No file is attached to read.');
  if (file.size > 12 * 1024 * 1024) return fail(`${file.name || 'File'} is larger than 12 MB.`);
  try {
    const text = await readFileText(file);
    if (!String(text).trim()) return fail(`${file.name || 'File'} has no readable text.`);
    const words = countWords(text);
    return ok(`Read ${file.name || 'file'} — ${text.length} characters, ${words} words`, { text, words });
  } catch (err) {
    return fail(`Could not read ${file?.name || 'file'}: ${err?.message || 'unsupported'}`);
  }
}

async function extractPdfText(file, { maxPages = 80 } = {}) {
  const pdfjs = await loadPdfJs();
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data }).promise;
  const pages = Math.min(doc.numPages, maxPages);
  const parts = [];
  for (let i = 1; i <= pages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    const line = content.items.map(it => it.str).join(' ').replace(/\s+/g, ' ').trim();
    if (line) parts.push(`--- page ${i} ---\n${line}`);
  }
  return { text: parts.join('\n\n'), pages: doc.numPages, readPages: pages };
}

async function runPdfRead(step) {
  const file = pickFile(step, f => isPdf(f));
  if (!file) return fail('No PDF is attached to read.');
  try {
    const { text, pages, readPages } = await extractPdfText(file);
    if (!text.trim()) {
      return fail(`${file.name} has no text layer. Open OCR PDF for scans, or attach a text PDF.`, { needsOcr: true });
    }
    return ok(`Read ${file.name} — ${pages} page(s), ${text.length} characters (first ${readPages} scanned for text)`, { text, pages });
  } catch (err) {
    return fail(`The PDF could not be read: ${err?.message || 'unreadable file'}`);
  }
}

async function runImageOcr(step) {
  const indexes = Array.isArray(step.params?.fileIndexes) ? step.params.fileIndexes : [step.params?.fileIndex].filter(n => n != null);
  const files = indexes.map(i => rawFile(step.ctx?.files?.[i])).filter(Boolean);
  if (!files.length) {
    const all = (step.ctx?.files || []).map(rawFile).filter(f => f && (/^image\//.test(f.type || '') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name || '')));
    files.push(...all.slice(0, 3));
  }
  if (!files.length) return fail('No image was attached to read.');
  try {
    const Tesseract = (await import('https://cdn.jsdelivr.net/npm/tesseract.js@5/+esm')).default;
    const parts = [];
    for (const f of files) {
      step.onStatus?.(`Reading ${f.name || 'image'}…`);
      const { data } = await Tesseract.recognize(f, 'eng');
      if (data?.text?.trim()) parts.push(data.text.trim());
    }
    if (!parts.length) return fail('No text was recognised in the image(s).');
    const text = parts.join('\n\n');
    return ok(`OCR read ${files.length} image(s) — ${text.length} characters`, { text });
  } catch (err) {
    return fail(`OCR failed: ${err?.message || 'recogniser unavailable'}`);
  }
}

async function geocode(query) {
  const q = String(query || '').trim();
  if (!q) return null;
  // Own API first: it sends a proper User-Agent (direct browser/Node calls
  // to the geocoder are rate-limited or refused without one).
  try {
    const out = await apiPost('/api/maps', { action: 'geocode', q }, { timeoutMs: 20_000 });
    const hit = (out.results || [])[0];
    if (hit) return { name: hit.display_name || hit.name || q, lat: Number(hit.lat), lon: Number(hit.lon) };
  } catch { /* direct fallback below */ }
  const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=en&q=${encodeURIComponent(q)}`, {
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) return null;
  const hit = (await res.json())[0];
  return hit ? { name: hit.display_name, lat: Number(hit.lat), lon: Number(hit.lon) } : null;
}

function placeParam(step) {
  return String(step.params?.place || step.params?.query || step.params?.topic || step.params?.subject || step.params?.location || '').trim();
}

async function runMapPlace(step) {
  const query = placeParam(step);
  if (!query) return fail('No place name was detected.');
  try {
    const place = await geocode(query);
    if (!place) return fail(`“${query}” was not found by OpenStreetMap geocoding.`);
    return ok(`Located ${place.name.slice(0, 90)}`, { place, text: `${place.name} (${place.lat}, ${place.lon})` });
  } catch (err) {
    return fail(`Geocoding failed: ${err?.message || 'network error'}`);
  }
}

async function runMapNearby(step) {
  const results = step.ctx?.results || {};
  let origin = step.params?.origin ? results[step.params.origin]?.place : null;
  if (!origin) {
    // Latest located place from a prior step, else geocode params.place.
    origin = Object.values(results).map(r => r?.place).filter(Boolean).pop() || null;
  }
  const placeName = placeParam(step);
  if (!origin && placeName) {
    try { origin = await geocode(placeName); } catch { /* handled below */ }
  }
  if (!origin) return fail('The place to search around could not be located.');
  const poiRaw = String(step.params?.poi || step.params?.type || step.params?.query || step.params?.nearby || 'cafe')
    .toLowerCase().trim();
  const POI_WORDS = {
    cafe: 'cafe', coffee: 'cafe', restaurant: 'restaurant', food: 'restaurant', hospital: 'hospital',
    pharmacy: 'pharmacy', chemist: 'pharmacy', atm: 'atm', bank: 'bank', hotel: 'hotel',
    school: 'school', college: 'college', university: 'university', parking: 'parking',
    fuel: 'fuel', petrol: 'fuel', police: 'police', library: 'library', cinema: 'cinema',
    supermarket: 'supermarket', market: 'marketplace', bakery: 'bakery', bar: 'bar', pub: 'pub'
  };
  const poiWord = poiRaw.split(/[^a-z]+/).map(w => w.replace(/s$/, '')).find(w => POI_WORDS[w]);
  const poi = poiWord ? POI_WORDS[poiWord]
    : (/^[a-z_]+$/.test(poiRaw.replace(/\s+/g, '_')) ? poiRaw.replace(/\s+/g, '_').replace(/s$/, '') : 'cafe');
  const radius = Math.max(200, Math.min(20_000, Number(step.params?.radius) || 2000));
  // Own API first, then direct Overpass. Overpass needs POST — GET answers 406.
  let elements = null;
  try {
    const out = await apiPost('/api/maps', { action: 'nearby', lat: origin.lat, lng: origin.lon, type: poi, radius }, { timeoutMs: 30_000 });
    if (Array.isArray(out.elements) && out.elements.length) elements = out.elements;
  } catch { /* direct fallback below */ }
  if (!elements) {
    const query =
      `[out:json][timeout:20];(node["amenity"="${poi}"](around:${radius},${origin.lat},${origin.lon});` +
      `way["amenity"="${poi}"](around:${radius},${origin.lat},${origin.lon});` +
      `node["shop"="${poi}"](around:${radius},${origin.lat},${origin.lon}););out center 20;`;
    for (const mirror of ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter']) {
      try {
        const res = await fetch(mirror, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ data: query })
        });
        if (!res.ok) continue;
        const json = await res.json();
        if (Array.isArray(json.elements) && json.elements.length) { elements = json.elements; break; }
      } catch { /* next mirror */ }
    }
  }
  if (!elements) return fail(`No ${poi.replace(/_/g, ' ')} found near ${origin.name?.slice(0, 60) || 'that place'} — the open map service may be rate-limiting.`);
  const places = elements.slice(0, 20).map(el => ({
    name: el.tags?.name || '(unnamed)',
    kind: el.tags?.amenity || el.tags?.shop || poi,
    lat: el.lat ?? el.center?.lat,
    lon: el.lon ?? el.center?.lon
  }));
  return ok(`${places.length} ${poi.replace(/_/g, ' ')} within ${Math.round(radius / 1000)} km of ${origin.name?.slice(0, 60) || 'the place'}`, {
    places,
    place: origin,
    text: places.map((p, i) => `${i + 1}. ${p.name} — ${p.kind}`).join('\n')
  });
}

async function runMapRoute(step) {
  const from = String(step.params?.from || step.params?.origin || step.params?.start || '').trim();
  const to = String(step.params?.to || step.params?.destination || step.params?.end || '').trim();
  if (!from || !to) return fail('A route needs both a start and a destination (from X to Y).');
  try {
    try {
      const out = await apiPost('/api/maps', { action: 'route', from, to }, { timeoutMs: 30_000 });
      const route = out.route;
      if (route?.distance) {
        return ok(`Route: ${(route.distance / 1000).toFixed(1)} km · about ${Math.round(route.duration / 60)} min by car`, {
          route,
          text: `From ${from}\nTo ${to}\n${(route.distance / 1000).toFixed(1)} km, ~${Math.round(route.duration / 60)} minutes by car (OSRM).`
        });
      }
    } catch { /* direct fallback below */ }
    const a = await geocode(from);
    const b = await geocode(to);
    if (!a || !b) return fail('Could not locate both ends of the route.');
    const res = await fetch(`https://router.project-osrm.org/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=false&steps=false`);
    if (!res.ok) return fail('The routing service did not answer.');
    const json = await res.json();
    const route = json.routes?.[0];
    if (!route) return fail('No driving route was found between those points.');
    return ok(`Route: ${(route.distance / 1000).toFixed(1)} km · about ${Math.round(route.duration / 60)} min by car`, {
      route,
      text: `From ${a.name}\nTo ${b.name}\n${(route.distance / 1000).toFixed(1)} km, ~${Math.round(route.duration / 60)} minutes by car (OSRM).`
    });
  } catch (err) {
    return fail(`Routing failed: ${err?.message || 'network error'}`);
  }
}

async function runMapWeather(step) {
  const results = step.ctx?.results || {};
  let place = step.params?.origin ? results[step.params.origin]?.place : null;
  if (!place) place = Object.values(results).map(r => r?.place).filter(Boolean).pop() || null;
  const placeName = placeParam(step);
  if (placeName && (!place || !place.name?.toLowerCase().includes(placeName.toLowerCase().split(',')[0]))) {
    try { place = (await geocode(placeName)) || place; } catch { /* keep prior place */ }
  }
  if (!place) return fail('The place was not found, so the weather could not be read.');
  try {
    const res = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${place.lat}&longitude=${place.lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min&forecast_days=3&timezone=auto`
    );
    if (!res.ok) return fail('The weather service did not answer.');
    const data = await res.json();
    const c = data.current || {};
    return ok(`${c.temperature_2m ?? '—'}°C now at ${place.name?.slice(0, 60) || placeName}`, {
      weather: data,
      place,
      text: `Now ${c.temperature_2m ?? '—'}°C (feels ${c.apparent_temperature ?? '—'}°C), humidity ${c.relative_humidity_2m ?? '—'}%, wind ${c.wind_speed_10m ?? '—'} km/h. (Open-Meteo)`
    });
  } catch (err) {
    return fail(`Weather failed: ${err?.message || 'network error'}`);
  }
}


/* ------------------------------------------------------------------ *
 * Transform / output
 * ------------------------------------------------------------------ */

function sentences(text, max = 12) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(s => s.length > 28)
    .slice(0, max);
}

function runOutline(step) {
  const text = textOf(step) || extractPromptContent(step.ctx?.prompt || '') || String(step.params?.content || '');
  if (!text.trim()) return fail('There is no gathered text to structure yet.');
  const style = step.params?.style || 'notes';
  const lines = sentences(text, style === 'summary' ? 8 : 16);
  const body = [
    `# ${style === 'summary' ? 'Summary' : 'Notes'}`,
    '',
    ...lines.map((s, i) => `${i + 1}. ${s}`),
    '',
    `_(${text.length} characters from your sources)_`
  ].join('\n');
  return ok(`Structured ${style} from ${text.length} characters`, { text: body });
}

function runCombine(step) {
  const text = textOf(step);
  if (!text.trim()) return fail('Nothing to combine.');
  return ok('Merged gathered sources into one body', { text });
}

function runPrompts(step) {
  const text = textOf(step);
  const target = step.params?.target || 'long-context';
  const request = step.ctx?.plan?.request?.prompt || step.ctx?.prompt || '';
  const pack = {
    'long-context': [
      'You are given source material and must answer only from it.',
      `Task: ${request || 'Summarise the source material.'}`,
      'Cite the section for every claim. If the source does not contain the answer, say so.',
      '',
      text || '(attach the source material below)'
    ].join('\n'),
    notebook: [
      'Answer using only the uploaded sources.',
      request ? `Topic: ${request}` : '',
      '',
      text || '(upload the textbook / notes as sources)'
    ].filter(Boolean).join('\n'),
    assistant: [
      `Rewrite the following clearly. Keep every fact; do not invent.`,
      '',
      text || request
    ].join('\n')
  };
  const key = ['notebook', 'assistant', 'long-context'].includes(target) ? target : 'long-context';
  return ok('Prompt pack ready to copy', { text: pack[key], prompts: pack });
}

const ASSISTANT_TASKS = {
  summary: 'summarize', summarise: 'summarize', summarization: 'summarize',
  rewrite: 'rewrite', paraphrase: 'paraphrase', grammar: 'grammar', notes: 'notes',
  flashcards: 'flashcards', quiz: 'quiz', translate: 'translate', explain: 'explain',
  email: 'email', study: 'study', lecture: 'lecture', meeting: 'meeting', custom: 'custom'
};

async function runAssistant(step) {
  let text = textOf(step);
  if (!text.trim()) text = (await resolveToolContent(step, step.ctx || {})).text;
  if (!text.trim()) return fail('There is no material for the writing pass.');
  const taskRaw = String(step.params?.task || step.params?.mode || 'notes').toLowerCase().trim();
  try {
    const out = await apiPost('/api/ai', {
      task: ASSISTANT_TASKS[taskRaw] || 'custom',
      text: truncate(text, 48_000),
      extra: step.ctx?.prompt || ''
    }, { timeoutMs: 90_000 });
    const result = out.text || out.result || '';
    if (!result) return fail('Writing assistant returned an empty response.');
    return ok('Writing-assistant pass complete.', { text: result, via: 'assistant' });
  } catch (err) {
    return fail(`Writing assistant unavailable (${err?.message || 'error'}).`, { optional: true, skipped: true });
  }
}

async function runPresentation(step) {
  const topic = String(step.params?.topic || step.ctx?.plan?.request?.topic || step.ctx?.prompt || 'Presentation')
    .replace(/^\s*(?:please\s+)?(?:make|create|generate|build|prepare)\s+(?:a\s+|an\s+)?(?:pptx?|presentation|slides?|slide deck)\s+(?:on|about|for)\s+/i, '')
    .slice(0, 150);
  const notes = textOf(step).slice(0, 4000);
  const slideCount = Math.max(3, Math.min(8, Number(step.params?.slideCount || step.params?.slides) || 5));
  try {
    const result = await createPresentation(topic, notes, slideCount);
    return ok(`Built ${result.name} (${Math.round(result.bytes / 1024)} KB)`, {
      artifact: { name: result.name, size: result.bytes, kind: 'pptx' }
    });
  } catch (err) {
    return fail(`Presentation not created: ${err?.message || 'unavailable'}`);
  }
}

async function runArticlePdf(step) {
  let text = textOf(step);
  if (!text.trim()) text = (await resolveToolContent(step, step.ctx || {})).text;
  const title = String(step.params?.title || step.ctx?.plan?.request?.topic || 'MegaPLAN document').slice(0, 160);
  if (!text.trim()) return fail('There is nothing to put in the PDF yet.');
  try {
    const { PDFDocument, StandardFonts, rgb } = await loadPdfLib();
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    doc.setTitle(title);
    const pageW = 595.28, pageH = 841.89, margin = 42, size = 11;
    let page = doc.addPage([pageW, pageH]);
    let y = pageH - margin;
    const draw = (line, f = font, sz = size) => {
      if (y < margin + sz) { page = doc.addPage([pageW, pageH]); y = pageH - margin; }
      page.drawText(line.slice(0, 110), { x: margin, y, size: sz, font: f, color: rgb(0, 0, 0) });
      y -= sz + 4;
    };
    draw(title, bold, 16);
    y -= 8;
    for (const raw of text.replace(/\r/g, '').split('\n')) {
      const words = (raw || ' ').split(/\s+/);
      let cur = '';
      for (const w of words) {
        const cand = cur ? `${cur} ${w}` : w;
        if (font.widthOfTextAtSize(cand, size) > pageW - margin * 2) {
          draw(cur || w);
          cur = cur ? w : '';
        } else cur = cand;
      }
      if (cur) draw(cur);
      y -= 2;
    }
    const bytes = await doc.save();
    const name = `megaplan-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48) || 'document'}.pdf`;
    triggerDownload(new Blob([bytes], { type: 'application/pdf' }), name);
    return ok(`Wrote ${name} (${Math.round(bytes.length / 1024)} KB)`, {
      artifact: { name, size: bytes.length, kind: 'pdf' },
      bytes
    });
  } catch (err) {
    return fail(`PDF could not be written: ${err?.message || 'error'}`);
  }
}

/* ------------------------------------------------------------------ *
 * PDF operations (merge and friends) — browser pdf-lib, no studio click
 * ------------------------------------------------------------------ */

export async function mergePdfFiles(files) {
  const list = (files || []).map(rawFile).filter(isPdf);
  if (list.length < 2) throw Error('Merge needs at least two PDF files.');
  const { PDFDocument } = await loadPdfLib();
  const out = await PDFDocument.create();
  let pages = 0;
  for (const f of list) {
    const src = await PDFDocument.load(await f.arrayBuffer(), { ignoreEncryption: true });
    const copied = await out.copyPages(src, src.getPageIndices());
    copied.forEach(p => out.addPage(p));
    pages += copied.length;
  }
  const bytes = await out.save();
  return { bytes, pages, count: list.length, name: `megaplan-merged-${stamp()}.pdf` };
}

export async function runPdfOpLocal({ op, files, params = {} }) {
  const pdfs = (files || []).map(rawFile).filter(isPdf);
  if (op === 'merge') {
    const merged = await mergePdfFiles(pdfs);
    return {
      files: [{ name: merged.name, bytes: merged.bytes }],
      text: `Merged ${merged.count} file(s) into ${merged.pages} page(s).`,
      detail: `merged ${merged.count} PDFs → ${merged.pages} pages`
    };
  }
  if (op === 'count') {
    if (!pdfs[0]) throw Error('Attach a PDF to count pages.');
    const { PDFDocument } = await loadPdfLib();
    const doc = await PDFDocument.load(await pdfs[0].arrayBuffer(), { ignoreEncryption: true });
    const n = doc.getPageCount();
    return { files: [], text: `${pdfs[0].name}: ${n} page(s).`, detail: `${n} pages` };
  }
  if (op === 'text') {
    if (!pdfs[0]) throw Error('Attach a PDF to read.');
    const { text, pages } = await extractPdfText(pdfs[0]);
    if (!text.trim()) throw Error('This PDF has no text layer.');
    return { files: [], text, detail: `${pages} pages, ${text.length} characters` };
  }
  if (op === 'split') {
    if (!pdfs[0]) throw Error('Attach a PDF to split.');
    const { PDFDocument } = await loadPdfLib();
    const src = await PDFDocument.load(await pdfs[0].arrayBuffer(), { ignoreEncryption: true });
    const outFiles = [];
    for (let i = 0; i < src.getPageCount(); i++) {
      const doc = await PDFDocument.create();
      const [page] = await doc.copyPages(src, [i]);
      doc.addPage(page);
      outFiles.push({ name: `megaplan-page-${i + 1}-${stamp()}.pdf`, bytes: await doc.save() });
    }
    return { files: outFiles, text: `Split into ${outFiles.length} single-page PDF(s).`, detail: `${outFiles.length} files` };
  }
  if (op === 'rotate') {
    if (!pdfs[0]) throw Error('Attach a PDF to rotate.');
    const { PDFDocument, degrees } = await loadPdfLib();
    const doc = await PDFDocument.load(await pdfs[0].arrayBuffer(), { ignoreEncryption: true });
    const angle = Number(params.angle) || 90;
    doc.getPages().forEach(p => p.setRotation(degrees((p.getRotation().angle + angle) % 360)));
    const bytes = await doc.save();
    return {
      files: [{ name: `megaplan-rotated-${stamp()}.pdf`, bytes }],
      text: `Rotated all pages by ${angle}°.`,
      detail: `rotated ${doc.getPageCount()} pages`
    };
  }
  // Remaining advertised ops, all real pdf-lib work on the attached file(s).
  const loadFirst = async () => {
    if (!pdfs[0]) throw Error('Attach a PDF for this operation.');
    const lib = await loadPdfLib();
    const doc = await lib.PDFDocument.load(await pdfs[0].arrayBuffer(), { ignoreEncryption: true });
    return { lib, doc };
  };
  const pageList = (count) => {
    const raw = params.pages ?? params.page ?? params.range;
    if (Array.isArray(raw)) return raw.map(n => Number(n) - 1).filter(i => i >= 0 && i < count);
    if (typeof raw === 'number') return raw >= 1 && raw <= count ? [raw - 1] : [];
    const out = [];
    for (const part of String(raw || '').split(',')) {
      const m = part.trim().match(/^(\d+)\s*-\s*(\d+)$/);
      if (m) { for (let i = Number(m[1]); i <= Number(m[2]); i++) if (i >= 1 && i <= count) out.push(i - 1); }
      else if (/^\d+$/.test(part.trim())) { const i = Number(part.trim()) - 1; if (i >= 0 && i < count) out.push(i); }
    }
    return [...new Set(out)];
  };
  const oneFile = (bytes, label, detail) => ({
    files: [{ name: `megaplan-${label}-${stamp()}.pdf`, bytes }],
    text: detail, detail
  });

  if (op === 'compress') {
    const { doc } = await loadFirst();
    const before = pdfs[0].size || 0;
    const bytes = await doc.save({ useObjectStreams: true });
    const detail = `compressed ${Math.round(before / 1024)} KB → ${Math.round(bytes.length / 1024)} KB (structure only; images unchanged)`;
    return oneFile(bytes, 'compressed', detail);
  }
  if (op === 'extract' || op === 'delete' || op === 'reorder') {
    const { lib, doc } = await loadFirst();
    const count = doc.getPageCount();
    let indices = pageList(count);
    if (op === 'delete') {
      if (!indices.length) throw Error('Name the pages to delete, e.g. pages "2,4".');
      indices = doc.getPageIndices().filter(i => !indices.includes(i));
      if (!indices.length) throw Error('That would delete every page.');
    } else if (!indices.length) {
      throw Error(`Name the pages, e.g. pages "1-3,5" (this PDF has ${count}).`);
    }
    const out = await lib.PDFDocument.create();
    const copied = await out.copyPages(doc, indices);
    copied.forEach(pg => out.addPage(pg));
    const detail = `${op === 'delete' ? 'deleted pages, kept' : op === 'reorder' ? 'reordered to' : 'extracted'} ${indices.length} page(s)`;
    return oneFile(await out.save(), op, detail);
  }
  if (op === 'numbers' || op === 'watermark') {
    const { lib, doc } = await loadFirst();
    const font = await doc.embedFont(lib.StandardFonts.Helvetica);
    const pages = doc.getPages();
    pages.forEach((pg, i) => {
      const { width, height } = pg.getSize();
      if (op === 'numbers') {
        const label = `${i + 1} / ${pages.length}`;
        pg.drawText(label, { x: width / 2 - font.widthOfTextAtSize(label, 10) / 2, y: 24, size: 10, font, color: lib.rgb(0.3, 0.3, 0.3) });
      } else {
        const label = String(params.text || params.watermark || 'DRAFT').slice(0, 40);
        pg.drawText(label, {
          x: width / 2 - font.widthOfTextAtSize(label, 42) / 2, y: height / 2, size: 42, font,
          color: lib.rgb(0.6, 0.6, 0.6), opacity: 0.25, rotate: lib.degrees(30)
        });
      }
    });
    return oneFile(await doc.save(), op, `${op === 'numbers' ? 'numbered' : 'watermarked'} ${pages.length} page(s)`);
  }
  if (op === 'metadata') {
    const { doc } = await loadFirst();
    const before = {
      title: doc.getTitle() || '', author: doc.getAuthor() || '',
      subject: doc.getSubject() || '', creator: doc.getCreator() || '', producer: doc.getProducer() || ''
    };
    if (params.strip === false) {
      const text = Object.entries(before).map(([k, v]) => `${k}: ${v || '(empty)'}`).join('\n');
      return { files: [], text, detail: 'metadata read' };
    }
    doc.setTitle(''); doc.setAuthor(''); doc.setSubject(''); doc.setKeywords([]);
    doc.setCreator('MegaPLAN'); doc.setProducer('MegaPLAN');
    return oneFile(await doc.save(), 'metadata-clean', 'removed title/author/subject/keywords metadata');
  }
  if (op === 'crop') {
    const { doc } = await loadFirst();
    const margin = Math.max(0, Math.min(200, Number(params.margin) || 36));
    doc.getPages().forEach(pg => {
      const { width, height } = pg.getSize();
      pg.setCropBox(margin, margin, Math.max(50, width - margin * 2), Math.max(50, height - margin * 2));
    });
    return oneFile(await doc.save(), 'cropped', `cropped ${margin}pt from every edge`);
  }
  if (op === 'nup' || op === 'nup2') {
    const { lib, doc } = await loadFirst();
    const per = op === 'nup2' ? 2 : 4;
    const cols = per === 2 ? 1 : 2;
    const rows = per / cols;
    const out = await lib.PDFDocument.create();
    const embedded = await out.embedPdf(doc, doc.getPageIndices());
    for (let i = 0; i < embedded.length; i += per) {
      const sheet = out.addPage([595.28, 841.89]);
      const cellW = 595.28 / cols, cellH = 841.89 / rows;
      embedded.slice(i, i + per).forEach((ep, j) => {
        const scale = Math.min(cellW / ep.width, cellH / ep.height) * 0.96;
        sheet.drawPage(ep, {
          x: (j % cols) * cellW + (cellW - ep.width * scale) / 2,
          y: 841.89 - (Math.floor(j / cols) + 1) * cellH + (cellH - ep.height * scale) / 2,
          width: ep.width * scale, height: ep.height * scale
        });
      });
    }
    return oneFile(await out.save(), op, `${per}-up: ${embedded.length} page(s) on ${out.getPageCount()} sheet(s)`);
  }
  if (op === 'overlay') {
    if (pdfs.length < 2) throw Error('Overlay needs two PDFs: base first, overlay second.');
    const lib = await loadPdfLib();
    const base = await lib.PDFDocument.load(await pdfs[0].arrayBuffer(), { ignoreEncryption: true });
    const over = await lib.PDFDocument.load(await pdfs[1].arrayBuffer(), { ignoreEncryption: true });
    const embedded = await base.embedPdf(over, over.getPageIndices());
    base.getPages().forEach((pg, i) => {
      const ep = embedded[Math.min(i, embedded.length - 1)];
      const { width, height } = pg.getSize();
      pg.drawPage(ep, { x: 0, y: 0, width, height });
    });
    return oneFile(await base.save(), 'overlay', `overlaid ${pdfs[1].name} on ${base.getPageCount()} page(s)`);
  }
  if (op === 'compare') {
    if (pdfs.length < 2) throw Error('Compare needs two PDFs attached.');
    const lib = await loadPdfLib();
    const info = [];
    for (const f of pdfs.slice(0, 2)) {
      const doc = await lib.PDFDocument.load(await f.arrayBuffer(), { ignoreEncryption: true });
      info.push({ name: f.name, pages: doc.getPageCount(), size: f.size || 0, title: doc.getTitle() || '' });
    }
    const text = info.map(x => `${x.name}: ${x.pages} page(s), ${Math.round(x.size / 1024)} KB${x.title ? `, title “${x.title}”` : ''}`).join('\n')
      + `\nPage difference: ${Math.abs(info[0].pages - info[1].pages)}; size difference: ${Math.abs(Math.round((info[0].size - info[1].size) / 1024))} KB.`;
    return { files: [], text, detail: 'compared 2 PDFs' };
  }
  if (op === 'images') {
    const images = (files || []).map(rawFile).filter(f => f && (/^image\/(png|jpe?g)$/.test(f.type || '') || /\.(png|jpe?g)$/i.test(f.name || '')));
    if (!images.length) throw Error('Attach PNG or JPG images to build a PDF (other formats need the image studio).');
    const lib = await loadPdfLib();
    const doc = await lib.PDFDocument.create();
    for (const img of images) {
      const bytes = new Uint8Array(await img.arrayBuffer());
      const embedded = /\.png$/i.test(img.name || '') || img.type === 'image/png'
        ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      const page = doc.addPage([595.28, 841.89]);
      const scale = Math.min(595.28 / embedded.width, 841.89 / embedded.height) * 0.95;
      page.drawImage(embedded, {
        x: (595.28 - embedded.width * scale) / 2, y: (841.89 - embedded.height * scale) / 2,
        width: embedded.width * scale, height: embedded.height * scale
      });
    }
    return oneFile(await doc.save(), 'images', `built PDF from ${images.length} image(s)`);
  }
  throw Error(`PDF operation “${op}” is not runnable unattended — open the PDF studio instead.`);
}

async function runPdfOps(step) {
  const ctx = step.ctx || {};
  const rawOp = String(step.params?.op || step.params?.operation || '').toLowerCase().trim();
  const op = PDF_RUNNABLE_OPS[rawOp] || rawOp || (PDF_RUNNABLE_OPS[step.tool] || pdfOpFor({ slug: step.tool }));
  if (!op) return fail('That PDF job needs the PDF studio.');
  const files = Array.isArray(step.params?.fileIndexes)
    ? step.params.fileIndexes.map(i => ctx.files?.[i]).filter(Boolean)
    : (ctx.files || []);
  try {
    const res = await runPdfOpLocal({ op, files, params: step.params || {} });
    const artifacts = [];
    for (const f of res.files || []) {
      triggerDownload(new Blob([f.bytes], { type: 'application/pdf' }), f.name);
      artifacts.push({ name: f.name, size: f.bytes.byteLength || f.bytes.length, kind: 'pdf', bytes: f.bytes });
    }
    const summary = artifacts.length
      ? `${res.detail}. Saved ${artifacts.length} file(s).`
      : res.detail;
    return ok(summary, { text: res.text || '', artifact: artifacts[0] || null, artifacts, pdfOp: op });
  } catch (err) {
    return fail(err?.message || 'The PDF operation could not be completed.', { op });
  }
}

function needsTextContent(tool) {
  const cat = String(tool?.category || '');
  const slug = String(tool?.slug || '');
  if (/^(Text|Developer|OCR & AI|Education)$/i.test(cat)) return true;
  if (/counter|converter|cleaner|trim|sort|reverse|slug|markdown|uppercase|lowercase|case|lines|csv|json|yaml|base64|hash|encode|decode|formatter|beautif|minif|diff|replace|anonymi|mask|word|character|sentence|paragraph|reading-time/i.test(slug)) return true;
  return false;
}

function extractCalcNumbers(prompt) {
  const nums = String(prompt || '').match(/-?\d+(?:\.\d+)?/g);
  return nums ? nums.map(Number).filter(n => Number.isFinite(n)).slice(0, 8) : [];
}

async function runToolbus(step) {
  const ctx = step.ctx || {};
  const slug = String(step.tool || step.params?.slug || step.params?.tool || '').trim();
  const tool = (ctx.tools || []).find(t => t.slug === slug);
  if (!tool) return fail(`Tool “${slug || '(none named)'}” is not in the library index.`);
  if (tool.status === 'catalogued') {
    return fail(`${tool.title} has no runner yet.`, { refused: true });
  }

  // Prefer real Image OCR over the paste-only OCR Image to Text alias.
  let driveTool = tool;
  if (tool.slug === 'ocr-image-to-text') {
    const real = (ctx.tools || []).find(t => t.slug === 'image-ocr');
    if (real) driveTool = real;
    else return runImageOcr(step);
  }

  const fileIndexes = step.params?.fileIndexes;
  const files = Array.isArray(fileIndexes)
    ? fileIndexes.map(i => rawFile(ctx.files?.[i])).filter(Boolean)
    : (driveTool.category === 'PDF' ? [] : (ctx.files || []).map(rawFile).filter(Boolean).slice(0, 3));

  let content = '';
  let contentSource = null;
  if (needsTextContent(driveTool) || driveTool.category === 'Text') {
    const resolved = await resolveToolContent(step, ctx);
    content = resolved.text;
    contentSource = resolved.source;
    if (!content.trim()) {
      // Image OCR can use image files instead of text content.
      if (/ocr|image-ocr/i.test(driveTool.slug) && files.some(f => /^image\//.test(f.type || '') || /\.(png|jpe?g|webp|gif)$/i.test(f.name || ''))) {
        return runImageOcr({ ...step, ctx: { ...ctx, files } });
      }
      return fail(ASK_FOR_CONTENT, { needsContent: true });
    }
  } else {
    // Still prefer chained prior output when present.
    content = textOf(step) || extractPromptContent(ctx.prompt || '') || '';
  }

  // Local runners: reliable chaining + Node tests, no DOM mount required.
  const local = runLocalTextTool(driveTool.slug, content);
  if (local) {
    const summary = driveTool.slug === 'word-counter'
      ? `Word count: ${local.words}`
      : `Ran ${driveTool.title}`;
    return ok(summary, { ...local, contentSource, tool: driveTool.slug, title: driveTool.title });
  }

  if (/ocr|image-ocr/i.test(driveTool.slug) && files.length) {
    return runImageOcr({ ...step, ctx: { ...ctx, files } });
  }

  if (typeof document === 'undefined') {
    return fail(`${driveTool.title} needs a browser page to run.`);
  }

  const numbers = Array.isArray(step.params?.numbers) && step.params.numbers.length
    ? step.params.numbers
    : (driveTool.category === 'Calculators' ? extractCalcNumbers(ctx.prompt) : undefined);

  const r = await runTool({
    tool: driveTool,
    text: content,
    files: needsTextContent(driveTool) && !files.some(f => /^image\//.test(f.type || '')) ? [] : files,
    numbers,
    extra: step.params?.extra,
    timeoutMs: step.params?.timeoutMs || 20_000
  });
  if (r.ok) {
    return ok(`Ran ${r.title} (${r.ms} ms)${r.artifacts?.length ? ` · ${r.artifacts.length} file(s)` : ''}`, {
      text: r.text, artifacts: r.artifacts, toolResult: r, contentSource
    });
  }
  if (r.skipped) {
    if (/ocr|image/i.test(driveTool.slug) && files.length) return runImageOcr({ ...step, ctx: { ...ctx, files } });
    return fail(`${driveTool.title} cannot run automatically (${r.reason}). Open the tool.`, { toolResult: r });
  }
  return fail(`${driveTool.title} failed: ${r.error || 'no output produced'}`, { toolResult: r });
}

async function runNewTool(step) {
  const ctx = step.ctx || {};
  const params = step.params || {};
  // Use the AI-supplied tool design when present. Previously params were
  // dropped and a deterministic local template was silently substituted,
  // then reported as the AI's private-tool draft.
  const aiSpec = params.spec && typeof params.spec === 'object' ? params.spec
    : (params.name || params.title || params.description || params.input_schema || params.inputs)
      ? {
          slug: String(params.slug || params.name || params.title || 'private-tool')
            .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'private-tool',
          title: String(params.title || params.name || 'Private tool').slice(0, 80),
          summary: String(params.description || params.summary || '').slice(0, 400),
          inputs: params.inputs || params.input_schema || [],
          outputs: params.outputs || params.output_schema || [],
          ...(params.expression ? { expression: String(params.expression).slice(0, 256) } : {}),
          ...(Array.isArray(params.steps) ? { steps: params.steps.slice(0, 12).map(x => String(x).slice(0, 200)) } : {}),
          basedOn: String(ctx.prompt || '').slice(0, 300),
          source: 'ai'
        }
      : null;
  const spec = aiSpec || {
    ...draftToolSpec(normalizeRequest({
      prompt: ctx.prompt || '',
      files: (ctx.files || []).map(f => ({ name: f.name, size: f.size, type: f.type })),
      links: (ctx.plan?.request?.links || []).map(l => l.url),
      tools: ctx.tools || []
    })),
    source: 'local-draft'
  };
  const label = spec.source === 'ai' ? 'Private tool draft' : 'Local tool draft (template, not AI-written)';
  // text carries the spec into output + AI history, so the next decision
  // sees the draft exists instead of re-running new-tool.
  return ok(`${label}: ${spec.title}`, { spec, private: true, text: JSON.stringify(spec, null, 2) });
}

/* ------------------------------------------------------------------ *
 * Skills — real file/text outputs for AI Mode skill packs
 * ------------------------------------------------------------------ */

function bodyFromPrompt(prompt) {
  const raw = String(prompt || '').replace(/\r\n/g, '\n');
  const parts = raw.split(/\n\s*\n/);
  if (parts.length >= 2) return parts.slice(1).join('\n\n').trim();
  const dash = raw.match(/(?:^|\n)---+\s*\n([\s\S]+)$/);
  if (dash?.[1]?.trim()) return dash[1].trim();
  return extractPromptContent(raw);
}

async function runStudyNotes(step) {
  const prior = textOf(step);
  const fromPrompt = bodyFromPrompt(step.ctx?.prompt || '');
  let text = (prior || fromPrompt || '').trim();
  if (!text) text = (await resolveToolContent(step, step.ctx || {})).text.trim();
  if (!text) {
    return fail('Attach a PDF/text file, paste notes after a blank line, or name a topic so research can run first.');
  }
  const topic = String(step.params?.topic || step.ctx?.plan?.request?.topic || 'Study notes').slice(0, 120);
  const guide = renderStudyGuide(text);
  const points = keyPoints(text, 8);
  const cards = makeFlashcards(text, 12);
  const body = [
    `# ${topic}`,
    '',
    guide,
    '',
    '## Key points',
    ...points.map((p, i) => `${i + 1}. ${p.text || p}`),
    '',
    '## Flashcards',
    ...cards.map((c, i) => `**Q${i + 1}.** ${c.q}\n**A.** ${c.a}`),
    '',
    '_Generated on this device. Check facts before you rely on them._'
  ].join('\n');
  return ok(`Study notes ready — ${points.length} points, ${cards.length} flashcards`, { text: body });
}

function parseResumeSections(text) {
  const kv = parseKeyValues(text);
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const name = kv.name || kv['full name'] || lines[0] || 'Resume';
  const sections = { summary: '', experience: [], education: [], skills: '', contact: '' };
  let current = 'summary';
  for (const line of lines.slice(kv.name || kv['full name'] ? 0 : 1)) {
    const lower = line.toLowerCase();
    if (/^(summary|profile|objective)\s*:/.test(lower)) {
      current = 'summary';
      sections.summary = line.replace(/^[^:]+:\s*/, '');
      continue;
    }
    if (/^(experience|work|employment)\s*:/.test(lower)) {
      current = 'experience';
      const rest = line.replace(/^[^:]+:\s*/, '');
      if (rest) sections.experience.push(rest);
      continue;
    }
    if (/^(education|school|degree)\s*:/.test(lower)) {
      current = 'education';
      const rest = line.replace(/^[^:]+:\s*/, '');
      if (rest) sections.education.push(rest);
      continue;
    }
    if (/^(skills|skill)\s*:/.test(lower)) {
      current = 'skills';
      sections.skills = line.replace(/^[^:]+:\s*/, '');
      continue;
    }
    if (/^(email|phone|location|contact|linkedin)\s*:/.test(lower)) {
      sections.contact += (sections.contact ? ' · ' : '') + line;
      continue;
    }
    if (current === 'experience') sections.experience.push(line);
    else if (current === 'education') sections.education.push(line);
    else if (current === 'skills') sections.skills += (sections.skills ? ', ' : '') + line;
    else if (!sections.summary) sections.summary = line;
    else sections.summary += ' ' + line;
  }
  if (kv.summary) sections.summary = kv.summary;
  if (kv.skills) sections.skills = kv.skills;
  if (kv.experience) sections.experience = [kv.experience, ...sections.experience];
  if (kv.education) sections.education = [kv.education, ...sections.education];
  return { name: String(name).slice(0, 80), ...sections, contact: sections.contact || [kv.email, kv.phone, kv.location].filter(Boolean).join(' · ') };
}

async function runResumePdf(step) {
  const prior = textOf(step);
  let body = (prior || bodyFromPrompt(step.ctx?.prompt || '') || '').trim();
  if (!body) body = (await resolveToolContent(step, step.ctx || {})).text.trim();
  if (!body) return fail('Paste resume content after a blank line (Name, Summary, Experience, Skills), or attach a text file.');
  try {
    const parsed = parseResumeSections(body);
    const { PDFDocument, StandardFonts, rgb } = await loadPdfLib();
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const page = doc.addPage([595.28, 841.89]);
    const margin = 48;
    let y = 841.89 - margin;
    const ink = rgb(0.1, 0.12, 0.11);
    const muted = rgb(0.37, 0.4, 0.37);
    const draw = (t, f = font, size = 11, color = ink) => {
      const line = String(t || '').slice(0, 95);
      if (y < margin + size) return;
      page.drawText(line, { x: margin, y, size, font: f, color });
      y -= size + 5;
    };
    draw(parsed.name, bold, 18);
    if (parsed.contact) draw(parsed.contact, font, 9, muted);
    y -= 6;
    const section = (title, lines) => {
      if (!lines || (Array.isArray(lines) ? !lines.length : !String(lines).trim())) return;
      draw(title.toUpperCase(), bold, 11, muted);
      page.drawLine({ start: { x: margin, y: y + 8 }, end: { x: 595.28 - margin, y: y + 8 }, thickness: 0.5, color: rgb(0.7, 0.72, 0.7) });
      y -= 4;
      for (const line of (Array.isArray(lines) ? lines : [lines])) draw(line);
      y -= 6;
    };
    section('Summary', parsed.summary);
    section('Experience', parsed.experience);
    section('Education', parsed.education);
    section('Skills', parsed.skills);
    const bytes = await doc.save();
    const name = `megaplan-resume-${stamp()}.pdf`;
    triggerDownload(new Blob([bytes], { type: 'application/pdf' }), name);
    return ok(`Resume PDF saved as ${name}`, {
      artifact: { name, size: bytes.byteLength || bytes.length, kind: 'pdf', bytes },
      text: `${parsed.name}\n${parsed.summary}`
    });
  } catch (err) {
    return fail(`Resume PDF failed: ${err?.message || 'could not build'}`);
  }
}

async function runInvoicePdf(step) {
  const prior = textOf(step);
  let body = (prior || bodyFromPrompt(step.ctx?.prompt || '') || '').trim();
  if (!body) body = (await resolveToolContent(step, step.ctx || {})).text.trim();
  if (!body) body = String(step.ctx?.prompt || '').trim();
  if (!body) return fail('Add line items as Description | Qty | Rate (one per line), after a blank line or in a text file.');
  try {
    let items;
    try {
      items = parseLineItems(body);
    } catch {
      items = parseLineItems(bodyFromPrompt(step.ctx?.prompt || '') || body);
    }
    if (!items.length) return fail('No line items found. Use: Description | Qty | Rate');
    const kv = parseKeyValues(body);
    const pdfLib = await loadPdfLib();
    const result = await buildCommercialPdf({
      kind: /\bquot/i.test(step.ctx?.prompt || '') ? 'Quotation' : 'Invoice',
      company: kv.company || kv.from || 'MegaPLAN Invoice',
      billTo: kv['bill to'] || kv.client || kv.to || '',
      docNo: kv.invoice || kv.number || kv.no || `INV-${stamp()}`,
      docDate: kv.date || new Date().toISOString().slice(0, 10),
      currency: kv.currency || 'INR',
      gstPercent: Number(kv.gst || kv.tax || 0) || 0,
      notes: kv.notes || '',
      items,
      pdfLib
    });
    const name = `megaplan-invoice-${stamp()}.pdf`;
    triggerDownload(new Blob([result.bytes], { type: 'application/pdf' }), name);
    return ok(`Invoice PDF saved as ${name} (total ${result.total.toFixed(2)})`, {
      artifact: { name, size: result.bytes.byteLength || result.bytes.length, kind: 'pdf', bytes: result.bytes },
      text: items.map(i => `${i.desc} × ${i.qty} @ ${i.rate} = ${i.amount}`).join('\n') + `\nTotal: ${result.total.toFixed(2)}`
    });
  } catch (err) {
    return fail(`Invoice PDF failed: ${err?.message || 'could not build'}`);
  }
}

function analyzeCsvText(text) {
  const raw = String(text || '');
  const rows = parseCsv(!raw.includes(',') && raw.includes('\t') ? raw.replace(/\t/g, ',') : raw);
  if (!rows.length) throw Error('CSV is empty.');
  const headers = rows[0].map((h, i) => String(h || `col_${i + 1}`).trim() || `col_${i + 1}`);
  const data = rows.slice(1).filter(r => r.some(c => String(c || '').trim()));
  const cols = headers.map((h, i) => {
    const vals = data.map(r => r[i] ?? '');
    const nums = vals.map(v => Number(String(v).replace(/[,$₹]/g, ''))).filter(n => Number.isFinite(n));
    const empty = vals.filter(v => !String(v).trim()).length;
    const unique = new Set(vals.map(v => String(v).trim()).filter(Boolean)).size;
    const col = { name: h, rows: vals.length, empty, unique };
    if (nums.length >= Math.max(1, Math.floor(vals.length * 0.5))) {
      const sorted = [...nums].sort((a, b) => a - b);
      col.numeric = true;
      col.min = sorted[0];
      col.max = sorted[sorted.length - 1];
      col.mean = nums.reduce((a, b) => a + b, 0) / nums.length;
      col.count = nums.length;
    }
    return col;
  });
  const cleaned = [headers, ...data.map(r => headers.map((_, i) => String(r[i] ?? '').trim()))];
  return { headers, rowCount: data.length, cols, cleaned };
}

async function runCsvAnalyze(step) {
  const prior = textOf(step);
  let text = prior;
  if (!text.trim()) {
    const resolved = await resolveToolContent(step, step.ctx || {});
    text = resolved.text;
  }
  if (!text.trim()) return fail('Attach a CSV/TSV file or paste table text after a blank line.');
  try {
    const report = analyzeCsvText(text);
    const lines = [
      `# CSV analysis`,
      '',
      `${report.rowCount} data row(s), ${report.headers.length} column(s).`,
      '',
      '| Column | Non-empty unique | Empty | Stats |',
      '| --- | ---: | ---: | --- |',
      ...report.cols.map(c => {
        const stats = c.numeric
          ? `n=${c.count}; min=${c.min}; max=${c.max}; mean=${Number(c.mean.toFixed(4))}`
          : 'text';
        return `| ${c.name} | ${c.unique} | ${c.empty} | ${stats} |`;
      }),
      '',
      '_No values were invented. Cleaned CSV is attached for download._'
    ];
    const csvOut = toCsv(report.cleaned);
    const name = `megaplan-csv-clean-${stamp()}.csv`;
    if (typeof document !== 'undefined') {
      triggerDownload(new Blob([csvOut], { type: 'text/csv;charset=utf-8' }), name);
    }
    return ok(`Analyzed ${report.rowCount} rows × ${report.headers.length} columns`, {
      text: lines.join('\n'),
      artifact: { name, size: csvOut.length, kind: 'csv', text: csvOut },
      analysis: report
    });
  } catch (err) {
    return fail(`CSV analysis failed: ${err?.message || 'unreadable table'}`);
  }
}

function parseImageEditOps(prompt, params = {}) {
  const p = [prompt, params.op, params.operation, params.edit].filter(Boolean).join(' ').toLowerCase();
  const ops = { grayscale: false, rotate: 0, maxWidth: null, maxHeight: null };
  if (/\b(gr[ae]yscale|black and white|b\/w)\b/.test(p)) ops.grayscale = true;
  const rot = p.match(/\brotate\s*(-?\d+)\s*(?:deg|degrees?)?\b/);
  if (rot) ops.rotate = Number(rot[1]) || 0;
  else if (/\brotate\s*(?:left|ccw)\b/.test(p)) ops.rotate = -90;
  else if (/\brotate\s*(?:right|cw)\b/.test(p)) ops.rotate = 90;
  const w = p.match(/\b(?:resize|width|wide|to)\s*(\d{2,5})\s*(?:px|pixels?)?\b/);
  if (w) ops.maxWidth = Number(w[1]);
  const h = p.match(/\bheight\s*(\d{2,5})\s*(?:px|pixels?)?\b/);
  if (h) ops.maxHeight = Number(h[1]);
  if (!ops.grayscale && !ops.rotate && !ops.maxWidth && !ops.maxHeight) {
    ops.maxWidth = 1200; // sensible default edit
  }
  return ops;
}

async function runImageEdit(step) {
  if (typeof document === 'undefined') {
    return fail('Image editing needs a browser canvas.');
  }
  const files = (step.ctx?.files || [])
    .map(rawFile)
    .filter(f => f && (/^image\//.test(f.type || '') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name || '')));
  if (!files.length) return fail('Attach an image to edit.');
  const file = files[0];
  const ops = parseImageEditOps(step.ctx?.prompt || '', step.params || {});
  if (step.params?.grayscale) ops.grayscale = true;
  if (Number(step.params?.rotate)) ops.rotate = Number(step.params.rotate);
  if (Number(step.params?.width)) ops.maxWidth = Number(step.params.width);
  if (Number(step.params?.height)) ops.maxHeight = Number(step.params.height);
  try {
    const bitmap = await createImageBitmap(file);
    let w = bitmap.width;
    let h = bitmap.height;
    if (ops.maxWidth && w > ops.maxWidth) {
      h = Math.round(h * (ops.maxWidth / w));
      w = ops.maxWidth;
    }
    if (ops.maxHeight && h > ops.maxHeight) {
      w = Math.round(w * (ops.maxHeight / h));
      h = ops.maxHeight;
    }
    const rot = ((ops.rotate % 360) + 360) % 360;
    const swap = rot === 90 || rot === 270;
    const canvas = document.createElement('canvas');
    canvas.width = swap ? h : w;
    canvas.height = swap ? w : h;
    const ctx = canvas.getContext('2d');
    ctx.save();
    if (rot === 90) { ctx.translate(canvas.width, 0); ctx.rotate(Math.PI / 2); }
    else if (rot === 180) { ctx.translate(canvas.width, canvas.height); ctx.rotate(Math.PI); }
    else if (rot === 270) { ctx.translate(0, canvas.height); ctx.rotate(-Math.PI / 2); }
    ctx.drawImage(bitmap, 0, 0, w, h);
    ctx.restore();
    if (ops.grayscale) {
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = img.data;
      for (let i = 0; i < d.length; i += 4) {
        const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        d[i] = d[i + 1] = d[i + 2] = g;
      }
      ctx.putImageData(img, 0, 0);
    }
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(b => (b ? resolve(b) : reject(Error('Could not encode image'))), 'image/png');
    });
    const name = `megaplan-image-${stamp()}.png`;
    triggerDownload(blob, name);
    const bits = [
      ops.maxWidth || ops.maxHeight ? `resized to ${canvas.width}×${canvas.height}` : null,
      ops.rotate ? `rotated ${ops.rotate}°` : null,
      ops.grayscale ? 'grayscale' : null
    ].filter(Boolean).join(', ');
    return ok(`Edited ${file.name || 'image'} (${bits || 'exported'}). Saved ${name}`, {
      artifact: { name, size: blob.size, kind: 'image' },
      text: `${file.name}: ${bits || 'exported PNG'}`
    });
  } catch (err) {
    return fail(`Image edit failed: ${err?.message || 'unsupported image'}`);
  }
}

function runResearchSummary(step) {
  const text = textOf(step);
  if (!text.trim()) return fail('No research text was gathered. Name a topic Wikipedia can look up.');
  const topic = String(step.params?.topic || step.params?.query || step.ctx?.plan?.request?.topic || 'Topic').slice(0, 120);
  const points = keyPoints(text, 8);
  const packed = summariseLongText(text);
  const summary = (packed?.keyPoints || []).slice(0, 4).join(' ') || points.slice(0, 4).map(p => p.text || p).join(' ');
  const sources = [];
  for (const r of Object.values(step.ctx?.results || {})) {
    for (const it of r?.items || []) {
      if (it?.url || it?.title) sources.push(`- [${it.title || 'Source'}](${it.url || ''}) — ${it.source || 'open source'}`);
    }
    if (r?.article?.url) sources.push(`- [${r.article.title || topic}](${r.article.url}) — Wikipedia`);
  }
  const body = [
    `# Research summary: ${topic}`,
    '',
    summary || '(No dense sentences found in the extract.)',
    '',
    '## Key points',
    ...(points.length ? points.map((p, i) => `${i + 1}. ${p.text || p}`) : ['1. (No dense sentences found in the extract.)']),
    '',
    '## Sources',
    ...(sources.length ? [...new Set(sources)] : ['- Wikipedia extract used for this summary.']),
    '',
    `_Retrieved ${new Date().toISOString().slice(0, 10)}. Public encyclopedia text only — verify before publishing._`
  ].join('\n');
  return ok(`Summary ready for “${topic}”`, { text: body });
}

export function buildBatchesLocally({ paper = '', textbook = '', mode = 'batch', batchSize = 5, topic = '' } = {}) {
  const qRe = /(?:^|\n)\s*(?:Q(?:uestion)?\s*)?(\d+)[.)]\s*([^\n]+)/gi;
  const questions = [];
  let m;
  while ((m = qRe.exec(paper))) questions.push({ n: Number(m[1]), text: m[2].trim() });
  const size = mode === 'per' ? 1 : Math.max(1, Number(batchSize) || 5);
  const groups = [];
  for (let i = 0; i < Math.max(questions.length, 1); i += size) {
    const slice = questions.slice(i, i + size);
    const prompt = slice.length
      ? `Answer these questions using only the textbook.\n\n${slice.map(q => `${q.n}. ${q.text}`).join('\n')}\n\nTextbook excerpt:\n${truncate(textbook, 8000)}`
      : `Summarise the material for ${topic || 'study'}:\n${truncate(paper || textbook, 8000)}`;
    groups.push({ index: groups.length, count: slice.length || 1, chapters: [], prompt });
  }
  return { mode, batchSize: size, totalQuestions: questions.length, sections: [], groups };
}

export function batchToMarkdown(batches) {
  return [
    `# Study batches — ${batches.mode === 'per' ? 'one prompt per question' : `${batches.batchSize} questions per prompt`}`,
    '',
    `${batches.totalQuestions} question(s) detected.`,
    '',
    ...batches.groups.flatMap(g => [
      `## Batch ${g.index + 1}`,
      '',
      '```',
      g.prompt,
      '```',
      ''
    ])
  ].join('\n');
}

/* ------------------------------------------------------------------ *
 * Runner
 * ------------------------------------------------------------------ */

const EXECUTORS = {
  research: runResearch,
  article: runArticle,
  'web-read': runWebRead,
  'youtube-transcript': runYoutubeTranscript,
  'youtube-playlist': runYoutubePlaylist,
  'file-read': runFileRead,
  'pdf-read': runPdfRead,
  'image-read': runImageOcr,
  'map-place': runMapPlace,
  'map-nearby': runMapNearby,
  'map-route': runMapRoute,
  'map-weather': runMapWeather,
  outline: runOutline,
  combine: runCombine,
  prompts: runPrompts,
  assistant: runAssistant,
  presentation: runPresentation,
  'article-pdf': runArticlePdf,
  toolbus: runToolbus,
  'pdf-ops': runPdfOps,
  'new-tool': runNewTool,
  'study-notes': runStudyNotes,
  'resume-pdf': runResumePdf,
  'invoice-pdf': runInvoicePdf,
  'csv-analyze': runCsvAnalyze,
  'image-edit': runImageEdit,
  'research-summary': runResearchSummary
};

EXECUTOR_NAMES.push(...Object.keys(EXECUTORS));

/**
 * Execute one plan step.
 * @param {object} step
 * @param {object} ctx { files, tools, plan, results, prompt, steps, onStatus }
 */
export async function runStep(step, ctx = {}) {
  const executor = EXECUTORS[step.executor];
  if (!executor) return fail(`No executor for “${step.executor}”.`, { skipped: true, executor: step.executor, stepId: step.id });
  const enriched = {
    ...step,
    ctx: { ...ctx, results: ctx.results || {} },
    onStatus: ctx.onStatus || step.onStatus
  };
  try {
    const result = await executor(enriched);
    return { ...result, executor: step.executor, stepId: step.id };
  } catch (err) {
    return fail(err?.message || 'The step failed unexpectedly.', { executor: step.executor, stepId: step.id });
  }
}

export { downloadText };
