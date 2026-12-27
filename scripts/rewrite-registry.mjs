#!/usr/bin/env node
/**
 * WS-K registry rewrite: §3.1 replacements, live-only status, tool-copy apply,
 * drop true alias rows, keep data/ and public/data/ identical.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataPath = path.join(root, 'data/tools.json');
const publicPath = path.join(root, 'public/data/tools.json');
const copyPath = path.join(root, 'docs/tool-copy.json');

const HYPE = /\b(seamless(?:ly)?|leverage|empower(?:ing)?|cutting[- ]edge|robust|unlock|elevate|next[- ]gen|revolutionary|blazing[- ]fast|all[- ]in[- ]one|game[- ]changer|supercharge|harness the power|delightful|AI[- ]powered|workflow)\b/i;

/** §3.1: slug → { title, description }. Same slug keeps deep links. */
const REPLACEMENTS = {
  'youtube-video-downloader': {
    title: 'YouTube Caption Downloader',
    description: 'Pull captions from a public YouTube URL or paste timed text, then download SRT or VTT. Does not download video files.',
    category: 'Media / Downloads',
    processing: 'hybrid'
  },
  'youtube-audio-extractor': {
    title: 'YouTube Chapters from Captions',
    description: 'Build chapter markers from YouTube captions or pasted timed text. Does not extract or download audio.',
    category: 'Media / Downloads',
    processing: 'hybrid'
  },
  'slideshare-downloader': {
    title: 'Slide Outline from PDF',
    description: 'Upload a PDF deck you own and get a page-by-page text outline for study notes. Does not scrape SlideShare.',
    category: 'PDF',
    processing: 'browser'
  },
  'network-speed-test-interface': {
    title: 'Connection Information',
    description: 'Show online/offline, browser connection hints, and optional RTT via a public URL you paste. Not a bandwidth speed farm.',
    category: 'Miscellaneous',
    processing: 'hybrid'
  },
  'product-directory': {
    title: 'Price List CSV Cleaner',
    description: 'Normalize a price list CSV you already have: title, price, currency, URL. Does not scrape shops or invent prices.',
    category: 'Files & Data',
    processing: 'browser'
  },
  'inception-labs': {
    title: 'Self Agent Shortcut',
    description: 'Open Self Agent with your own OpenAI-compatible API key. The key stays in this tab and is never sent to MegaPLAN.',
    category: 'AI',
    processing: 'browser'
  },
  'map-auto-scraper': {
    title: 'Saved Map Scans',
    description: 'Browse map scans you saved on this device. Visitor auto-scraping is retired; manual scans stay local.',
    category: 'Maps',
    processing: 'browser'
  },
  'kerala-expansion': {
    title: 'Kerala District Lookup',
    description: 'Look up Kerala districts against the published OSM snapshot and public map geocode. Read-only public data.',
    category: 'Maps',
    processing: 'hybrid'
  },
  'placeholder-image-generator': {
    title: 'Open Graph Image Maker',
    description: 'Draw a social image with your title at 1200×630 or 1080×1080 and download the PNG. Runs in your browser.',
    category: 'Design & Web',
    processing: 'browser'
  },
  'color-blindness-simulator': {
    title: 'Color-vision simulation',
    description: 'Preview an image under protan, deutan, or tritan simulation matrices. Runs in your browser.',
    category: 'Images',
    processing: 'browser'
  },
  'public-image-downloader': {
    title: 'Image URL Saver',
    description: 'Fetch a public image URL you have rights to and save it when the host allows CORS. Honest failure if blocked.',
    category: 'Media / Downloads',
    processing: 'browser'
  },
  'webpage-asset-saver': {
    title: 'Public Page Text Extractor',
    description: 'Fetch public page metadata and a readable text snippet for a URL you paste. Blocks private/localhost targets.',
    category: 'OSINT / Public Data',
    processing: 'server'
  }
};

