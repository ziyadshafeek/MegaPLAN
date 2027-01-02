import fs from 'node:fs';
import { cleanTopic, researchTopic } from '../presentation-sources.js';
import { snapshotReferences } from '../presentation-context.js';

const recent = new Map();
function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}
function limited(req) {
  const ip = String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].slice(0, 70);
  const now = Date.now();
  const calls = (recent.get(ip) || []).filter(t => now - t < 60_000);
  if (calls.length >= 8) return true;
  recent.set(ip, [...calls, now]);
  if (recent.size > 2000) recent.clear();
  return false;
}
function storedImages(topic) {
  try {
    const index = JSON.parse(fs.readFileSync(new URL('../../data/image-links/index.json', import.meta.url)));
    const words = topic.toLowerCase().split(/\s+/).filter(w => w.length > 3);
    return (index.items || []).filter(item => words.some(w => item.topic.includes(w) || item.title.toLowerCase().includes(w))).slice(0, 4);
  } catch { return []; }
}

/** Load the PPTX engine only when building a deck so research GET stays available if the engine is missing. */
async function loadDeckTools() {
  // Literal dynamic import keeps presentation-deck.js + pptxgenjs on the @vercel/nft graph.
  const mod = await import('../presentation-deck.js');
  if (typeof mod.planDeck !== 'function' || typeof mod.makePresentation !== 'function') {
    throw Object.assign(Error('Could not build the PowerPoint. Add notes and retry.'), { status: 503 });
  }
  return mod;
}

export default async function handler(req, res) {
  if (!['GET', 'POST'].includes(req.method)) return json(res, 405, { error: 'GET lists sources. POST downloads a .pptx.' });
  if (limited(req)) return json(res, 429, { error: 'Too many requests. Wait a minute and retry.' });
  try {
    let body = {};
    if (req.method === 'POST') {
      try { body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {}; }
      catch { return json(res, 400, { error: 'Body must be JSON.' }); }
    }
    const topic = cleanTopic(req.method === 'GET' ? new URL(req.url, 'https://megaplan.invalid').searchParams.get('q') : body.topic);
    const notes = String(body.notes || '').slice(0, 4000);
    let research = await researchTopic(topic, fetch, { braveKey: process.env.BRAVE_SEARCH_API_KEY });
    // Only human-reviewed image links may appear; live search hits stay out.
    research = { ...research, dataset: snapshotReferences(topic), images: storedImages(topic), imageSource: 'Reviewed links only' };
    if (req.method === 'GET') return json(res, 200, { ok: true, ...research });
    const { planDeck, makePresentation } = await loadDeckTools();
    const plan = planDeck({ topic, notes, research, slideCount: body.slideCount });
    const file = await makePresentation(plan);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
    res.setHeader('Content-Disposition', `attachment; filename="${topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'presentation'}.pptx"`);
    res.setHeader('Content-Length', String(file.length));
    res.setHeader('Cache-Control', 'no-store');
    res.end(file);
  } catch (error) {
    // Never mask silently: live 502s were undiagnosable without the real error in logs.
    if (!error.status) console.error('[presentation]', req.method, error?.stack || error);
    return json(res, error.status || 502, { error: error.status ? error.message : 'Could not build the PowerPoint. Add notes and retry.' });
  }
}
