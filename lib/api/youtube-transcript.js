/**
 * YouTube Transcript API — captions for public videos that expose them.
 * Keyless. Prefer YouTube timedtext / Innertube, then Piped + Invidious.
 * Never fetches video/audio media bytes.
 *
 * POST /api/youtube-transcript
 * Body: { url or videoId, lang?: 'en', format?: 'text'|'json'|'srt'|'vtt' }
 */

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return {};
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
    if (u.searchParams.get('v')) {
      const v = u.searchParams.get('v');
      if (/^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
    }
    const m = u.pathname.match(/\/(?:embed|v|shorts|live)\/([a-zA-Z0-9_-]{11})/);
    if (m) return m[1];
  } catch {}
  const m = s.match(/(?:v=|youtu\.be\/|\/embed\/|\/shorts\/|\/live\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
};

/** Default per-request timeout (overall fetchTranscript budget is tighter). */
export const YT_FETCH_DEFAULT_MS = 4000;
/** Overall budget for one transcript lookup before failing to paste fallback. */
export const YT_TRANSCRIPT_BUDGET_MS = 7000;

export async function fetchWithTimeout(url, opts = {}, timeout = YT_FETCH_DEFAULT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(url, {
      ...opts,
      signal: controller.signal,
      headers: {
        ...BROWSER_HEADERS,
        ...(opts.headers || {})
      }
    });
  } finally {
    clearTimeout(timer);
  }
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#039;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\\n/g, '\n')
    .trim();
}

export function parseJson3(jsonStr) {
  try {
    const data = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
    const events = data.events || [];
    const segments = [];
    for (const ev of events) {
      if (!ev.segs) continue;
      const tStart = (ev.tStartMs || 0) / 1000;
      const dDuration = (ev.dDurationMs || 0) / 1000;
      const text = decodeEntities(ev.segs.map(s => s.utf8 || '').join(''));
      if (!text || text === '\n') continue;
      segments.push({ start: tStart, duration: dDuration || 2, text });
    }
    return segments;
  } catch {
    return null;
  }
}

export function parseXmlTranscript(xml) {
  const segs = [];
  const re = /<text([^>]*)>([\s\S]*?)<\/text>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1];
    const startMatch = attrs.match(/start="([^"]+)"/);
    const durMatch = attrs.match(/dur="([^"]+)"/);
    if (!startMatch) continue;
    const start = parseFloat(startMatch[1]);
    const dur = durMatch ? parseFloat(durMatch[1]) : 2;
    let text = decodeEntities(m[2].replace(/<[^>]+>/g, ''));
    if (text) segs.push({ start, duration: dur, text });
  }
  return segs;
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

export function parseVtt(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const segments = [];
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line === 'WEBVTT' || line.startsWith('NOTE') || line.startsWith('STYLE') || /^\d+$/.test(line)) continue;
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

export function parseSrt(text) {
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
    const cue = lines.slice(idx + 1).join(' ').replace(/<[^>]+>/g, '');
    const body = decodeEntities(cue);
    if (body) segments.push({ start, duration: Math.max(0.1, end - start), text: body });
  }
  return segments;
}

export function segmentsFromCaptionPayload(payload) {
  if (!payload) return [];
  const text = String(payload).trim();
  if (!text) return [];
  if (text.startsWith('{')) {
    const json3 = parseJson3(text);
    if (json3?.length) return json3;
  }
  if (text.includes('<text')) {
    const xml = parseXmlTranscript(text);
    if (xml.length) return xml;
  }
  if (/WEBVTT/i.test(text) || (text.includes('-->') && text.includes('.'))) {
    const vtt = parseVtt(text);
    if (vtt.length) return vtt;
  }
  if (text.includes('-->')) {
    const srt = parseSrt(text);
    if (srt.length) return srt;
  }
  return [];
}

