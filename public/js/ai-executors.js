/**
 * MegaPLAN AI Mode — executor runtime.
 *
 * Every planner step marked `auto` has a real implementation here.
 * Failures return `{ ok:false, summary }` — never a fabricated success.
 * Happy path does not require `/api/ai`.
 */
import { loadPdfLib as loadPdfLibBrowser, loadPdfJs as loadPdfJsBrowser, downloadBlob, downloadText } from './kit.js';
import { draftToolSpec, normalizeRequest, PDF_RUNNABLE_OPS, pdfOpFor } from './planner.js';
import { runTool } from './toolbus.js';
import { createPresentation } from './presentation-tool.js';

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
  downloadBlob(blob, name);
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

/* ------------------------------------------------------------------ *
 * Gather
 * ------------------------------------------------------------------ */

async function runResearch(step) {
  const query = String(step.params?.query || '').trim();
  if (!query) return fail('No subject was detected to research.');
  const lang = step.params?.language || 'en';
  try {
    const url = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(query.replace(/ /g, '_'))}`;
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (res.status === 404) {
      const search = await fetch(`https://${lang}.wikipedia.org/w/api.php?action=opensearch&limit=5&namespace=0&format=json&origin=*&search=${encodeURIComponent(query)}`);
      const data = await search.json();
      const titles = data?.[1] || [];
      if (!titles.length) return fail(`No open encyclopedia article matched “${query}”.`);
      const first = titles[0];
      return runResearch({ ...step, params: { ...step.params, query: first } });
    }
    if (!res.ok) return fail(`Wikipedia answered HTTP ${res.status}.`);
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
  return runResearch(step);
}

async function runWebRead(step) {
  const url = String(step.params?.url || '');
  if (!/^https:\/\//i.test(url)) return fail('Only public https links can be read.');
  try {
    const out = await apiPost('/api/inspect', { action: 'fetch', url });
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
  const url = String(step.params?.url || '');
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
  const url = String(step.params?.url || '');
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
  const entry = step.ctx?.files?.[step.params?.fileIndex];
  const file = rawFile(entry);
  if (!file) return fail('That file is no longer attached.');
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
  const entry = step.ctx?.files?.[step.params?.fileIndex];
  const file = rawFile(entry);
  if (!file) return fail('That PDF is no longer attached.');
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
  const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(query)}`, {
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) return null;
  const hit = (await res.json())[0];
  return hit ? { name: hit.display_name, lat: Number(hit.lat), lon: Number(hit.lon) } : null;
}

async function runMapPlace(step) {
  const query = String(step.params?.query || '').trim();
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
  const origin = step.params?.origin ? results[step.params.origin]?.place : null;
  if (!origin) return fail('The place to search around was not located first.');
  const poi = String(step.params?.poi || 'cafe');
  const radius = Math.max(200, Math.min(20_000, Number(step.params?.radius) || 2000));
  const query =
    `[out:json][timeout:20];(node["amenity"="${poi}"](around:${radius},${origin.lat},${origin.lon});` +
    `node["shop"="${poi}"](around:${radius},${origin.lat},${origin.lon}););out center 20;`;
  const mirrors = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  let data = null;
  for (const mirror of mirrors) {
    try {
      const res = await fetch(`${mirror}?data=${encodeURIComponent(query)}`);
      if (!res.ok) continue;
      const json = await res.json();
      if (Array.isArray(json.elements) && json.elements.length) { data = json; break; }
    } catch { /* next mirror */ }
  }
  if (!data) return fail('No nearby places were returned — the open map service may be rate-limiting.');
  const places = data.elements.slice(0, 20).map(el => ({
    name: el.tags?.name || '(unnamed)',
    kind: el.tags?.amenity || el.tags?.shop || poi,
    lat: el.lat ?? el.center?.lat,
    lon: el.lon ?? el.center?.lon
  }));
  return ok(`${places.length} ${poi.replace(/_/g, ' ')} within ${Math.round(radius / 1000)} km`, {
    places,
    text: places.map((p, i) => `${i + 1}. ${p.name} — ${p.kind}`).join('\n')
  });
}

async function runMapRoute(step) {
  const { from, to } = step.params || {};
  if (!from || !to) return fail('A route needs both a start and a destination (from X to Y).');
  try {
    const [a, b] = await Promise.all([geocode(from), geocode(to)]);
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
  if (!place) place = await geocode(String(step.params?.query || ''));
  if (!place) return fail('The place was not found, so the weather could not be read.');
  try {
    const res = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${place.lat}&longitude=${place.lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min&forecast_days=3&timezone=auto`
    );
    if (!res.ok) return fail('The weather service did not answer.');
    const data = await res.json();
    const c = data.current || {};
    return ok(`${c.temperature_2m ?? '—'}°C now at ${place.name?.slice(0, 60) || step.params?.query}`, {
      weather: data,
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
  const text = textOf(step) || String(step.ctx?.prompt || '');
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
  const target = step.params?.target || 'gemini';
  const request = step.ctx?.plan?.request?.prompt || step.ctx?.prompt || '';
  const pack = {
    gemini: [
      'You are given source material and must answer only from it.',
      `Task: ${request || 'Summarise the source material.'}`,
      'Cite the section for every claim. If the source does not contain the answer, say so.',
      '',
      text || '(attach the source material below)'
    ].join('\n'),
    notebooklm: [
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
  const key = ['notebooklm', 'assistant', 'gemini'].includes(target) ? target : 'gemini';
  return ok(`Prompt ready for ${key}`, { text: pack[key], prompts: pack });
}

async function runAssistant(step) {
  const text = textOf(step);
  if (!text.trim()) return fail('There is no material for the writing pass.');
  try {
    const out = await apiPost('/api/ai', {
      task: step.params?.task || 'notes',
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
  const topic = String(step.params?.topic || step.ctx?.plan?.request?.topic || step.ctx?.prompt || 'Presentation').slice(0, 150);
  const notes = textOf(step);
  try {
    const result = await createPresentation(topic, notes);
    return ok(`Built ${result.name} (${Math.round(result.bytes / 1024)} KB)`, {
      artifact: { name: result.name, size: result.bytes, kind: 'pptx' }
    });
  } catch (err) {
    return fail(`Presentation not created: ${err?.message || 'unavailable'}`);
  }
}

async function runArticlePdf(step) {
  const text = textOf(step);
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
  throw Error(`PDF operation “${op}” is not runnable unattended — open the PDF studio instead.`);
}

async function runPdfOps(step) {
  const ctx = step.ctx || {};
  const op = step.params?.op || (PDF_RUNNABLE_OPS[step.tool] || pdfOpFor({ slug: step.tool }));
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
  const tool = (ctx.tools || []).find(t => t.slug === step.tool);
  if (!tool) return fail(`Tool “${step.tool}” is not in the library index.`);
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
  const spec = step.params?.spec || draftToolSpec(normalizeRequest({
    prompt: ctx.prompt || '',
    files: (ctx.files || []).map(f => ({ name: f.name, size: f.size, type: f.type })),
    links: (ctx.plan?.request?.links || []).map(l => l.url),
    tools: ctx.tools || []
  }));
  return ok(`Private tool draft: ${spec.title}`, { spec, private: true });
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
  'new-tool': runNewTool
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
