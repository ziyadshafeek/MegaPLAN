/**
 * YouTube Tools — Transcript, Caption Downloader, Playlist Lister, Chapters from Captions.
 * Hybrid: /api/youtube-transcript + /api/youtube-playlist, with local paste fallbacks.
 * Never downloads video or audio media. No API key.
 */
import { esc, downloadText, mountShell, setOut, toast } from './kit.js';

/** Client budget for /api/youtube-transcript — fail fast and point at paste. */
export const YT_CAPTION_FETCH_MS = 8000;

const PASTE_HINT = 'Paste SRT/VTT below (Convert pasted captions) — YouTube often blocks datacenter fetches.';

export async function fetchYoutubeTranscriptApi(payload, { timeoutMs = YT_CAPTION_FETCH_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch('/api/youtube-transcript', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const err = Error(j.error || 'Captions not found');
      err.pasteFallback = j.pasteFallback !== false;
      err.attempts = j.attempts;
      throw err;
    }
    return j;
  } catch (e) {
    if (e?.name === 'AbortError') {
      throw Error(`Caption fetch timed out after ${Math.round(timeoutMs / 1000)}s. ${PASTE_HINT}`);
    }
    if (e?.pasteFallback !== false && !/Paste SRT/i.test(e.message || '')) {
      e.message = `${e.message || 'Caption fetch failed'}\n\n${PASTE_HINT}`;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export function extractVideoId(input) {
  if (!input) return null;
  const s = String(input).trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.hostname.includes('youtu.be')) {
      const id = u.pathname.split('/').filter(Boolean)[0];
      if (id && /^[a-zA-Z0-9_-]{11}$/.test(id)) return id;
    }
    if (u.searchParams.get('v') && /^[a-zA-Z0-9_-]{11}$/.test(u.searchParams.get('v'))) {
      return u.searchParams.get('v');
    }
    const m = u.pathname.match(/\/(?:embed|v|shorts|live)\/([a-zA-Z0-9_-]{11})/);
    if (m) return m[1];
  } catch {}
  const m = s.match(/(?:v=|youtu\.be\/|\/embed\/|\/shorts\/|\/live\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();
}

function parseTimestamp(raw) {
  const s = String(raw).trim().replace(',', '.');
  const parts = s.split(':');
  if (parts.length === 3) {
    return parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60 + parseFloat(parts[2]);
  }
  if (parts.length === 2) {
    return parseInt(parts[0], 10) * 60 + parseFloat(parts[1]);
  }
  return parseFloat(s) || 0;
}

export function parseSrtLocal(text) {
  const blocks = String(text || '').replace(/\r/g, '').split(/\n\n+/);
  const segments = [];
  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    let idx = 0;
    if (/^\d+$/.test(lines[0])) idx = 1;
    const timeLine = lines[idx] || '';
    const m = timeLine.match(/([\d:,.]+)\s+-->\s+([\d:,.]+)/);
    if (!m) continue;
    const start = parseTimestamp(m[1]);
    const end = parseTimestamp(m[2]);
    const body = decodeEntities(lines.slice(idx + 1).join(' ').replace(/<[^>]+>/g, ''));
    if (body) segments.push({ start, duration: Math.max(0.1, end - start), text: body });
  }
  return segments;
}

export function parseVttLocal(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const segments = [];
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line === 'WEBVTT' || line.startsWith('NOTE') || /^\d+$/.test(line)) continue;
    const timeMatch = line.match(/([\d:.]+)\s+-->\s+([\d:.]+)/);
    if (timeMatch) {
      const start = parseTimestamp(timeMatch[1]);
      const end = parseTimestamp(timeMatch[2]);
      current = { start, duration: Math.max(0.1, end - start), text: '' };
      continue;
    }
    if (current) {
      const cleaned = decodeEntities(line.replace(/<[^>]+>/g, ''));
      current.text = current.text ? `${current.text} ${cleaned}` : cleaned;
      const next = lines[i + 1];
      if (!next || !next.trim() || /-->/.test(next) || /^\d+$/.test(next.trim())) {
        if (current.text) segments.push(current);
        current = null;
      }
    }
  }
  if (current?.text) segments.push(current);
  return segments;
}