function fmtSrtTime(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.floor((sec - Math.floor(sec)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function fmtVttTime(sec) {
  return fmtSrtTime(sec).replace(',', '.');
}

export function toSrt(segments) {
  return (segments || []).map((seg, i) => {
    const start = fmtSrtTime(seg.start);
    const end = fmtSrtTime(seg.start + (seg.duration || 2));
    return `${i + 1}\n${start} --> ${end}\n${seg.text}\n`;
  }).join('\n');
}

export function toVtt(segments) {
  let vtt = 'WEBVTT\n\n';
  vtt += (segments || []).map(seg => {
    const start = fmtVttTime(seg.start);
    const end = fmtVttTime(seg.start + (seg.duration || 2));
    return `${start} --> ${end}\n${seg.text}\n`;
  }).join('\n');
  return vtt;
}

function tracksFromPlayerResponse(playerResponse) {
  return playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
}

async function getCaptionTracksFromWatch(videoId) {
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}&hl=en`;
  try {
    const r = await fetchWithTimeout(watchUrl, {
      headers: {
        ...BROWSER_HEADERS,
        Referer: 'https://www.youtube.com/',
        Cookie: 'CONSENT=YES+1'
      }
    });
    const html = await r.text();
    let captionTracks = [];
    let playerResponse = null;

    const m1 = html.match(/ytInitialPlayerResponse\s*=\s*(\{.+?\});/s);
    if (m1) {
      try {
        playerResponse = JSON.parse(m1[1]);
        captionTracks = tracksFromPlayerResponse(playerResponse);
      } catch {}
    }

    if (!captionTracks.length) {
      const m2 = html.match(/"captionTracks"\s*:\s*(\[.*?\])/s);
      if (m2) {
        try { captionTracks = JSON.parse(m2[1]); } catch {}
      }
    }

    if (!captionTracks.length) {
      const baseUrlMatches = [...html.matchAll(/"baseUrl"\s*:\s*"(https:\/\/www\.youtube\.com\/api\/timedtext[^"]+)"/g)];
      if (baseUrlMatches.length) {
        captionTracks = baseUrlMatches.map(match => {
          const url = JSON.parse(`"${match[1]}"`);
          return {
            baseUrl: url,
            languageCode: 'en',
            name: { simpleText: 'English' },
            vssId: '.en'
          };
        });
      }
    }

    return { captionTracks: captionTracks || [], playerResponse, blocked: /consent|sign in to confirm|bot|captcha/i.test(html) && !captionTracks.length };
  } catch (e) {
    return { captionTracks: [], error: e.message };
  }
}

async function getCaptionTracksFromInnertube(videoId) {
  const clients = [
    { clientName: 'ANDROID', clientVersion: '20.10.38' },
    { clientName: 'WEB', clientVersion: '2.20240418.01.00' }
  ];
  for (const client of clients) {
    try {
      const r = await fetchWithTimeout('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...BROWSER_HEADERS,
          Origin: 'https://www.youtube.com',
          Referer: `https://www.youtube.com/watch?v=${videoId}`
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: client.clientName,
              clientVersion: client.clientVersion,
              hl: 'en',
              gl: 'US'
            }
          },
          videoId,
          contentCheckOk: true,
          racyCheckOk: true
        })
      }, 3500);
      if (!r.ok) continue;
      const data = await r.json();
      const captionTracks = tracksFromPlayerResponse(data);
      if (captionTracks?.length) return { captionTracks, playerResponse: data, source: `innertube-${client.clientName}` };
    } catch {}
  }
  return { captionTracks: [] };
}

async function fetchTranscriptFromTrack(track, lang) {
  let url = track.baseUrl;
  if (!url.includes('fmt=')) url += (url.includes('?') ? '&' : '?') + 'fmt=json3';
  if (lang && track.languageCode && track.languageCode !== lang && !url.includes('tlang=')) {
    url += `&tlang=${lang}`;
  }
  const r = await fetchWithTimeout(url, {
    headers: {
      ...BROWSER_HEADERS,
      Accept: '*/*',
      Referer: 'https://www.youtube.com/'
    }
  });
  if (!r.ok) throw Error(`Transcript fetch failed ${r.status}`);
  const text = await r.text();
  return { url, text, status: r.status };
}

const PIPED_INSTANCES = [
  'https://pipedapi.kavin.rocks',
  'https://api.piped.private.coffee',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.leptos.xyz',
  'https://pipedapi.nosebs.ru',
  'https://pipedapi.darkness.services'
];

const INVIDIOUS_INSTANCES = [
  'https://yewtu.be',
  'https://inv.nadeko.net',
  'https://invidious.nerdvpn.de',
  'https://vid.puffyan.us'
];

async function tryPipedFallback(videoId, lang = 'en', budgetMs = 4000) {
  const started = Date.now();
  for (const base of PIPED_INSTANCES.slice(0, 3)) {
    if (Date.now() - started >= budgetMs) break;
    try {
      const slice = Math.min(2500, Math.max(600, budgetMs - (Date.now() - started)));
      const r = await fetchWithTimeout(`${base}/streams/${videoId}`, {}, slice);
      if (!r.ok) continue;
      const data = await r.json();
      const subs = data.subtitles || [];
      if (!subs.length) continue;
      let track = subs.find(s => s.code === lang)
        || subs.find(s => String(s.code || '').startsWith(lang))
        || subs.find(s => s.code === 'en')
        || subs[0];
      if (!track?.url) continue;
      const tr = await fetchWithTimeout(track.url, {}, Math.min(2500, Math.max(600, budgetMs - (Date.now() - started))));
      if (!tr.ok) continue;
      const text = await tr.text();
      const segments = segmentsFromCaptionPayload(text);
      if (segments.length) {
        return {
          segments,
          source: 'piped',
          instance: base,
          languageCode: track.code || lang,
          languageName: track.name || track.code || lang,
          isAutoGenerated: Boolean(track.autoGenerated)
        };
      }
    } catch {}
  }
  return null;
}

