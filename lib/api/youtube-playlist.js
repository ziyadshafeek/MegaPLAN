/**
 * YouTube Playlist Lister — public playlist video list.
 * Keyless. Innertube browse / YouTube scrape first, then Piped → Invidious.
 * Never fetches video/audio media bytes.
 *
 * POST /api/youtube-playlist { url or playlistId }
 */

import { extractAssignedJson } from './youtube-transcript.js';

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

export function extractPlaylistId(input) {
  if (!input) return null;
  const s = String(input).trim();
  if (/^(PL|OL|UU|LL|RD|FL|WL)[a-zA-Z0-9_-]{10,}$/.test(s)) return s;
  try {
    const u = new URL(s);
    const list = u.searchParams.get('list');
    if (list) return list;
  } catch {}
  const m = s.match(/(?:list=)([a-zA-Z0-9_-]+)/);
  if (m) return m[1];
  if (/^[a-zA-Z0-9_-]{13,}$/.test(s)) return s;
  return null;
}

export function extractVideoIdFromLine(input) {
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
  const m = s.match(/(?:v=|youtu\.be\/|\/embed\/|\/shorts\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

/** Parse a pasted URL/title list into playlist-like video rows for CSV export. */
export function parsePastedUrlList(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean);
  const videos = [];
  const seen = new Set();
  for (const line of lines) {
    if (/^videoId[,;\t ]/i.test(line) || /^#/.test(line)) continue;
    let videoId = null;
    let title = '';
    let url = '';
    const parts = line.includes('\t') ? line.split('\t') : (line.includes(',') ? line.split(/,(?=(?:(?:[^"]*"){2})*[^"]*$)/) : [line]);
    for (const part of parts) {
      const cleaned = part.replace(/^"|"$/g, '').trim();
      const id = extractVideoIdFromLine(cleaned);
      if (id) {
        videoId = id;
        url = cleaned.startsWith('http') ? cleaned.split(/\s+/)[0] : `https://www.youtube.com/watch?v=${id}`;
      } else if (cleaned && !title && !/^https?:/i.test(cleaned)) {
        title = cleaned;
      }
    }
    if (!videoId) {
      const id = extractVideoIdFromLine(line);
      if (id) {
        videoId = id;
        url = `https://www.youtube.com/watch?v=${id}`;
        title = line.replace(url, '').replace(/https?:\/\/\S+/g, '').trim();
      }
    }
    if (!videoId || seen.has(videoId)) continue;
    seen.add(videoId);
    videos.push({
      videoId,
      title: title || '',
      url: url || `https://www.youtube.com/watch?v=${videoId}`,
      thumbnail: `https://img.youtube.com/vi/${videoId}/mqdefault.jpg`,
      duration: '',
      uploader: ''
    });
  }
  return videos;
}

export function buildPlaylistExport(videos) {
  const list = videos || [];
  return {
    urls: list.map(v => v.url).join('\n'),
    titles: list.map(v => v.title || v.videoId).join('\n'),
    csv: 'videoId,title,url,duration\n' + list.map(v =>
      `"${v.videoId}","${String(v.title || '').replace(/"/g, '""')}","${v.url}","${v.duration || ''}"`
    ).join('\n')
  };
}

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
};

export async function fetchWithTimeout(url, opts = {}, timeout = 14000) {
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

const PIPED_INSTANCES = [
  // Verified live 2027-01-02: private.coffee answers; kavin.rocks 521, adminforge 410.
  'https://api.piped.private.coffee',
  'https://pipedapi.kavin.rocks',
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

function normalizePipedUrl(url, playlistId) {
  if (!url) return '';
  if (url.startsWith('http')) return url;
  const id = url.includes('v=') ? url.split('v=')[1]?.split('&')[0] : url.split('/').pop();
  return id ? `https://www.youtube.com/watch?v=${id}&list=${playlistId}` : `https://www.youtube.com${url}`;
}

export async function tryPipedPlaylist(playlistId) {
  for (const base of PIPED_INSTANCES) {
    try {
      const r = await fetchWithTimeout(`${base}/playlists/${playlistId}`, {}, 6000);
      if (!r.ok) continue;
      const data = await r.json();
      if (!data?.relatedStreams?.length) continue;
      const videos = data.relatedStreams.map(v => {
        const videoId = v.url?.includes('v=')
          ? v.url.split('v=')[1]?.split('&')[0]
          : (v.url?.split('/').pop() || '');
        return {
          videoId,
          title: v.title || '',
          url: normalizePipedUrl(v.url, playlistId),
          thumbnail: v.thumbnail || (videoId ? `https://img.youtube.com/vi/${videoId}/mqdefault.jpg` : ''),
          duration: v.duration || '',
          uploader: v.uploaderName || '',
          views: v.views,
          uploaded: v.uploadedDate
        };
      }).filter(v => v.videoId);
      if (!videos.length) continue;
      return {
        title: data.name,
        uploader: data.uploader,
        thumbnail: data.thumbnailUrl,
        videoCount: videos.length,
        videos,
        source: 'piped',
        instance: base
      };
    } catch {}
  }
  return null;
}

export async function tryInvidiousPlaylist(playlistId) {
  for (const base of INVIDIOUS_INSTANCES) {
    try {
      const r = await fetchWithTimeout(`${base}/api/v1/playlists/${playlistId}`, {}, 6000);
      if (!r.ok) continue;
      const data = await r.json();
      const videos = (data.videos || []).map(v => ({
        videoId: v.videoId,
        title: v.title || '',
        url: `https://www.youtube.com/watch?v=${v.videoId}&list=${playlistId}`,
        thumbnail: `https://img.youtube.com/vi/${v.videoId}/mqdefault.jpg`,
        duration: v.lengthSeconds
          ? `${Math.floor(v.lengthSeconds / 60)}:${String(v.lengthSeconds % 60).padStart(2, '0')}`
          : '',
        uploader: v.author || '',
        views: v.viewCountText
      })).filter(v => v.videoId);
      if (!videos.length) continue;
      return {
        title: data.title,
        uploader: data.author,
        videoCount: videos.length,
        videos,
        source: 'invidious',
        instance: base
      };
    } catch {}
  }
  return null;
}

function videosFromPlaylistRenderer(contents, playlistId) {
  if (!Array.isArray(contents)) return [];
  return contents.map(item => {
    const vr = item.playlistVideoRenderer || item.playlistVideoListRenderer;
    if (!vr?.videoId && item.richItemRenderer) {
      const video = item.richItemRenderer?.content?.videoRenderer;
      if (!video?.videoId) return null;
      return {
        videoId: video.videoId,
        title: video.title?.runs?.[0]?.text || video.title?.simpleText || '',
        url: `https://www.youtube.com/watch?v=${video.videoId}&list=${playlistId}`,
        thumbnail: video.thumbnail?.thumbnails?.[0]?.url || `https://img.youtube.com/vi/${video.videoId}/mqdefault.jpg`,
        duration: video.lengthText?.simpleText || '',
        uploader: video.ownerText?.runs?.[0]?.text || video.shortBylineText?.runs?.[0]?.text || '',
        isPlayable: true
      };
    }
    if (!vr?.videoId) return null;
    return {
      videoId: vr.videoId,
      title: vr.title?.runs?.[0]?.text || vr.title?.simpleText || '',
      url: `https://www.youtube.com/watch?v=${vr.videoId}&list=${playlistId}`,
      thumbnail: vr.thumbnail?.thumbnails?.[0]?.url || `https://img.youtube.com/vi/${vr.videoId}/mqdefault.jpg`,
      duration: vr.lengthText?.simpleText || '',
      uploader: vr.shortBylineText?.runs?.[0]?.text || '',
      isPlayable: vr.isPlayable
    };
  }).filter(Boolean);
}

/** Deep-collect playlist items from a browse/ytInitialData payload.
 *  Current YouTube surfaces nest items under varying renderer paths and use
 *  lockupViewModel instead of playlistVideoRenderer; a fixed path misses both. */
export function videosFromBrowsePayload(data, playlistId) {
  const seen = new Set();
  const videos = [];
  const push = (videoId, title, duration = '', uploader = '') => {
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId || '') || seen.has(videoId) || videos.length >= 200) return;
    seen.add(videoId);
    videos.push({
      videoId,
      title: title || '',
      url: `https://www.youtube.com/watch?v=${videoId}&list=${playlistId}`,
      thumbnail: `https://img.youtube.com/vi/${videoId}/mqdefault.jpg`,
      duration,
      uploader
    });
  };
  const walk = node => {
    if (!node || typeof node !== 'object' || videos.length >= 200) return;
    if (Array.isArray(node)) { for (const item of node) walk(item); return; }
    const vr = node.playlistVideoRenderer;
    if (vr?.videoId) {
      push(vr.videoId, vr.title?.runs?.[0]?.text || vr.title?.simpleText || '',
        vr.lengthText?.simpleText || '', vr.shortBylineText?.runs?.[0]?.text || '');
    }
    const lockup = node.lockupViewModel;
    if (lockup?.contentId && (!lockup.contentType || /VIDEO/.test(lockup.contentType))) {
      const meta = lockup.metadata?.lockupMetadataViewModel;
      push(lockup.contentId, meta?.title?.content || '',
        '', meta?.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts?.[0]?.text?.content || '');
    }
    for (const value of Object.values(node)) walk(value);
  };
  walk(data);
  return videos;
}

export async function tryYouTubeScrape(playlistId) {
  try {
    const url = `https://www.youtube.com/playlist?list=${playlistId}&hl=en`;
    const r = await fetchWithTimeout(url, {
      headers: {
        ...BROWSER_HEADERS,
        Referer: 'https://www.youtube.com/',
        Cookie: 'CONSENT=YES+1'
      }
    });
    const html = await r.text();
    let videos = [];
    let title = null;

    const data = extractAssignedJson(html, 'ytInitialData');
    if (data) {
      const tabs = data?.contents?.twoColumnBrowseResultsRenderer?.tabs;
      const section = tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]
        ?.itemSectionRenderer?.contents?.[0]?.playlistVideoListRenderer?.contents;
      videos = videosFromPlaylistRenderer(section, playlistId);
      if (!videos.length) videos = videosFromBrowsePayload(data, playlistId);
      title = data?.metadata?.playlistMetadataRenderer?.title
        || data?.header?.playlistHeaderRenderer?.title?.simpleText
        || data?.header?.pageHeaderRenderer?.pageTitle
        || null;
    }

    if (!videos.length) {
      const videoIdRegex = /"videoId"\s*:\s*"([a-zA-Z0-9_-]{11})"/g;
      const ids = [...html.matchAll(videoIdRegex)].map(match => match[1]);
      const uniqueIds = [...new Set(ids)];
      videos = uniqueIds.slice(0, 100).map(id => ({
        videoId: id,
        title: '',
        url: `https://www.youtube.com/watch?v=${id}&list=${playlistId}`,
        thumbnail: `https://img.youtube.com/vi/${id}/mqdefault.jpg`,
        duration: '',
        uploader: ''
      }));
    }

    if (!title) {
      const tMatch = html.match(/<title>([^<]+)<\/title>/);
      if (tMatch) title = tMatch[1].replace(' - YouTube', '').trim();
    }

    if (!videos.length) return null;
    return {
      title: title || `Playlist ${playlistId}`,
      videoCount: videos.length,
      videos,
      source: 'youtube-scrape'
    };
  } catch {
    return null;
  }
}

async function tryInnertubePlaylist(playlistId) {
  try {
    const r = await fetchWithTimeout('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...BROWSER_HEADERS,
        Origin: 'https://www.youtube.com',
        Referer: `https://www.youtube.com/playlist?list=${playlistId}`
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20240418.01.00',
            hl: 'en',
            gl: 'US'
          }
        },
        browseId: `VL${playlistId}`
      })
    }, 12000);
    if (!r.ok) return null;
    const data = await r.json();
    const tabs = data?.contents?.twoColumnBrowseResultsRenderer?.tabs;
    const section = tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]
      ?.itemSectionRenderer?.contents?.[0]?.playlistVideoListRenderer?.contents;
    let videos = videosFromPlaylistRenderer(section, playlistId);
    if (!videos.length) videos = videosFromBrowsePayload(data, playlistId);
    if (!videos.length) return null;
    const title = data?.metadata?.playlistMetadataRenderer?.title
      || data?.header?.playlistHeaderRenderer?.title?.simpleText
      || data?.header?.pageHeaderRenderer?.pageTitle
      || `Playlist ${playlistId}`;
    return {
      title,
      videoCount: videos.length,
      videos,
      source: 'innertube'
    };
  } catch {
    return null;
  }
}