/** Accept SRT, VTT, or timed lines like "0:12 Hello world". */
export function parsePastedCaptions(raw) {
  const text = String(raw || '').trim();
  if (!text) return [];
  if (/WEBVTT/i.test(text) || (text.includes('-->') && /\d:\d/.test(text) && text.includes('.'))) {
    const vtt = parseVttLocal(text);
    if (vtt.length) return vtt;
  }
  if (text.includes('-->')) {
    const srt = parseSrtLocal(text);
    if (srt.length) return srt;
  }
  const lines = text.split(/\n+/).map(l => l.trim()).filter(Boolean);
  const segments = [];
  for (const line of lines) {
    const m = line.match(/^\[?((?:\d+:)?\d{1,2}:\d{2}(?:[.,]\d+)?)\]?\s+[-–—:]?\s*(.+)$/);
    if (m) {
      segments.push({ start: parseTimestamp(m[1]), duration: 3, text: m[2].trim() });
    }
  }
  return segments;
}

function fmtSrtTime(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.floor((sec - Math.floor(sec)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function toSrtLocal(segments) {
  return (segments || []).map((seg, i) => {
    const start = fmtSrtTime(seg.start);
    const end = fmtSrtTime(seg.start + (seg.duration || 2));
    return `${i + 1}\n${start} --> ${end}\n${seg.text}\n`;
  }).join('\n');
}

export function toVttLocal(segments) {
  return 'WEBVTT\n\n' + (segments || []).map(seg => {
    const start = fmtSrtTime(seg.start).replace(',', '.');
    const end = fmtSrtTime(seg.start + (seg.duration || 2)).replace(',', '.');
    return `${start} --> ${end}\n${seg.text}\n`;
  }).join('\n');
}

export function parsePastedUrlList(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean);
  const videos = [];
  const seen = new Set();
  for (const line of lines) {
    if (/^videoId[,;\t ]/i.test(line) || /^#/.test(line)) continue;
    const id = extractVideoId(line) || extractVideoId(line.split(/[\s,]+/)[0]);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const urlMatch = line.match(/https?:\/\/\S+/);
    const title = line
      .replace(urlMatch?.[0] || '', '')
      .replace(id, '')
      .replace(/[,;\t]+/g, ' ')
      .trim();
    videos.push({
      videoId: id,
      title,
      url: urlMatch?.[0] || `https://www.youtube.com/watch?v=${id}`,
      thumbnail: `https://img.youtube.com/vi/${id}/mqdefault.jpg`,
      duration: '',
      uploader: ''
    });
  }
  return videos;
}

function buildExport(videos) {
  return {
    urls: videos.map(v => v.url).join('\n'),
    titles: videos.map(v => v.title || v.videoId).join('\n'),
    csv: 'videoId,title,url,duration\n' + videos.map(v =>
      `"${v.videoId}","${String(v.title || '').replace(/"/g, '""')}","${v.url}","${v.duration || ''}"`
    ).join('\n')
  };
}

function formatFromSegments(segments, fmt) {
  if (fmt === 'srt') return toSrtLocal(segments);
  if (fmt === 'vtt') return toVttLocal(segments);
  if (fmt === 'json') return JSON.stringify(segments, null, 2);
  return segments.map(s => s.text).join(' ');
}

function renderSegments(container, segments) {
  if (!container) return;
  container.hidden = false;
  container.innerHTML = segments.slice(0, 200).map(s => `
    <div class="yt-seg">
      <span class="muted yt-seg-time">${Math.floor(s.start / 60)}:${String(Math.floor(s.start % 60)).padStart(2, '0')}</span>
      <span>${esc(s.text)}</span>
    </div>
  `).join('') + (segments.length > 200
    ? `<div class="muted" style="padding:8px">… and ${segments.length - 200} more segments</div>`
    : '');
}

function extractiveSummary(text) {
  const sentences = String(text || '')
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(s => s.length > 40);
  const picks = sentences.filter((_, i) => i % Math.max(1, Math.floor(sentences.length / 8)) === 0).slice(0, 8);
  if (!picks.length) return 'Transcript too short to summarize.';
  return picks.map(s => `• ${s}`).join('\n');
}

export function mountYouTubeTranscript(root, tool) {
  root.innerHTML = '';
  const body = mountShell(root, tool, `
    <div class="field-row" style="margin-top:8px">
      <input id="yt-url" class="field" placeholder="YouTube URL or video ID" style="grid-column: span 2">
      <select id="yt-lang" class="sel">
        <option value="en" selected>English</option>
        <option value="hi">Hindi</option>
        <option value="es">Spanish</option>
        <option value="fr">French</option>
        <option value="de">German</option>
        <option value="ml">Malayalam</option>
        <option value="ta">Tamil</option>
      </select>
      <select id="yt-fmt" class="sel">
        <option value="text">Plain text</option>
        <option value="srt">SRT</option>
        <option value="vtt">VTT</option>
        <option value="json">JSON</option>
      </select>
    </div>
    <div class="button-row">
      <button class="btn primary" id="run">Get Transcript</button>
      <button class="btn secondary" id="copy">Copy</button>
      <button class="btn ghost" id="dl">Download</button>
      <button class="btn ghost" id="summarize">Summarize</button>
    </div>
    <details class="panel" style="margin-top:12px" id="yt-paste-panel">
      <summary>Paste captions</summary>
      <p class="note">Paste SRT, VTT, or timed lines from YouTube when the URL fetch fails.</p>
      <textarea id="yt-paste" class="input-area" placeholder="SRT, VTT, or 0:12 Hello world"></textarea>
      <div class="button-row">
        <button class="btn secondary" id="yt-paste-run">Convert pasted captions</button>
      </div>
    </details>
    <div id="yt-meta" class="note" style="margin-top:12px">Reads public captions. Does not download video or audio.</div>
    <pre id="tool-out" class="out" style="margin-top:12px;min-height:220px;max-height:50vh"></pre>
    <div id="yt-segments" class="panel yt-seg-list" hidden></div>
  `);

  const $ = id => body.querySelector('#' + id);
  let lastResult = null;

  function applyResult(j, fmt, sourceLabel) {
    lastResult = j;
    const out = fmt === 'srt' && j.srt ? j.srt
      : fmt === 'vtt' && j.vtt ? j.vtt
        : fmt === 'json' ? JSON.stringify(j.segments, null, 2)
          : (j.text || formatFromSegments(j.segments, 'text'));
    setOut(body, out);
    $('yt-meta').innerHTML = `
      <b>${esc(j.languageName || j.language || 'captions')}</b> · ${j.isAutoGenerated ? 'Auto' : 'Manual'} · ${j.count || j.segments.length} segments
      ${j.duration ? ` · ${Number(j.duration).toFixed(1)}s` : ''} · ${esc(sourceLabel || j.source || 'local')}
      ${j.videoId ? `<br><a href="https://www.youtube.com/watch?v=${esc(j.videoId)}" target="_blank" rel="noopener">youtube.com/watch?v=${esc(j.videoId)}</a>` : ''}
    `;
    renderSegments($('yt-segments'), j.segments);
  }

  $('run').onclick = async () => {
    const input = $('yt-url').value.trim();
    if (!input) return setOut(body, 'Paste a YouTube URL first.');
    const lang = $('yt-lang').value;
    const fmt = $('yt-fmt').value;
    const vid = extractVideoId(input);
    if (!vid) return setOut(body, 'Invalid YouTube URL or ID.');

    setOut(body, `Fetching transcript for ${vid} (${lang})… (max ${YT_CAPTION_FETCH_MS / 1000}s)`);
    $('yt-meta').textContent = `Fetching captions… (fails fast after ${YT_CAPTION_FETCH_MS / 1000}s)`;

    try {
      const j = await fetchYoutubeTranscriptApi({ videoId: vid, lang, format: fmt });
      applyResult(j, fmt, j.source);
    } catch (e) {
      $('yt-paste-panel').open = true;
      setOut(body, e.message);
      $('yt-meta').textContent = 'URL fetch failed or timed out. Use Paste captions below.';
    }
  };

  $('yt-paste-run').onclick = () => {
    const segments = parsePastedCaptions($('yt-paste').value);
    if (!segments.length) {
      return setOut(body, 'Paste SRT, VTT, or timed lines first.');
    }
    const fmt = $('yt-fmt').value;
    const vid = extractVideoId($('yt-url').value.trim()) || 'pasted';
    const j = {
      ok: true,
      videoId: vid === 'pasted' ? null : vid,
      language: 'paste',
      languageName: 'Pasted captions',
      isAutoGenerated: false,
      segments,
      text: segments.map(s => s.text).join(' '),
      srt: toSrtLocal(segments),
      vtt: toVttLocal(segments),
      source: 'paste',
      count: segments.length,
      duration: segments.length ? segments[segments.length - 1].start + segments[segments.length - 1].duration : 0
    };
    applyResult(j, fmt, 'paste');
    toast('Converted');
  };

  $('copy').onclick = async () => {
    const txt = body.querySelector('#tool-out').textContent;
    if (!txt) return toast('Nothing to copy');
    await navigator.clipboard.writeText(txt);
    toast('Copied');
  };

  $('dl').onclick = () => {
    if (!lastResult) return toast('Get a transcript first');
    const fmt = $('yt-fmt').value;
    const ext = fmt === 'srt' ? 'srt' : fmt === 'vtt' ? 'vtt' : fmt === 'json' ? 'json' : 'txt';
    const content = body.querySelector('#tool-out').textContent;
    const id = lastResult.videoId || 'captions';
    downloadText(content, `megaplan-youtube-${id}.${ext}`, fmt === 'json' ? 'application/json' : 'text/plain');
  };

  $('summarize').onclick = async () => {
    if (!lastResult) return toast('Get transcript first');
    const text = String(lastResult.text || '').slice(0, 15000);
    if (!text) return toast('No transcript text');
    setOut(body, 'Summarizing…');
    try {
      const r = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: 'summarize',
          text,
          extra: 'Summarize this YouTube transcript in bullet points and key takeaways.'
        })
      });
      const j = await r.json();
      if (!r.ok) throw Error(j.error || 'Writing assistant unavailable');
      setOut(body, `--- SUMMARY ---\n${j.result || j.text || JSON.stringify(j)}\n\n--- TRANSCRIPT (excerpt) ---\n${text.slice(0, 2500)}`);
    } catch (e) {
      setOut(body, `--- LOCAL SUMMARY ---\n${extractiveSummary(text)}\n\n(Writing assistant unavailable: ${e.message})\n\n--- TRANSCRIPT (excerpt) ---\n${text.slice(0, 2500)}`);
    }
  };
}

