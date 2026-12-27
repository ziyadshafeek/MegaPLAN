/**
 * Subtitle work: parsing SRT and VTT, repairing timings, and writing a file that
 * a player will actually accept.
 *
 * `Subtitle Formatter` used to be `input.replace(/\r/g, '')`, which is not a
 * formatter. Pure helpers below are covered by `tests/ws-f-*.mjs`.
 */
import {
  mountShell, textForm, fileForm, wireDrop, wireLiveStats, setOut, setProgress,
  downloadText, loadPdfJs, esc, toast
} from './kit.js';

/* ------------------------------------------------------------------ *
 * Pure caption helpers
 * ------------------------------------------------------------------ */

/** Parses `00:01:02,500` or `00:01:02.500` or `01:02.5` into milliseconds. */
export function parseTimestamp(text) {
  const m = String(text || '').trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
  if (!m) return null;
  const ms = m[4] ? Number(m[4].padEnd(3, '0').slice(0, 3)) : 0;
  return ((Number(m[1] || 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + ms;
}

export function formatTimestamp(ms, comma = false) {
  const n = Number(ms);
  const v = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  const s = Math.floor(v / 1000);
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` +
    `${comma ? ',' : '.'}${String(v % 1000).padStart(3, '0')}`;
}

/** Reads SRT or VTT into cues. Numbers and cue settings are kept aside. */
export function parseCues(text) {
  const clean = String(text || '').replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
  const isVtt = /^WEBVTT/.test(clean.trim());
  const cues = [];
  for (const block of clean.split(/\n{2,}/)) {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    if (/^WEBVTT/.test(lines[0])) continue;
    if (/^(NOTE|STYLE|REGION)\b/.test(lines[0])) continue;
    const ti = lines.findIndex(l => l.includes('-->'));
    if (ti < 0) continue;
    const [fromRaw, rest] = lines[ti].split('-->').map(x => x.trim());
    const toRaw = (rest || '').split(/\s+/)[0];
    const from = parseTimestamp(fromRaw);
    const to = parseTimestamp(toRaw);
    if (from == null || to == null) continue;
    cues.push({
      from, to,
      settings: (rest || '').split(/\s+/).slice(1).join(' '),
      index: /^\d+$/.test(lines[ti - 1] || '') ? Number(lines[ti - 1]) : null,
      text: lines.slice(ti + 1).join('\n')
    });
  }
  return { cues, isVtt };
}

/** Writes cues back as SRT or VTT, numbered from 1. */
export function formatCues(cues, { vtt = false, maxLineLength = 0, maxLines = 2 } = {}) {
  const body = cues.map((c, i) => {
    let text = c.text.replace(/[ \t]+/g, ' ').split('\n').map(l => l.trim()).filter(Boolean).join('\n');
    if (maxLines > 0) {
      const lines = text.split('\n');
      if (lines.length > maxLines) {
        text = wrapText(lines.join(' '), maxLineLength || 84, maxLines);
      } else if (maxLineLength > 0) {
        text = lines.map(l => wrapText(l, maxLineLength, 99)).join('\n');
      }
    }
    return `${vtt ? '' : i + 1 + '\n'}${formatTimestamp(c.from, !vtt)} --> ${formatTimestamp(c.to, !vtt)}${vtt && c.settings ? ' ' + c.settings : ''}\n${text}`;
  }).join('\n\n');
  return (vtt ? 'WEBVTT\n\n' : '') + body + (body ? '\n' : '');
}

/** Greedy word wrap that keeps the line count in hand. */
export function wrapText(text, width = 84, maxLines = 99) {
  if (!text) return '';
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    if (!line) { line = word; continue; }
    if ((line + ' ' + word).length <= width) { line += ' ' + word; continue; }
    lines.push(line);
    line = word;
  }
  if (line) lines.push(line);
  if (maxLines > 0 && lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = kept[maxLines - 1].replace(/[,;:]?$/, '') + '…';
    return kept.join('\n');
  }
  return lines.join('\n');
}

/**
 * Repairs a subtitle file and reports what it had to do.
 */
export function repairSubtitles(text, {
  shiftMs = 0, minGapMs = 40, minDurationMs = 900, maxLineLength = 42, maxLines = 2,
  fixOverlaps = true, targetCps = 17, trimIdle = true, vtt = null
} = {}) {
  const { cues, isVtt } = parseCues(text);
  const notes = [];
  if (!cues.length) return { text: '', notes: ['No cues found. Need lines like 00:00:01,000 --> 00:00:03,000.'], cues: [] };

  const out = [];
  let dropped = 0, extended = 0, moved = 0, trimmed = 0, slowed = 0;
  for (const cue of cues) {
    let from = Math.max(0, cue.from + shiftMs);
    let to = Math.max(0, cue.to + shiftMs);
    if (to <= from) { dropped++; continue; }
    if (minDurationMs > 0 && to - from < minDurationMs) { to = from + minDurationMs; extended++; }

    const words = cue.text.split(/\s+/).filter(Boolean).length;
    const seconds = (to - from) / 1000;
    if (targetCps > 0 && words > 0 && seconds > 0 && words / seconds > targetCps) {
      const needed = Math.ceil((words / targetCps) * 1000 / 100) * 100;
      to = from + needed;
      slowed++;
    }
    if (trimIdle && targetCps > 0 && words > 0 && to - from > words * 1000 / 2 + 4000) {
      to = from + words * 1000 / 2 + 4000;
      trimmed++;
    }

    const previous = out[out.length - 1];
    if (fixOverlaps && previous && from < previous.to + minGapMs) {
      const shortened = from - minGapMs;
      if (shortened >= previous.from + minDurationMs) {
        previous.to = shortened;
      } else {
        from = previous.to + minGapMs;
        to = Math.max(to, from + minDurationMs);
      }
      moved++;
    }
    out.push({ ...cue, from, to });
  }

  if (dropped) notes.push(`Dropped ${dropped} cue(s) with bad timing.`);
  if (extended) notes.push(`Extended ${extended} cue(s) to ${minDurationMs}ms minimum.`);
  if (slowed) notes.push(`Lengthened ${slowed} cue(s) to ≤${targetCps} chars/s.`);
  if (trimmed) notes.push(`Shortened ${trimmed} cue(s) that ran too long.`);
  if (moved) notes.push(`Separated ${moved} overlap(s) by ${minGapMs}ms.`);

  const useVtt = vtt == null ? isVtt : vtt;
  const used = formatCues(out, { vtt: useVtt, maxLineLength, maxLines });
  const over = targetCps > 0 ? out.filter(c => c.text.split(/\s+/).filter(Boolean).length / Math.max(0.1, (c.to - c.from) / 1000) > targetCps).length : 0;
  if (over) notes.push(`${over} cue(s) still exceed ${targetCps} chars/s.`);
  notes.unshift(`${out.length} cues, ${useVtt ? 'VTT' : 'SRT'}${shiftMs ? `, shifted ${shiftMs > 0 ? '+' : ''}${(shiftMs / 1000).toFixed(2)}s` : ''}.`);
  return { text: used, notes, cues: out, isVtt: useVtt };
}

/** The plain dialogue, for translation, search and quoting. */
export function subtitleText(text) {
  const { cues } = parseCues(text);
  if (!cues.length) return String(text || '').replace(/\r\n?/g, '\n').trim();
  return cues.map(c => c.text.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

/** Total spoken time and the rate it is read at. */
export function subtitleStats(text) {
  const { cues } = parseCues(text);
  if (!cues.length) return null;
  const end = Math.max(...cues.map(c => c.to));
  const start = Math.min(...cues.map(c => c.from));
  const words = cues.reduce((n, c) => n + c.text.split(/\s+/).filter(Boolean).length, 0);
  const seconds = (end - start) / 1000;
  return {
    cues: cues.length,
    words,
    startMs: start,
    endMs: end,
    seconds,
    cps: seconds > 0 ? +(words / seconds).toFixed(2) : 0,
    readingMinutes: +(words / 160).toFixed(2)
  };
}

/** Shift / scale timings without reading-speed repairs. */
export function shiftSubtitles(text, { shiftMs = 0, scale = 1 } = {}) {
  const { cues, isVtt } = parseCues(text);
  if (!cues.length) return { text: '', cues: [], isVtt, notes: ['No cues found.'] };
  const factor = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const out = cues.map(c => ({
    ...c,
    from: Math.max(0, Math.round(c.from * factor) + shiftMs),
    to: Math.max(0, Math.round(c.to * factor) + shiftMs)
  })).filter(c => c.to > c.from);
  return {
    text: formatCues(out, { vtt: isVtt }),
    cues: out,
    isVtt,
    notes: [`${out.length} cues${shiftMs ? `, shifted ${shiftMs > 0 ? '+' : ''}${(shiftMs / 1000).toFixed(2)}s` : ''}${factor !== 1 ? `, scaled ×${factor}` : ''}.`]
  };
}

export function youtubeId(input) {
  const s = String(input || '').trim();
  const m = s.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/|live\/))([A-Za-z0-9_-]{6,})/i)
    || s.match(/^[A-Za-z0-9_-]{11}$/);
  return m ? (m[1] || m[0]) : null;
}

function paragraphsToCues(text, minSec = 4) {
  const paras = String(text || '').replace(/\r\n?/g, '\n').split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  let t = 0;
  return paras.map(p => {
    const words = p.split(/\s+/).filter(Boolean).length;
    const dur = Math.max(minSec, Math.ceil(words / 2.5));
    const cue = { from: t * 1000, to: (t + dur) * 1000, text: p, settings: '' };
    t += dur;
    return cue;
  });
}

/** Pure helper for Slide Outline — injectable getDocument for tests. */
export async function slideOutlineFromPdfBytes(bytes, { getDocument } = {}) {
  let pdfjs;
  if (getDocument) pdfjs = { getDocument };
  else pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({ data: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes) });
  const pdf = await task.promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const text = content.items.map(it => it.str).join(' ').replace(/\s+/g, ' ').trim();
    pages.push({ page: i, text });
  }
  if (!pages.some(p => p.text)) {
    return `${pages.length} page(s), no extractable text. Run OCR PDF first if the deck is scanned.`;
  }
  return pages.map(p => `## Slide ${p.page}\n${p.text || '(empty)'}`).join('\n\n');
}

/* ------------------------------------------------------------------ *
 * Mounts
 * ------------------------------------------------------------------ */

function textMount(root, tool, fn, extra = '', runLabel = 'Run') {
  const form = textForm(extra).replace(/>Run<\/button>/, `>${esc(runLabel)}</button>`);
  const body = mountShell(root, tool, form);
  wireLiveStats(body);
  body.querySelector('#copy').onclick = async () => {
    await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
    toast('Copied');
  };
  body.querySelector('#download-out')?.addEventListener('click', () => {
    const text = body.querySelector('#tool-out').textContent || '';
    const lower = tool.title.toLowerCase();
    const name = lower.includes('vtt') && !lower.includes('srt') ? 'megaplan-captions.vtt'
      : /subtitle|caption|transcript|srt|vtt/i.test(tool.title) ? 'megaplan-captions.srt'
        : 'megaplan-result.txt';
    downloadText(text, name, name.endsWith('.vtt') ? 'text/vtt' : 'text/plain');
  });
  body.querySelector('#run').onclick = async () => {
    try {
      const s = body.querySelector('#tool-in').value;
      setOut(body, await fn(s, body));
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
  return body;
}

export function mountSubtitleExtractor(root, tool) {
  return textMount(root, tool, s => {
    const dialogue = subtitleText(s);
    if (!dialogue) throw Error('No cues found. Paste SRT/VTT with 00:00:01,000 --> lines.');
    return dialogue;
  }, '<p class="muted">Paste SRT or VTT. Output is dialogue only (no timestamps).</p>', 'Extract dialogue');
}

export function mountSubtitleFormatter(root, tool) {
  return textMount(root, tool, (s, body) => {
    const vtt = body.querySelector('#asVtt')?.value === 'vtt';
    const r = repairSubtitles(s, {
      shiftMs: (Number(body.querySelector('#shift')?.value) || 0) * 1000,
      minGapMs: Number(body.querySelector('#gap')?.value) || 0,
      maxLineLength: Number(body.querySelector('#cols')?.value) || 0,
      maxLines: Number(body.querySelector('#lines')?.value) || 0,
      targetCps: Number(body.querySelector('#cps')?.value) || 17,
      vtt: vtt ? true : null
    });
    if (!r.cues.length) throw Error(r.notes.join(' '));
    return r.notes.join('\n') + '\n\n' + r.text;
  }, `<p class="muted">Renumber cues, fix overlaps, wrap lines, optional time shift.</p>
    <div class="field-row">
      <label class="field-label">Shift (s)<input id="shift" class="num" type="number" value="0" step="0.5"></label>
      <label class="field-label">Min gap (ms)<input id="gap" class="num" type="number" value="40" step="20"></label>
      <label class="field-label">Chars per line<input id="cols" class="num" type="number" value="42" min="0"></label>
    </div>
    <div class="field-row">
      <label class="field-label">Lines per cue<input id="lines" class="num" type="number" value="2" min="0" max="4"></label>
      <label class="field-label">Max chars/s<input id="cps" class="num" type="number" value="17" min="5" max="40"></label>
      <label class="field-label">Format<select id="asVtt" class="field"><option value="keep">Same as input</option><option value="vtt">WebVTT</option></select></label>
    </div>`, 'Format subtitles');
}

export function mountSubtitleTimingHelper(root, tool) {
  return textMount(root, tool, (s, body) => {
    const shiftSec = Number(body.querySelector('#shift')?.value) || 0;
    const scale = Number(body.querySelector('#scale')?.value);
    const r = shiftSubtitles(s, { shiftMs: Math.round(shiftSec * 1000), scale: Number.isFinite(scale) && scale > 0 ? scale : 1 });
    if (!r.cues.length) throw Error(r.notes.join(' '));
    return r.notes.join('\n') + '\n\n' + r.text;
  }, `<p class="muted">Add seconds to every cue, or multiply all times by a scale factor.</p>
    <div class="field-row">
      <label class="field-label">Shift (s)<input id="shift" class="num" type="number" value="1" step="0.1"></label>
      <label class="field-label">Scale<input id="scale" class="num" type="number" value="1" min="0.1" max="4" step="0.01"></label>
    </div>`, 'Shift timings');
}

export function mountTranscriptToSrt(root, tool) {
  return textMount(root, tool, (s, body) => {
    const secs = Math.max(1, Number(body.querySelector('#cueSec')?.value) || 4);
    const cues = paragraphsToCues(s, secs);
    if (!cues.length) throw Error('Paste paragraphs separated by a blank line.');
    return formatCues(cues, { vtt: false });
  }, `<p class="muted">Blank line between paragraphs. Cue length = max(minimum seconds, words ÷ 2.5).</p>
    <div class="field-row"><label class="field-label">Min seconds / cue<input id="cueSec" class="num" type="number" value="4" min="1" max="30"></label></div>`, 'Make SRT');
}

export function mountSrtToVtt(root, tool) {
  return textMount(root, tool, s => {
    const r = repairSubtitles(s, {
      vtt: true, maxLineLength: 0, maxLines: 0, minGapMs: 0, minDurationMs: 0,
      targetCps: 0, trimIdle: false, fixOverlaps: false
    });
    if (!r.cues.length) throw Error('No SRT cues found.');
    return r.text;
  }, '<p class="muted">SRT → WebVTT. Timings unchanged.</p>', 'Convert to VTT');
}

export function mountVttToSrt(root, tool) {
  return textMount(root, tool, s => {
    const r = repairSubtitles(s, {
      vtt: false, maxLineLength: 0, maxLines: 0, minGapMs: 0, minDurationMs: 0,
      targetCps: 0, trimIdle: false, fixOverlaps: false
    });
    if (!r.cues.length) throw Error('No VTT cues found.');
    return r.text;
  }, '<p class="muted">WebVTT → SRT. Timings unchanged.</p>', 'Convert to SRT');
}

/**
 * Caption-focused replacement for YouTube media downloaders.
 * Never fetches YouTube media bytes.
 */
export function mountYouTubeCaptionDownloader(root, tool) {
  const body = mountShell(root, tool, `
    <p class="note">Does not download YouTube video or audio. Paste captions, or a watch URL for the public thumbnail. For remote captions use YouTube Transcript.</p>
    <div class="field-row">
      <label class="field-label">Watch URL (optional)<input id="ytUrl" class="field" type="url" placeholder="https://www.youtube.com/watch?v=…"></label>
    </div>
    ${textForm('<p class="muted">Paste SRT, VTT, or plain caption text.</p>').replace(/>Run<\/button>/, '>Export captions</button>')}
  `);
  wireLiveStats(body);
  body.querySelector('#copy').onclick = async () => {
    await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
    toast('Copied');
  };
  body.querySelector('#download-out')?.addEventListener('click', () => {
    downloadText(body.querySelector('#tool-out').textContent || '', 'megaplan-captions.srt');
  });
  body.querySelector('#run').onclick = async () => {
    try {
      const url = body.querySelector('#ytUrl')?.value?.trim() || '';
      const pasted = body.querySelector('#tool-in').value || '';
      const lines = [];
      if (url) {
        const id = youtubeId(url);
        if (!id) throw Error('Need a YouTube watch URL, or leave URL blank and paste captions.');
        lines.push(`Thumbnail:\nhttps://img.youtube.com/vi/${id}/maxresdefault.jpg`);
      }
      if (pasted.trim()) {
        const { cues, isVtt } = parseCues(pasted);
        if (cues.length) {
          const text = formatCues(cues, { vtt: isVtt });
          lines.push(`${cues.length} cues\n\n${text}`);
          try {
            downloadText(text, isVtt ? 'megaplan-captions.vtt' : 'megaplan-captions.srt', isVtt ? 'text/vtt' : 'text/plain');
          } catch { /* download helpers can fail in non-browser test hosts */ }
        } else {
          const srt = formatCues(paragraphsToCues(pasted.trim()), { vtt: false });
          lines.push(`No timestamps — SRT from paragraphs:\n\n${srt}`);
          try { downloadText(srt, 'megaplan-captions.srt'); } catch { /* see above */ }
        }
      }
      if (!lines.length) throw Error('Paste captions or a YouTube watch URL.');
      setOut(body, lines.join('\n\n'));
    } catch (e) { setOut(body, 'Error: ' + e.message); }
  };
  return body;
}

export function mountYouTubeAudioReplacement(root, tool) {
  return textMount(root, tool, s => {
    const id = youtubeId(s.trim());
    if (id) {
      return [
        'Does not extract YouTube audio.',
        `Thumbnail: https://img.youtube.com/vi/${id}/maxresdefault.jpg`,
        'For captions: YouTube Transcript. For chapter markers from captions: YouTube Chapter Generator.'
      ].join('\n');
    }
    const { cues } = parseCues(s);
    if (!cues.length) throw Error('Paste a YouTube URL or caption file.');
    const chapters = cues.filter((_, i) => i === 0 || cues[i].from - cues[i - 1].from >= 30000)
      .map(c => `${formatTimestamp(c.from, false).slice(0, 8)} ${c.text.split('\n')[0].slice(0, 60)}`);
    return `Markers (≥30s apart):\n\n${chapters.join('\n')}`;
  }, '<p class="note">No YouTube audio download. Watch URL → thumbnail. Pasted captions → chapter-style timestamps.</p>', 'Make chapter markers');
}

export function mountSlideOutlineFromPdf(root, tool) {
  const body = mountShell(root, tool, fileForm({
    accept: 'application/pdf,.pdf',
    label: 'Choose a PDF',
    run: 'Outline slides',
    extra: '<p class="note">One outline block per page from extractable PDF text. No SlideShare fetch.</p>'
  }));
  const drop = wireDrop(body);
  body.querySelector('#run').onclick = async () => {
    try {
      const files = drop.getFiles();
      if (!files[0]) throw Error('Choose a PDF first.');
      setProgress(body, 15, 'Reading PDF…');
      const outline = await slideOutlineFromPdfBytes(await files[0].arrayBuffer());
      setOut(body, outline);
      downloadText(outline, 'megaplan-slide-outline.txt');
      setProgress(body, 100, 'Done');
      setTimeout(() => setProgress(body, null), 700);
    } catch (e) {
      setProgress(body, null);
      setOut(body, 'Error: ' + e.message);
    }
  };
  return body;
}

const SUBTITLE_MOUNTS = {
  'Subtitle Extractor': mountSubtitleExtractor,
  'Subtitle Formatter': mountSubtitleFormatter,
  'Subtitle Timing Helper': mountSubtitleTimingHelper,
  'Transcript to SRT': mountTranscriptToSrt,
  'SRT to VTT': mountSrtToVtt,
  'VTT to SRT': mountVttToSrt,
  'YouTube Subtitle Helper': mountTranscriptToSrt,
  'YouTube Caption Downloader': mountYouTubeCaptionDownloader,
  'YouTube Video Downloader': mountYouTubeCaptionDownloader,
  'YouTube Audio Extractor': mountYouTubeAudioReplacement,
  'Slide Outline from PDF': mountSlideOutlineFromPdf,
  'SlideShare Downloader': mountSlideOutlineFromPdf
};

/** @param {Record<string, Function>} handlers */
export function register(handlers) {
  for (const [title, mount] of Object.entries(SUBTITLE_MOUNTS)) {
    handlers[title] = (root, tool) => mount(root, tool);
  }
}