async function tryInvidiousFallback(videoId, lang = 'en', budgetMs = 4000) {
  const started = Date.now();
  for (const base of INVIDIOUS_INSTANCES.slice(0, 2)) {
    if (Date.now() - started >= budgetMs) break;
    try {
      const slice = Math.min(2500, Math.max(600, budgetMs - (Date.now() - started)));
      const r = await fetchWithTimeout(`${base}/api/v1/captions/${videoId}`, {}, slice);
      if (!r.ok) continue;
      const data = await r.json();
      const captions = Array.isArray(data) ? data : (data.captions || []);
      if (!captions.length) continue;
      let track = captions.find(c => c.language_code === lang || c.label?.toLowerCase().startsWith(lang))
        || captions.find(c => c.language_code === 'en')
        || captions[0];
      if (!track) continue;
      const url = track.url?.startsWith('http') ? track.url : `${base}${track.url || ''}`;
      if (!url) continue;
      const tr = await fetchWithTimeout(url.includes('?') ? `${url}&fmt=vtt` : `${url}?fmt=vtt`, {}, Math.min(2500, Math.max(600, budgetMs - (Date.now() - started))));
      if (!tr.ok) continue;
      const text = await tr.text();
      const segments = segmentsFromCaptionPayload(text);
      if (segments.length) {
        return {
          segments,
          source: 'invidious',
          instance: base,
          languageCode: track.language_code || lang,
          languageName: track.label || track.language_code || lang,
          isAutoGenerated: Boolean(track.auto_generated || track.autoGenerated)
        };
      }
    } catch {}
  }
  return null;
}

async function tryDirectTimedtext(videoId, lang, budgetMs = 3000) {
  const urlsToTry = [
    `https://www.youtube.com/api/timedtext?v=${videoId}&lang=${lang}&fmt=json3`,
    `https://www.youtube.com/api/timedtext?v=${videoId}&lang=en&fmt=json3`,
    `https://www.youtube.com/api/timedtext?v=${videoId}&lang=${lang}&kind=asr&fmt=json3`,
    `https://www.youtube.com/api/timedtext?v=${videoId}&lang=en&kind=asr&fmt=json3`
  ];
  const started = Date.now();
  for (const u of urlsToTry) {
    if (Date.now() - started >= budgetMs) break;
    try {
      const r = await fetchWithTimeout(u, {
        headers: { ...BROWSER_HEADERS, Referer: `https://www.youtube.com/watch?v=${videoId}` }
      }, Math.min(2500, Math.max(600, budgetMs - (Date.now() - started))));
      if (!r.ok) continue;
      const txt = await r.text();
      const parsed = segmentsFromCaptionPayload(txt);
      if (parsed.length) return parsed;
    } catch {}
  }
  return null;
}

function pickTrack(captionTracks, lang) {
  return captionTracks.find(t => t.languageCode === lang)
    || captionTracks.find(t => t.languageCode && t.languageCode.startsWith(lang))
    || captionTracks.find(t => t.languageCode === 'en')
    || captionTracks[0];
}

