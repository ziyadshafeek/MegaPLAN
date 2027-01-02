/**
 * Public username checker. Public URL existence only — no private data, no bypass.
 * POST /api/osint { username, platforms: [...] } or { url }
 */
import dns from 'node:dns/promises';
import net from 'node:net';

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

function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip.includes(':')) {
    const v = ip.toLowerCase();
    if (v === '::1' || v === '::') return true;
    if (v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80')) return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    return false;
  }
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  if (p[0] === 10 || p[0] === 127 || p[0] === 0) return true;
  if (p[0] === 169 && p[1] === 254) return true;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
  if (p[0] === 192 && p[1] === 168) return true;
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
  return false;
}

function normalizeHost(hostname) {
  let host = String(hostname || '').toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  return host;
}

async function assertPublicHttpUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { throw Error('Enter a valid http(s) URL.'); }
  if (!/^https?:$/.test(u.protocol)) throw Error('Only http and https URLs are allowed.');
  const host = normalizeHost(u.hostname);
  if (host === 'localhost' || host.endsWith('.localhost')) throw Error('Local hosts are not allowed.');
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw Error('Private IP addresses are not allowed.');
  } else {
    const addresses = [...new Set((await dns.lookup(host, { all: true })).map(x => x.address))];
    for (const addr of addresses) {
      if (isPrivateIp(addr)) throw Error('Private IP addresses are not allowed.');
    }
  }
  return u;
}

const PLATFORMS = {
  instagram: 'https://www.instagram.com/{username}/',
  youtube: 'https://www.youtube.com/@{username}',
  twitter: 'https://x.com/{username}',
  github: 'https://github.com/{username}',
  reddit: 'https://www.reddit.com/user/{username}/',
  tiktok: 'https://www.tiktok.com/@{username}',
  medium: 'https://medium.com/@{username}',
  pinterest: 'https://www.pinterest.com/{username}/',
  twitch: 'https://www.twitch.tv/{username}',
  vimeo: 'https://vimeo.com/{username}'
};

const MAX_BODY_BYTES = 600_000;

async function fetchWithTimeout(url, timeout = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const r = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        'Accept': 'text/html,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9'
      },
      signal: controller.signal
    });
    // Read a capped slice: profile markers (e.g. a uniqueId in embedded JSON)
    // sit far past the first 2 KB, but full profile pages can exceed 1 MB.
    let text = '';
    let truncated = false;
    if (r.body?.getReader) {
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let bytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > MAX_BODY_BYTES) { truncated = true; await reader.cancel().catch(() => {}); break; }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } else {
      text = (await r.text().catch(() => '')).slice(0, MAX_BODY_BYTES);
    }
    return { status: r.status, headers: Object.fromEntries(r.headers.entries()), text, truncated, location: r.headers.get('location') };
  } finally {
    clearTimeout(timer);
  }
}

function pageTitle(text) {
  return (String(text || '').match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1]?.trim() || null;
}

/**
 * Decide existence from evidence, not status alone. SPA-shell platforms
 * return HTTP 200 (or a login redirect) for ANY username — live check:
 * a nonexistent user scored "found" on 5/10 platforms that way. Those stay
 * `null` (unknown) unless a username-specific marker is present.
 */
export function decideExists(platform, username, r) {
  if (r.status === 404 || r.status === 410) return false;
  if (r.status >= 300 && r.status < 400) return null; // login wall / redirect proves nothing
  if (r.status !== 200) return null; // 403/429 bot block etc.
  const text = r.text || '';
  const title = pageTitle(text) || '';
  if (/page not found|user not found|profile not found/i.test(title)) return false;
  const user = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  switch (platform) {
    case 'instagram':
      return new RegExp(`"username":"${user}"|\\(@${user}\\)`, 'i').test(text) ? true : null;
    case 'twitter':
    case 'pinterest':
      return null; // identical shell for real and fake users; no public marker
    case 'reddit':
    case 'medium':
      // Shell page (or bot-block) unless the title names the user.
      return new RegExp(`(^|[^a-z0-9_])@?${user}([^a-z0-9_]|$)`, 'i').test(title) ? true : null;
    case 'tiktok':
      if (new RegExp(`"uniqueId":"${user}"`, 'i').test(text)) return true;
      return r.truncated ? null : false;
    case 'twitch':
      if (new RegExp(`(^|[^a-z0-9_])${user}([^a-z0-9_]|$)`, 'i').test(title)) return true;
      return title ? false : null;
    default:
      return true; // youtube/github/vimeo: 200 is a real profile, 404 is not
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });

  const body = readBody(req);
  const username = String(body.username || '').trim().replace(/^@/, '');
  const url = body.url ? String(body.url).trim() : null;

  if (url) {
    try {
      const target = await assertPublicHttpUrl(url);
      const r = await fetchWithTimeout(target.href);
      const loginWall = r.location && /login/i.test(r.location);
      return json(res, 200, {
        ok: true,
        url: target.href,
        status: r.status,
        exists: loginWall ? null : (r.status >= 200 && r.status < 400),
        title: pageTitle(r.text)
      });
    } catch (e) {
      return json(res, 400, { error: e.message || 'Lookup failed.' });
    }
  }

  if (!username) return json(res, 400, { error: 'Enter username' });
  if (!/^[a-zA-Z0-9._-]{1,30}$/.test(username)) {
    return json(res, 400, { error: 'Invalid username format (letters, numbers, ., _, -)' });
  }

  const requestedPlatforms = [...new Set(
    (Array.isArray(body.platforms) ? body.platforms : Object.keys(PLATFORMS))
      .map(p => String(p).toLowerCase())
  )].slice(0, 15);
  if (!requestedPlatforms.some(p => PLATFORMS[p])) {
    return json(res, 400, { error: `No known platforms requested. Known: ${Object.keys(PLATFORMS).join(', ')}` });
  }
  // Platforms that bot-block profile pages get a public alternate endpoint.
  const ALT = {
    reddit: 'https://www.reddit.com/user/{username}/about.json',
    medium: 'https://medium.com/@{username}/latest?format=json',
    github: 'https://api.github.com/users/{username}'
  };
  async function checkOne(plat) {
    const template = PLATFORMS[plat];
    if (!template) return null;
    const checkUrl = template.replace('{username}', encodeURIComponent(username));
    try {
      await assertPublicHttpUrl(checkUrl);
      const r = await fetchWithTimeout(checkUrl);
      let exists = decideExists(plat, username, r);
      let altStatus = null;
      if (exists === null && ALT[plat] && r.status !== 200) {
        const alt = ALT[plat].replace('{username}', encodeURIComponent(username));
        const a = await fetchWithTimeout(alt);
        altStatus = a.status;
        if (a.status === 200) exists = true;
        else if (a.status === 404) exists = false;
      }
      return { platform: plat, url: checkUrl, status: r.status, ...(altStatus ? { altStatus } : {}), exists, location: r.location || null };
    } catch (e) {
      return { platform: plat, url: checkUrl, status: 'error', error: e.message, exists: null };
    }
  }
  const results = (await Promise.all(requestedPlatforms.map(checkOne))).filter(Boolean);

  return json(res, 200, {
    ok: true,
    username,
    checked: results.length,
    found: results.filter(r => r.exists).length,
    results,
    note: 'Public profile URL checks only. No login, no private data. "unknown" means the site blocks bots, shows a login wall, or returns the same page for every username — open the URL yourself to confirm.'
  });
}