export function mountYouTubeCaptionDownloader(root, tool) {
  root.innerHTML = '';
  const body = mountShell(root, tool, `
    <p class="lede">Fetch captions and save them as SRT or VTT. Not the video file.</p>
    <div class="field-row" style="margin-top:8px">
      <input id="cap-url" class="field" placeholder="YouTube URL or video ID" style="grid-column: span 2">
      <select id="cap-lang" class="sel">
        <option value="en" selected>English</option>
        <option value="hi">Hindi</option>
        <option value="es">Spanish</option>
        <option value="fr">French</option>
        <option value="de">German</option>
        <option value="ml">Malayalam</option>
        <option value="ta">Tamil</option>
      </select>
      <select id="cap-fmt" class="sel">
        <option value="srt" selected>SRT</option>
        <option value="vtt">VTT</option>
      </select>
    </div>
    <div class="button-row">
      <button class="btn primary" id="run">Get captions</button>
      <button class="btn secondary" id="copy">Copy</button>
      <button class="btn ghost" id="dl">Save file</button>
    </div>
    <details class="panel" style="margin-top:12px" id="cap-paste-panel">
      <summary>Paste captions</summary>
      <p class="note">Paste SRT or VTT here if the URL fetch fails.</p>
      <textarea id="cap-paste" class="input-area" placeholder="SRT or VTT"></textarea>
      <div class="button-row">
        <button class="btn secondary" id="cap-paste-run">Convert pasted captions</button>
      </div>
    </details>
    <div id="cap-meta" class="note" style="margin-top:12px">Captions only. No video or audio download.</div>
    <pre id="tool-out" class="out" style="margin-top:12px;min-height:220px;max-height:50vh"></pre>
  `);

  const $ = id => body.querySelector('#' + id);
  let lastText = '';
  let lastId = 'captions';
  let lastFmt = 'srt';

  function setCaptionOut(text, meta, id, fmt) {
    lastText = text;
    lastId = id || 'captions';
    lastFmt = fmt;
    setOut(body, text);
    $('cap-meta').innerHTML = meta;
  }

  $('run').onclick = async () => {
    const input = $('cap-url').value.trim();
    const lang = $('cap-lang').value;
    const fmt = $('cap-fmt').value;
    const vid = extractVideoId(input);
    if (!vid) return setOut(body, 'Paste a valid YouTube URL or ID.');
    setOut(body, `Fetching ${fmt.toUpperCase()} captions for ${vid}… (max ${YT_CAPTION_FETCH_MS / 1000}s)`);
    try {
      const j = await fetchYoutubeTranscriptApi({ videoId: vid, lang, format: fmt });
      const text = fmt === 'vtt' ? (j.vtt || toVttLocal(j.segments)) : (j.srt || toSrtLocal(j.segments));
      setCaptionOut(
        text,
        `<b>${esc(j.languageName || lang)}</b> · ${j.count} cues · ${esc(j.source)}`,
        j.videoId,
        fmt
      );
    } catch (e) {
      $('cap-paste-panel').open = true;
      setOut(body, `${e.message}\n\nThen convert pasted captions to ${fmt.toUpperCase()}.`);
    }
  };

  $('cap-paste-run').onclick = () => {
    const segments = parsePastedCaptions($('cap-paste').value);
    if (!segments.length) return setOut(body, 'Paste SRT or VTT first.');
    const fmt = $('cap-fmt').value;
    const text = fmt === 'vtt' ? toVttLocal(segments) : toSrtLocal(segments);
    const vid = extractVideoId($('cap-url').value.trim()) || 'pasted';
    setCaptionOut(text, `Pasted · ${segments.length} cues`, vid, fmt);
    toast('Converted');
  };

  $('copy').onclick = async () => {
    if (!lastText) return toast('Nothing to copy');
    await navigator.clipboard.writeText(lastText);
    toast('Copied');
  };

  $('dl').onclick = () => {
    if (!lastText) return toast('Get captions first');
    downloadText(lastText, `megaplan-captions-${lastId}.${lastFmt}`, 'text/plain');
  };
}

