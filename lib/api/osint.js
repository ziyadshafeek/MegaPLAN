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
    const text = await r.text().catch(() => '');
    return { status: r.status, headers: Object.fromEntries(r.headers.entries()), text: text.slice(0, 2000), location: r.headers.get('location') };
  } finally {
    clearTimeout(timer);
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
      return json(res, 200, {
        ok: true,
        url: target.href,
        status: r.status,
        exists: r.status === 200,
        title: (r.text.match(/<title[^>]*>([^<]+)<\/title>/i) || [])[1] || null
      });
    } catch (e) {
      return json(res, 400, { error: e.message || 'Lookup failed.' });
    }
  }

  if (!username) return json(res, 400, { error: 'Enter username' });
  if (!/^[a-zA-Z0-9._-]{1,30}$/.test(username)) {
    return json(res, 400, { error: 'Invalid username format (letters, numbers, ., _, -)' });
  }

  const requestedPlatforms = Array.isArray(body.platforms) ? body.platforms : Object.keys(PLATFORMS);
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
      let r = await fetchWithTimeout(checkUrl);
      let exists = null;
      if (r.status === 200) exists = true;
      else if (r.status === 404) exists = false;
      else if ((r.status === 301 || r.status === 302) && r.location && /login/i.test(r.location)) exists = true;
      if (exists === null && ALT[plat]) {
        const alt = ALT[plat].replace('{username}', encodeURIComponent(username));
        const a = await fetchWithTimeout(alt);
        if (a.status === 200) exists = true;
        else if (a.status === 404) exists = false;
        r = { ...r, status: a.status };
      }
      if (exists === true && /page not found|user not found|this page doesn.t exist/i.test(r.text || '')) exists = false;
      return { platform: plat, url: checkUrl, status: r.status, exists, location: r.location || null };
    } catch (e) {
      return { platform: plat, url: checkUrl, status: 'error', error: e.message, exists: null };
    }
  }
  const results = (await Promise.all(requestedPlatforms.slice(0, 15).map(checkOne))).filter(Boolean);

  return json(res, 200, {
    ok: true,
    username,
    checked: results.length,
    found: results.filter(r => r.exists).length,
    results,
    note: 'Public profile URL checks only. No login, no private data. Some sites block bots or show a login wall — open the URL yourself to confirm.'
  });
}