/** Slugs that become redundant after §3.1 (same job as another row). */
const DROP_SLUGS = new Set([
  'product-scraper', // → same Price List CSV Cleaner as product-directory
  'barcode', // alias of barcode-generator
  'kerala-districts',
  'kerala-directory-full',
  'kerala-ai',
  'spatial-index',
  'road-directory',
  'business-directory',
  'music-scraper', // alias of Music Directory
  'og-image-maker' // covered by Open Graph Image Maker
]);

/** Honest descriptions for tools that over-claimed. */
const HONEST = {
  'audio-dereverb': {
    title: 'Audio Dereverb',
    description: 'High-pass filter plus noise gate to cut rumble and hiss. Does not remove echo or reverb tails. Runs in your browser.'
  },
  'voice-isolation': {
    title: 'Voice Isolation',
    description: 'High-pass filter plus gate to drop quiet background. Does not separate speakers or strip music. Runs in your browser.'
  },
  'speech-to-text': {
    title: 'Speech to Text',
    description: 'Dictate with the browser speech recognizer when available. Audio stays on device; unsupported in some browsers.'
  },
  'sample-rate-converter': {
    title: 'Sample Rate Converter',
    description: 'Resample audio with OfflineAudioContext and download WAV (or MP3 when the encoder loads). Runs in your browser.'
  },
  'citation-formatter': {
    title: 'Citation Formatter',
    description: 'Format a DOI, PMID, URL, or citation text as APA, MLA, Chicago, or Vancouver. Missing author/year show as placeholders.'
  },
  'decision-table-maker': {
    title: 'Decision Table Maker',
    description: 'Score options against weighted criteria and rank the totals. Paste a simple table; runs in your browser.'
  },
  'subtitle-timing-helper': {
    title: 'Subtitle Timing Helper',
    description: 'Shift or scale SRT/VTT timestamps by a fixed offset. Paste captions and download the result.'
  },
  'csv-to-xlsx': {
    title: 'CSV to XLSX',
    description: 'Download your CSV so spreadsheet apps can open it. A full XLSX binary writer is not included here.'
  },
  'meeting-minutes': {
    title: 'Meeting Minutes',
    description: 'Turn pasted notes into a simple minutes outline with numbered items. Runs in your browser.'
  },
  'barcode-generator': {
    title: 'Barcode Generator',
    description: 'Draw a Code 128 or EAN-style barcode PNG from text or numbers and download it. Runs in your browser.'
  },
  'pdf-study-pack-maker': {
    title: 'PDF Study Pack Maker',
    description: 'Build a study pack from a PDF: outline, practice questions, and a printable multi-page PDF. Runs in your browser.'
  },
  'youtube-chapter-generator': {
    title: 'YouTube Chapter Generator',
    description: 'Suggest chapter timestamps from a YouTube transcript or pasted captions. Does not download media.'
  },
  'music-directory': {
    title: 'Music Directory',
    description: 'Search the published MusicBrainz name snapshot on this site. Read-only; empty results stay empty.'
  },
  'map-directory': {
    title: 'Map Directory — Trivandrum Massive',
    description: 'Browse published OSM place snapshots for Trivandrum with attribution. Read-only public data.'
  },
  'trivandrum-shop-directory': {
    title: 'Trivandrum Shop Directory',
    description: 'Browse published OSM shop rows for Trivandrum with attribution. Read-only; does not invent listings.'
  },
  'trivandrum-music-places-directory': {
    title: 'Trivandrum Music Places Directory',
    description: 'Browse published music-place snapshot rows for Trivandrum. Read-only public data.'
  },
  'tetris': {
    title: 'Tetris',
    description: 'Play Tetris in the browser. Arrow keys move and rotate; no account required.'
  }
};