export async function fetchTranscript(videoId, lang = 'en', { budgetMs = YT_TRANSCRIPT_BUDGET_MS } = {}) {
  let captionTracks = [];
  let usedTrack = null;
  let transcriptSource = 'youtube';
  let segments = null;
  let attempts = [];
  const started = Date.now();
  const remaining = () => Math.max(400, budgetMs - (Date.now() - started));
  const timedOut = () => Date.now() - started >= budgetMs;

  const watch = await getCaptionTracksFromWatch(videoId);
  captionTracks = watch.captionTracks || [];
  attempts.push({ step: 'watch', tracks: captionTracks.length, blocked: Boolean(watch.blocked), error: watch.error || null, ms: Date.now() - started });

  if (!captionTracks.length && !timedOut()) {
    const inner = await getCaptionTracksFromInnertube(videoId);
    captionTracks = inner.captionTracks || [];
    attempts.push({ step: 'innertube', tracks: captionTracks.length, source: inner.source || null, ms: Date.now() - started });
  }

  if (captionTracks.length && !timedOut()) {
    const track = pickTrack(captionTracks, lang);
    if (track) {
      usedTrack = track;
      try {
        const { text } = await fetchTranscriptFromTrack(track, lang);
        const parsed = segmentsFromCaptionPayload(text);
        if (parsed.length) {
          segments = parsed;
          transcriptSource = 'youtube';
        }
      } catch (e) {
        attempts.push({ step: 'track-fetch', error: e.message });
        if (!timedOut()) {
          try {
            const altUrl = track.baseUrl.includes('fmt=')
              ? track.baseUrl.replace(/([?&])fmt=[^&]+/, '$1').replace(/[?&]$/, '')
              : track.baseUrl;
            const r = await fetchWithTimeout(altUrl, {}, Math.min(3000, remaining()));
            const txt = await r.text();
            const parsed = segmentsFromCaptionPayload(txt);
            if (parsed.length) {
              segments = parsed;
              transcriptSource = 'youtube';
            }
          } catch {}
        }
      }
    }
  }

  if (!segments?.length && !timedOut()) {
    const piped = await tryPipedFallback(videoId, lang, remaining());
    if (piped?.segments?.length) {
      segments = piped.segments;
      transcriptSource = piped.source;
      usedTrack = {
        languageCode: piped.languageCode,
        name: { simpleText: piped.languageName },
        kind: piped.isAutoGenerated ? 'asr' : undefined,
        vssId: piped.isAutoGenerated ? 'a.en' : '.en'
      };
      attempts.push({ step: 'piped', ok: true, instance: piped.instance });
    } else {
      attempts.push({ step: 'piped', ok: false, skipped: timedOut() });
    }
  }

  if (!segments?.length && !timedOut()) {
    const inv = await tryInvidiousFallback(videoId, lang, remaining());
    if (inv?.segments?.length) {
      segments = inv.segments;
      transcriptSource = inv.source;
      usedTrack = {
        languageCode: inv.languageCode,
        name: { simpleText: inv.languageName },
        kind: inv.isAutoGenerated ? 'asr' : undefined
      };
      attempts.push({ step: 'invidious', ok: true, instance: inv.instance });
    } else {
      attempts.push({ step: 'invidious', ok: false, skipped: timedOut() });
    }
  }

  if (!segments?.length && !timedOut()) {
    const direct = await tryDirectTimedtext(videoId, lang, remaining());
    if (direct?.length) {
      segments = direct;
      transcriptSource = 'timedtext';
      usedTrack = usedTrack || { languageCode: lang, name: { simpleText: lang } };
      attempts.push({ step: 'timedtext', ok: true });
    } else {
      attempts.push({ step: 'timedtext', ok: false });
    }
  }

  if (!segments?.length && timedOut()) {
    attempts.push({ step: 'budget', ok: false, budgetMs, elapsedMs: Date.now() - started });
  }

  return {
    segments,
    usedTrack,
    transcriptSource,
    captionTracks,
    attempts,
    elapsedMs: Date.now() - started,
    budgetMs
  };
}

export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') return json(res, 405, { error: 'POST or GET' });

  let body = {};
  if (req.method === 'POST') body = readBody(req);
  else {
    body = {
      videoId: req.query?.videoId || req.query?.v || req.query?.url,
      lang: req.query?.lang,
      format: req.query?.format
    };
  }

  const input = body.videoId || body.url || body.link;
  const lang = String(body.lang || 'en').toLowerCase();
  const format = String(body.format || 'text').toLowerCase();

  const videoId = extractVideoId(input);
  if (!videoId) return json(res, 400, { error: 'Need a YouTube URL or 11-character video ID.' });

  try {
    const { segments, usedTrack, transcriptSource, captionTracks, attempts } = await fetchTranscript(videoId, lang);

    if (!segments?.length) {
      const budgetHit = Array.isArray(attempts) && attempts.some(a => a.step === 'budget');
      return json(res, 404, {
        error: budgetHit
          ? 'Caption fetch timed out. Paste SRT/VTT in the tool instead — YouTube often blocks datacenter fetches.'
          : 'No captions found for this video. Paste SRT/VTT in the tool if the fetch is blocked.',
        videoId,
        triedTracks: captionTracks?.length || 0,
        attempts,
        pasteFallback: true,
        hint: 'Needs public captions. Paste SRT/VTT from YouTube if URL fetch fails.'
      });
    }

    const fullText = segments.map(s => s.text).join(' ');
    const result = {
      ok: true,
      videoId,
      language: usedTrack?.languageCode || lang,
      languageName: usedTrack?.name?.simpleText || usedTrack?.languageCode || lang,
      isAutoGenerated: usedTrack?.kind === 'asr' || usedTrack?.vssId?.includes('a.'),
      segments,
      text: fullText,
      source: transcriptSource,
      count: segments.length,
      duration: segments.length ? (segments[segments.length - 1].start + segments[segments.length - 1].duration) : 0,
      attempts
    };

    if (format === 'srt') result.srt = toSrt(segments);
    else if (format === 'vtt') result.vtt = toVtt(segments);

    return json(res, 200, result);
  } catch (err) {
    return json(res, 500, {
      error: err.message || 'Transcript fetch failed',
      videoId,
      pasteFallback: true
    });
  }
}
