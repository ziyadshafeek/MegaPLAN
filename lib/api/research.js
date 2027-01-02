/**
 * Internet research: real web search (DuckDuckGo HTML) + Wikipedia summary.
 * POST { query } -> { ok, query, results:[{title,url,snippet,source}], text }
 * No API key needed. Honest failure if no source returns results.
 */
function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}
const strip = h => String(h || '').replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'")
  .replace(/&#(\d+);/g, (_,n)=>String.fromCharCode(+n)).replace(/&nbsp;/g,' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

async function ddgSearch(query) {
  const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MegaPLAN/1.0)' },
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error(`search HTTP ${res.status}`);
  const html = await res.text();
  const results = [];
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/a>)?/g;
  let m;
  while ((m = re.exec(html)) && results.length < 8) {
    let url = m[1].replace(/&amp;/g, '&');
    const uddg = url.match(/[?&]uddg=([^&]+)/);
    if (uddg) url = decodeURIComponent(uddg[1]);
    if (!/^https?:\/\//.test(url)) continue;
    results.push({ title: strip(m[2]), url, snippet: strip(m[3] || ''), source: 'Web search' });
  }
  return results;
}


async function bingSearch(query) {
  const res = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(query)}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36' },
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error(`search HTTP ${res.status}`);
  const html = await res.text();
  const results = [];
  for (const block of html.split('class="b_algo"').slice(1)) {
    if (results.length >= 8) break;
    const a = block.match(/<h2[^>]*><a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    let url = a[1].replace(/&amp;/g, '&');
    const u = url.match(/[?&]u=a1([^&]+)/);
    if (u) { try { url = Buffer.from(decodeURIComponent(u[1]), 'base64').toString('utf8'); } catch {} }
    if (!/^https?:\/\//.test(url) || url.includes('bing.com')) continue;
    const snip = block.match(/b_caption"><p[^>]*>([\s\S]*?)<\/p>/);
    results.push({ title: strip(a[2]), url, snippet: strip(snip?.[1] || ''), source: 'Web search' });
  }
  return results;
}

async function wikiSummary(query) {
  const search = await fetch(`https://en.wikipedia.org/w/api.php?action=opensearch&limit=3&namespace=0&format=json&search=${encodeURIComponent(query)}`,
    { signal: AbortSignal.timeout(10000) });
  if (!search.ok) return null;
  const data = await search.json();
  const title = data?.[1]?.[0];
  if (!title) return null;
  const res = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`,
    { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
  if (!res.ok) return null;
  const j = await res.json();
  if (!j.extract) return null;
  return { title: j.title, url: j.content_urls?.desktop?.page || '', snippet: j.extract, source: 'Wikipedia', text: [j.title, j.description, j.extract].filter(Boolean).join('\n\n') };
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const url = new URL(req.url || '/', 'http://localhost');
  const query = String(body?.query || body?.topic || url.searchParams.get('q') || '').slice(0, 300).trim();
  if (!query) return json(res, 400, { error: 'query required' });
  const [web, wiki] = await Promise.allSettled([
    bingSearch(query).then(r => r.length ? r : ddgSearch(query)),
    wikiSummary(query)
  ]);
  const results = web.status === 'fulfilled' ? web.value : [];
  const wikiHit = wiki.status === 'fulfilled' ? wiki.value : null;
  if (wikiHit) results.unshift({ title: wikiHit.title, url: wikiHit.url, snippet: wikiHit.snippet, source: 'Wikipedia' });
  if (!results.length) return json(res, 502, { error: `No internet results for "${query}".`, unavailable: true });
  const text = [
    wikiHit?.text || '',
    'Web results:',
    ...results.map((r, i) => `${i + 1}. ${r.title} (${r.url})\n${r.snippet}`)
  ].filter(Boolean).join('\n\n').slice(0, 12000);
  return json(res, 200, { ok: true, query, results, text });
}