export function mountYouTubePlaylist(root, tool) {
  const body = mountShell(root, tool, `
    <div class="field-row" style="margin-top:8px">
      <input id="pl-url" class="field" placeholder="YouTube playlist URL (list=PL…)" style="grid-column: span 2">
      <button class="btn primary" id="run" style="grid-column: span 1">Extract</button>
    </div>
    <div class="button-row">
      <button class="btn secondary" id="copy-urls">Copy all URLs</button>
      <button class="btn secondary" id="copy-titles">Copy titles</button>
      <button class="btn ghost" id="dl-csv">Download CSV</button>
      <button class="btn ghost" id="dl-txt">Download TXT</button>
    </div>
    <details class="panel" style="margin-top:12px" id="pl-paste-panel">
      <summary>Paste URL list</summary>
      <p class="note">One watch URL or video ID per line if the playlist URL fails.</p>
      <textarea id="pl-paste" class="input-area" placeholder="https://www.youtube.com/watch?v=…&#10;https://youtu.be/…"></textarea>
      <div class="button-row">
        <button class="btn secondary" id="pl-paste-run">Use pasted URLs</button>
      </div>
    </details>
    <div id="pl-meta" class="note" style="margin-top:12px">Lists videos from a public playlist. Up to 200 rows.</div>
    <div id="pl-list" class="panel" style="margin-top:12px;max-height:60vh;overflow:auto"></div>
    <pre id="tool-out" class="out hidden"></pre>
  `);

  const $ = id => body.querySelector('#' + id);
  let lastResult = null;

  function renderPlaylist(j) {
    lastResult = j;
    $('pl-meta').innerHTML = `
      <b>${esc(j.title || 'Playlist')}</b> · ${j.returned}/${j.videoCount} videos · ${esc(j.source)}
      ${j.uploader ? ` · ${esc(j.uploader)}` : ''}
      <br>${esc(j.playlistId)}
    `;
    $('pl-list').innerHTML = j.videos.map((v, i) => `
      <div class="yt-pl-row">
        <img src="${esc(v.thumbnail)}" alt="" width="56" height="42" loading="lazy">
        <div class="yt-pl-meta">
          <div class="yt-pl-title">${esc(v.title || v.videoId || 'Video')}</div>
          <div class="muted">${esc(v.uploader || '')}${v.duration ? ' · ' + esc(String(v.duration)) : ''}</div>
          <div class="muted yt-pl-url">${esc(v.url)}</div>
        </div>
        <div class="button-row">
          <button class="btn ghost" data-copy="${i}">Copy URL</button>
          <a class="btn secondary" href="${esc(v.url)}" target="_blank" rel="noopener">Open</a>
        </div>
      </div>
    `).join('');
    $('pl-list').querySelectorAll('[data-copy]').forEach(btn => {
      btn.onclick = async () => {
        const v = j.videos[Number(btn.dataset.copy)];
        await navigator.clipboard.writeText(v.url);
        toast('Copied ' + String(v.title || v.videoId).slice(0, 30));
      };
    });
  }

  $('run').onclick = async () => {
    const input = $('pl-url').value.trim();
    if (!input) return toast('Paste playlist URL');
    setOut(body, '');
    $('pl-meta').textContent = 'Extracting playlist…';
    $('pl-list').innerHTML = '<div class="muted" style="padding:20px;text-align:center">Loading…</div>';

    try {
      const r = await fetch('/api/youtube-playlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: input })
      });
      const j = await r.json();
      if (!r.ok) throw Error(j.error || 'Failed');
      renderPlaylist(j);
    } catch (e) {
      $('pl-paste-panel').open = true;
      $('pl-meta').textContent = e.message;
      $('pl-list').innerHTML = `<div class="note" style="padding:16px">${esc(e.message)}<br><br>Paste a URL list below to build CSV.</div>`;
    }
  };

  $('pl-paste-run').onclick = () => {
    const videos = parsePastedUrlList($('pl-paste').value);
    if (!videos.length) {
      $('pl-meta').textContent = 'Paste one URL or video ID per line.';
      return;
    }
    const limited = videos.slice(0, 200);
    renderPlaylist({
      ok: true,
      playlistId: 'pasted-list',
      title: 'Pasted URL list',
      uploader: null,
      videoCount: limited.length,
      returned: limited.length,
      videos: limited,
      source: 'paste',
      export: buildExport(limited)
    });
    toast('List ready');
  };

  $('copy-urls').onclick = async () => {
    if (!lastResult) return toast('Extract first');
    await navigator.clipboard.writeText(lastResult.export.urls);
    toast('Copied ' + lastResult.returned + ' URLs');
  };
  $('copy-titles').onclick = async () => {
    if (!lastResult) return toast('Extract first');
    await navigator.clipboard.writeText(lastResult.export.titles);
    toast('Copied titles');
  };
  $('dl-csv').onclick = () => {
    if (!lastResult) return toast('Extract first');
    downloadText(lastResult.export.csv, `megaplan-playlist-${lastResult.playlistId}.csv`, 'text/csv');
  };
  $('dl-txt').onclick = () => {
    if (!lastResult) return toast('Extract first');
    downloadText(lastResult.export.urls, `megaplan-playlist-${lastResult.playlistId}.txt`, 'text/plain');
  };
}