export async function fetchPlaylist(playlistId) {
  // Authoritative YouTube paths first: the old order burned ~19s across dead
  // Piped/Invidious instances before ever asking YouTube itself.
  const attempts = [];
  const started = Date.now();
  const steps = [
    ['innertube', () => tryInnertubePlaylist(playlistId)],
    ['youtube-scrape', () => tryYouTubeScrape(playlistId)],
    ['piped', () => tryPipedPlaylist(playlistId)],
    ['invidious', () => tryInvidiousPlaylist(playlistId)]
  ];
  let result = null;
  for (const [step, run] of steps) {
    if (result?.videos?.length) break;
    try { result = await run(); } catch { result = null; }
    attempts.push({ step, ok: Boolean(result?.videos?.length), instance: result?.instance || null, ms: Date.now() - started });
  }
  return { result, attempts };
}

export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') return json(res, 405, { error: 'POST or GET' });

  let body = {};
  if (req.method === 'POST') body = readBody(req);
  else body = { playlistId: req.query?.playlistId || req.query?.list || req.query?.url, url: req.query?.url };

  // Paste-list path: client may POST { pastedList: "..." } when network playlist fetch fails.
  if (body.pastedList) {
    const videos = parsePastedUrlList(body.pastedList);
    if (!videos.length) {
      return json(res, 400, { error: 'Paste one URL or video ID per line.' });
    }
    const limited = videos.slice(0, 200);
    return json(res, 200, {
      ok: true,
      playlistId: 'pasted-list',
      title: 'Pasted URL list',
      uploader: null,
      thumbnail: null,
      videoCount: limited.length,
      returned: limited.length,
      truncated: videos.length > 200,
      videos: limited,
      source: 'paste',
      export: buildPlaylistExport(limited),
      pasteFallback: true
    });
  }

  const input = body.playlistId || body.url || body.link;
  const playlistId = extractPlaylistId(input);
  if (!playlistId) {
    return json(res, 400, {
      error: 'Need a playlist URL/ID (PL…, OL…), or a pasted URL list.',
      pasteFallback: true
    });
  }

  try {
    const { result, attempts } = await fetchPlaylist(playlistId);

    if (!result?.videos?.length) {
      return json(res, 404, {
        error: 'Playlist not found or blocked. Paste a URL list to build CSV.',
        playlistId,
        attempts,
        pasteFallback: true
      });
    }

    const limited = result.videos.slice(0, 200);
    return json(res, 200, {
      ok: true,
      playlistId,
      title: result.title,
      uploader: result.uploader || null,
      thumbnail: result.thumbnail || null,
      videoCount: result.videoCount,
      returned: limited.length,
      truncated: result.videos.length > 200,
      videos: limited,
      source: result.source,
      attempts,
      export: buildPlaylistExport(limited)
    });
  } catch (err) {
    return json(res, 500, {
      error: err.message || 'Playlist extraction failed',
      playlistId,
      pasteFallback: true
    });
  }
}
