/**
 * Public-information inspector. No credentials, no private-account access.
 * Used by OSINT / Privacy tools. Customer UI never mentions this as "OSINT hacking".
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  return null;
}

export function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip.includes(':')) {
    const v = ip.toLowerCase();
    if (v === '::1' || v === '::' || v === '0:0:0:0:0:0:0:1') return true;
    if (v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80')) return true;
    // IPv4-mapped IPv6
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
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true; // CGNAT
  return false;
}

function normalizeHost(hostname) {
  let host = String(hostname || '').toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  return host;
}

function assertPublicHttpUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { throw Error('Enter a valid http(s) URL.'); }
  if (!/^https?:$/.test(u.protocol)) throw Error('Only http and https URLs are allowed.');
  const host = normalizeHost(u.hostname);
  if (host === 'localhost' || host.endsWith('.localhost')) throw Error('Local hosts are not allowed.');
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw Error('Private IP addresses are not allowed.');
  } else if (host === '0.0.0.0' || host === '::') {
    throw Error('That host is not allowed.');
  }
  return u;
}

async function assertResolvedPublic(hostname) {
  const host = normalizeHost(hostname);
  if (!host) throw Error('Enter a hostname.');
  if (host === 'localhost' || host.endsWith('.localhost')) throw Error('Local hosts are not allowed.');
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw Error('Private IP addresses are not allowed.');
    return [host];
  }
  let addresses;
  try {
    addresses = [...new Set((await dns.lookup(host, { all: true })).map(x => x.address))];
  } catch {
    throw Error('Could not resolve that host.');
  }
  if (!addresses.length) throw Error('Could not resolve that host.');
  for (const addr of addresses) {
    if (isPrivateIp(addr)) throw Error('Private IP addresses are not allowed.');
  }
  return addresses;
}

async function fetchPublic(url, { maxBytes = 120000, method = 'GET' } = {}) {
  await assertResolvedPublic(new URL(url).hostname);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const r = await fetch(url, {
      method,
      redirect: 'manual',
      headers: { 'User-Agent': 'MegaPLAN-PublicInspector/1.0' },
      signal: controller.signal
    });
    const buf = new Uint8Array(await r.arrayBuffer());
    const slice = buf.slice(0, maxBytes);
    const text = new TextDecoder('utf-8', { fatal: false }).decode(slice);
    const headers = {};
    r.headers.forEach((v, k) => { headers[k] = v; });
    return { status: r.status, url: r.url, headers, text, location: r.headers.get('location') };
  } finally {
    clearTimeout(timer);
  }
}

function metaContent(html, name) {
  const re = new RegExp(
    `<meta[^>]+(?:name|property)=["']${name}["'][^>]+content=["']([^"']*)["']|<meta[^>]+content=["']([^"']*)["'][^>]+(?:name|property)=["']${name}["']`,
    'i'
  );
  const m = html.match(re);
  return m ? (m[1] || m[2] || '').replace(/\s+/g, ' ').trim() : null;
}

export function extractReadable(html, { maxChars = 8000 } = {}) {
  const raw = String(html || '');
  const title = ((raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim() || null;
  const description = metaContent(raw, 'description') || metaContent(raw, 'og:description');
  const ogTitle = metaContent(raw, 'og:title');
  const ogSite = metaContent(raw, 'og:site_name');
  const stripped = raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|h[1-6]|li|tr|br|section|article)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  const text = stripped.slice(0, maxChars);
  return {
    title,
    ogTitle,
    ogSite,
    description,
    text,
    truncated: stripped.length > maxChars,
    charCount: stripped.length
  };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
  let body;
  try { body = readBody(req) || {}; } catch { return json(res, 400, { error: 'Invalid JSON.' }); }
  const action = String(body.action || 'headers');
  try {
    if (action === 'dns') {
      const host = String(body.host || '').trim().replace(/\.$/, '');
      if (!host || host.length > 253) throw Error('Enter a hostname.');
      const addresses = await assertResolvedPublic(host);
      const records = { A: addresses };
      // Public DNS-over-HTTPS for MX/TXT/NS (sandbox Node resolvers often lack these).
      const dohTypes = [
        ['MX', 15],
        ['TXT', 16],
        ['NS', 2],
        ['CNAME', 5]
      ];
      await Promise.all(dohTypes.map(async ([label, type]) => {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 6000);
          const r = await fetch(
            `https://dns.google/resolve?name=${encodeURIComponent(host)}&type=${type}`,
            { signal: controller.signal, headers: { Accept: 'application/dns-json' } }
          );
          clearTimeout(timer);
          if (!r.ok) return;
          const j = await r.json();
          const answers = Array.isArray(j.Answer) ? j.Answer : [];
          if (answers.length) records[label] = answers.map(a => a.data).filter(Boolean);
        } catch {
          /* optional enrichment */
        }
      }));
      return json(res, 200, { ok: true, host, addresses, records });
    }
    if (action === 'rdap') {
      const domain = String(body.host || body.domain || '')
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .split('/')[0]
        .replace(/\.$/, '');
      if (!domain || domain.length > 253 || !domain.includes('.')) throw Error('Enter a domain like example.com.');
      if (net.isIP(domain)) throw Error('Use the IP lookup action for addresses.');
      await assertResolvedPublic(domain);
      const tld = domain.split('.').pop();
      const bases = {
        com: 'https://rdap.verisign.com/com/v1/domain/',
        net: 'https://rdap.verisign.com/net/v1/domain/',
        org: 'https://rdap.publicinterestregistry.org/rdap/domain/',
        io: 'https://rdap.nic.io/domain/',
        app: 'https://rdap.nic.google/domain/',
        dev: 'https://rdap.nic.google/domain/'
      };
      const base = bases[tld] || `https://rdap.org/domain/`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const r = await fetch(base + encodeURIComponent(domain), {
          signal: controller.signal,
          headers: { Accept: 'application/rdap+json, application/json', 'User-Agent': 'MegaPLAN-PublicInspector/1.0' },
          redirect: 'follow'
        });
        const text = await r.text();
        let data = null;
        try { data = JSON.parse(text); } catch { /* keep raw */ }
        if (!r.ok) throw Error((data && data.description) || `RDAP lookup failed (${r.status}).`);
        return json(res, 200, {
          ok: true,
          domain,
          source: base,
          ldhName: data?.ldhName || domain,
          status: data?.status || null,
          events: data?.events || null,
          nameservers: (data?.nameservers || []).map(n => n.ldhName || n).filter(Boolean),
          entities: (data?.entities || []).map(e => ({
            roles: e.roles || [],
            handle: e.handle || null,
            name: e.vcardArray?.[1]?.find?.(row => row[0] === 'fn')?.[3] || null
          })),
          raw: data || text.slice(0, 4000)
        });
      } finally {
        clearTimeout(timer);
      }
    }
    if (action === 'ip') {
      const raw = String(body.ip || body.host || '').trim().replace(/^https?:\/\//, '').split('/')[0];
      if (!raw) throw Error('Enter a public IP address.');
      let ip = raw;
      if (!net.isIP(ip)) {
        const resolved = await assertResolvedPublic(ip);
        ip = resolved[0];
      } else if (isPrivateIp(ip)) {
        throw Error('Private IP addresses are not allowed.');
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const r = await fetch(`https://ipinfo.io/${encodeURIComponent(ip)}/json`, {
          signal: controller.signal,
          headers: { Accept: 'application/json', 'User-Agent': 'MegaPLAN-PublicInspector/1.0' }
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw Error(j.error || `IP lookup failed (${r.status}).`);
        const org = String(j.org || '');
        const asnMatch = org.match(/\b(AS\d+)\b/i);
        return json(res, 200, {
          ok: true,
          ip: j.ip || ip,
          hostname: j.hostname || null,
          city: j.city || null,
          region: j.region || null,
          country: j.country || null,
          org: org || null,
          asn: asnMatch ? asnMatch[1].toUpperCase() : null,
          timezone: j.timezone || null,
          anycast: !!j.anycast,
          note: 'Public IP directory data only. Not a private-person locator.'
        });
      } finally {
        clearTimeout(timer);
      }
    }
    if (action === 'tls') {
      const host = String(body.host || '').trim();
      if (!host) throw Error('Enter a hostname.');
      await assertResolvedPublic(host);
      const info = await new Promise((resolve, reject) => {
        const socket = tls.connect({ host, port: 443, servername: host, timeout: 8000 }, () => {
          const cert = socket.getPeerCertificate();
          resolve({
            host,
            protocol: socket.getProtocol(),
            authorized: socket.authorized,
            subject: cert.subject,
            issuer: cert.issuer,
            valid_from: cert.valid_from,
            valid_to: cert.valid_to,
            fingerprint256: cert.fingerprint256
          });
          socket.end();
        });
        socket.on('error', reject);
        socket.on('timeout', () => { socket.destroy(); reject(new Error('TLS timeout')); });
      });
      return json(res, 200, { ok: true, ...info });
    }

    const target = assertPublicHttpUrl(body.url || body.host);
    await assertResolvedPublic(target.hostname);

    if (action === 'headers' || action === 'metadata') {
      const r = await fetchPublic(target.href);
      const title = (r.text.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
      return json(res, 200, {
        ok: true,
        finalUrl: r.url,
        status: r.status,
        headers: r.headers,
        title: title ? title.replace(/\s+/g, ' ').trim() : null,
        contentType: r.headers['content-type'] || null
      });
    }
    if (action === 'readable' || action === 'text') {
      const r = await fetchPublic(target.href, { maxBytes: 200000 });
      const readable = extractReadable(r.text);
      return json(res, 200, {
        ok: true,
        finalUrl: r.url,
        status: r.status,
        contentType: r.headers['content-type'] || null,
        ...readable
      });
    }
    if (action === 'robots') {
      const robots = new URL('/robots.txt', target.origin);
      await assertResolvedPublic(robots.hostname);
      const r = await fetchPublic(robots.href);
      return json(res, 200, { ok: true, url: robots.href, status: r.status, body: r.text.slice(0, 20000) });
    }
    if (action === 'sitemap') {
      const sm = new URL('/sitemap.xml', target.origin);
      await assertResolvedPublic(sm.hostname);
      const r = await fetchPublic(sm.href);
      return json(res, 200, { ok: true, url: sm.href, status: r.status, body: r.text.slice(0, 20000) });
    }
    if (action === 'redirects') {
      const chain = [];
      let current = target.href;
      for (let i = 0; i < 8; i++) {
        const next = assertPublicHttpUrl(current);
        await assertResolvedPublic(next.hostname);
        const r = await fetchPublic(current, { method: 'GET', maxBytes: 2000 });
        chain.push({ url: current, status: r.status, location: r.location || null });
        if (!r.location || r.status < 300 || r.status >= 400) break;
        current = new URL(r.location, current).href;
        assertPublicHttpUrl(current);
      }
      return json(res, 200, { ok: true, chain });
    }
    throw Error('Unknown inspect action.');
  } catch (err) {
    return json(res, 400, { error: err.message || 'Inspection failed.' });
  }
}