function cleanDescription(text) {
  let s = String(text || '').trim();
  s = s.replace(/\s+/g, ' ');
  s = s.replace(/,\s*\./g, '.');
  s = s.replace(/\.\s*\./g, '.');
  if (HYPE.test(s)) {
    s = s
      .replace(HYPE, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/\s+([.,;:])/g, '$1')
      .trim();
  }
  if (s.length < 24) return s;
  if (!/[.!?]$/.test(s)) s += '.';
  return s;
}

function slugify(title) {
  return String(title)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-');
}

const tools = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
const copy = JSON.parse(fs.readFileSync(copyPath, 'utf8'));

const next = [];
const seenSlugs = new Set();
const seenTitles = new Set();
let dropped = 0;
let replaced = 0;

for (const row of tools) {
  if (DROP_SLUGS.has(row.slug)) {
    dropped++;
    continue;
  }

  const out = { ...row, status: 'live' };
  const rep = REPLACEMENTS[out.slug];
  if (rep) {
    Object.assign(out, rep);
    replaced++;
  }

  const honest = HONEST[out.slug];
  if (honest) {
    out.title = honest.title;
    out.description = honest.description;
  }

  const c = copy[out.slug];
  // Prefer §3.1 / honest copy over marketing placeholders that still use old titles.
  if (c && !rep && !honest) {
    if (c.title) out.title = c.title;
    if (c.description) out.description = cleanDescription(c.description);
  } else if (!rep && !honest && c?.description && out.description === row.description) {
    out.description = cleanDescription(c.description);
  } else {
    out.description = cleanDescription(out.description);
  }

  // Strip FreeToolForge / provider names from customer descriptions.
  out.description = out.description
    .replace(/\bFreeToolForge\b/gi, 'MegaPLAN')
    .replace(/\bAgent Online Store\b/gi, 'MegaPLAN')
    .replace(/\bNVIDIA\b/g, 'the writing assistant')
    .replace(/\bDeepSeek\b/gi, 'the writing assistant')
    .replace(/\bHugging Face\b/gi, '')
    .replace(/\bTrOCR\b/g, 'OCR')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (seenSlugs.has(out.slug)) continue;
  if (seenTitles.has(out.title)) {
    // Prefer the first kept row for a title.
    dropped++;
    continue;
  }
  seenSlugs.add(out.slug);
  seenTitles.add(out.title);
  next.push(out);
}

// Ensure new §3.1 titles that might not exist if slug was dropped incorrectly.
for (const [slug, meta] of Object.entries(REPLACEMENTS)) {
  if (!seenTitles.has(meta.title)) {
    const existing = next.find(t => t.slug === slug);
    if (!existing) {
      next.push({
        slug,
        title: meta.title,
        category: meta.category,
        status: 'live',
        processing: meta.processing,
        description: meta.description,
        privacy: 'local where practical',
        adSlots: ['top', 'inline', 'bottom']
      });
      seenTitles.add(meta.title);
      seenSlugs.add(slug);
    }
  }
}

next.sort((a, b) => a.slug.localeCompare(b.slug));

const json = JSON.stringify(next, null, 2) + '\n';
fs.writeFileSync(dataPath, json);
fs.writeFileSync(publicPath, json);

// Refresh tool-copy for replaced titles so future edits stay aligned.
for (const [slug, meta] of Object.entries(REPLACEMENTS)) {
  copy[slug] = { title: meta.title, description: meta.description };
}
for (const [slug, meta] of Object.entries(HONEST)) {
  copy[slug] = { title: meta.title, description: meta.description };
}
for (const slug of DROP_SLUGS) delete copy[slug];
fs.writeFileSync(copyPath, JSON.stringify(copy, null, 2) + '\n');

console.log(JSON.stringify({
  before: tools.length,
  after: next.length,
  replaced,
  dropped,
  betaOrCatalogued: next.filter(t => t.status !== 'live').length,
  sample: next.filter(t => Object.keys(REPLACEMENTS).includes(t.slug)).map(t => `${t.slug} → ${t.title}`)
}, null, 2));