function generateChaptersFromSegments(segments, intervalMin) {
  const intervalSec = Math.max(1, Number(intervalMin) || 5) * 60;
  const chapters = [];
  let current = [];
  let currentStart = 0;

  for (const seg of segments) {
    if (seg.start - currentStart >= intervalSec && current.length) {
      const text = current.map(s => s.text).join(' ');
      const title = text.split(/\s+/).slice(0, 6).join(' ') + (text.split(/\s+/).length > 6 ? '…' : '');
      chapters.push({ start: currentStart, title });
      current = [];
      currentStart = seg.start;
    }
    current.push(seg);
  }
  if (current.length) {
    const text = current.map(s => s.text).join(' ');
    const title = text.split(/\s+/).slice(0, 6).join(' ') + (text.split(/\s+/).length > 6 ? '…' : '');
    chapters.push({ start: currentStart, title });
  }
  return chapters;
}

function formatChapters(chapters, style) {
  if (style === 'md') {
    return chapters.map(c => `- [${Math.floor(c.start / 60)}:${String(Math.floor(c.start % 60)).padStart(2, '0')}] ${c.title}`).join('\n');
  }
  if (style === 'srt') {
    return chapters.map((c, i) => {
      const start = fmtSrtTime(c.start);
      const end = fmtSrtTime(c.start + 30);
      return `${i + 1}\n${start} --> ${end}\n${c.title}\n`;
    }).join('\n');
  }
  return chapters.map(c => {
    const m = Math.floor(c.start / 60);
    const s = String(Math.floor(c.start % 60)).padStart(2, '0');
    return `${m}:${s} ${c.title}`;
  }).join('\n');
}

export function mountYouTubeChapter(root, tool) {
  const body = mountShell(root, tool, `
    <p class="lede">Make chapter timestamps from captions for a YouTube description.</p>
    <textarea id="chap-in" class="input-area" placeholder="Transcript, SRT/VTT, or YouTube URL"></textarea>
    <div class="field-row" style="margin-top:8px">
      <input id="chap-interval" class="num" type="number" min="1" value="5" placeholder="Minutes per chapter">
      <select id="chap-style" class="sel">
        <option value="youtube">0:00 Title</option>
        <option value="md">Markdown</option>
        <option value="srt">SRT</option>
      </select>
    </div>
    <div class="button-row">
      <button class="btn primary" id="run">Make chapters</button>
      <button class="btn secondary" id="from-url">From URL</button>
      <button class="btn ghost" id="copy">Copy</button>
      <button class="btn ghost" id="dl">Download</button>
    </div>
    <div class="note" style="margin-top:12px">Uses captions or pasted timed text. No audio download.</div>
    <pre id="tool-out" class="out" style="margin-top:12px;min-height:180px"></pre>
  `);

  const $ = id => body.querySelector('#' + id);

  $('run').onclick = async () => {
    const input = $('chap-in').value.trim();
    if (!input) return setOut(body, 'Paste captions, transcript, or a URL.');
    const interval = Number($('chap-interval').value) || 5;
    const style = $('chap-style').value;

    const pasted = parsePastedCaptions(input);
    if (pasted.length) {
      const chapters = generateChaptersFromSegments(pasted, interval);
      return setOut(body, formatChapters(chapters, style));
    }

    const vid = extractVideoId(input);
    if (vid && !input.includes('\n') && input.length < 200) {
      $('from-url').click();
      return;
    }

    const sentences = input.split(/[.!?]+/).filter(s => s.trim().length > 20);
    const chapters = [];
    let currentWords = 0;
    let currentText = '';
    let startTime = 0;
    const avgWpm = 150;
    const wordsPerChapter = 150;

    for (const sent of sentences) {
      const w = sent.trim().split(/\s+/).length;
      currentWords += w;
      currentText += sent + '. ';
      if (currentWords >= wordsPerChapter) {
        chapters.push({
          start: startTime,
          title: currentText.split(/\s+/).slice(0, 7).join(' ') + '…'
        });
        startTime += (currentWords / avgWpm) * 60;
        currentWords = 0;
        currentText = '';
      }
    }
    if (currentText) {
      chapters.push({
        start: startTime,
        title: currentText.split(/\s+/).slice(0, 7).join(' ') + '…'
      });
    }

    setOut(body, formatChapters(chapters, style) || 'No chapters. Paste SRT/VTT or a YouTube URL.');
  };

  $('from-url').onclick = async () => {
    const input = $('chap-in').value.trim();
    const vid = extractVideoId(input);
    if (!vid) return setOut(body, 'Paste a YouTube URL first.');

    setOut(body, `Fetching captions… (max ${YT_CAPTION_FETCH_MS / 1000}s)`);
    try {
      const j = await fetchYoutubeTranscriptApi({ videoId: vid, lang: 'en', format: 'json' });

      const interval = Number($('chap-interval').value) || 5;
      const style = $('chap-style').value;
      const chapters = generateChaptersFromSegments(j.segments, interval);
      setOut(body, `https://youtube.com/watch?v=${vid}\n\n${formatChapters(chapters, style)}\n\n---\n${j.count} caption segments`);
    } catch (e) {
      setOut(body, `${e.message}\n\nPaste SRT/VTT in the box and click Make chapters.`);
    }
  };

  $('copy').onclick = async () => {
    const txt = body.querySelector('#tool-out').textContent;
    if (!txt) return toast('Nothing to copy');
    await navigator.clipboard.writeText(txt);
    toast('Copied');
  };

  $('dl').onclick = () => {
    const txt = body.querySelector('#tool-out').textContent;
    if (!txt) return toast('Make chapters first');
    const style = $('chap-style').value;
    const ext = style === 'srt' ? 'srt' : style === 'md' ? 'md' : 'txt';
    downloadText(txt, `megaplan-chapters.${ext}`, 'text/plain');
  };
}

/** WS-INT imports this to wire handlers without editing this file later. */
export function register(handlers) {
  if (!handlers || typeof handlers !== 'object') throw Error('register(handlers) needs an object');
  handlers['YouTube Transcript'] = (root, tool) => mountYouTubeTranscript(root, tool);
  handlers['YouTube Playlist Lister'] = (root, tool) => mountYouTubePlaylist(root, tool);
  handlers['YouTube Chapter Generator'] = (root, tool) => mountYouTubeChapter(root, tool);
  handlers['YouTube Caption Downloader'] = (root, tool) => mountYouTubeCaptionDownloader(root, tool);
  handlers['YouTube Chapters from Captions'] = (root, tool) => mountYouTubeChapter(root, tool);
  return handlers;
}

// Minimal layout helpers used by playlist/segment lists (design tokens via existing classes).
if (
  typeof document !== 'undefined'
  && typeof document.createElement === 'function'
  && document.head
  && !document.getElementById('mp-yt-tools-style')
) {
  const style = document.createElement('style');
  style.id = 'mp-yt-tools-style';
  style.textContent = `
    .yt-seg { display:flex; gap:8px; padding:6px 8px; border-bottom:1px solid var(--line, #2a332e); }
    .yt-seg-time { min-width:54px; font-size:11px; }
    .yt-seg-list { margin-top:12px; max-height:260px; overflow:auto; padding:0; }
    .yt-pl-row { display:grid; grid-template-columns:56px 1fr auto; gap:10px; padding:8px 10px; border-bottom:1px solid var(--line, #2a332e); align-items:center; }
    .yt-pl-row img { width:56px; height:42px; object-fit:cover; border-radius:6px; background:var(--paper, #f3efe6); }
    .yt-pl-title { font-size:13px; font-weight:650; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .yt-pl-url { font-size:11px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .yt-pl-meta { min-width:0; }
    @media (max-width:840px) {
      .yt-pl-row { grid-template-columns:56px 1fr; }
      .yt-pl-row .button-row { grid-column: 1 / -1; }
    }
  `;
  document.head.appendChild(style);
}
