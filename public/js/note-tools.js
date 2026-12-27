/**
 * MegaPLAN note and text tools (WS-D).
 *
 * Extractive notes, flashcards, quiz, citations and cleaners that work without
 * a writing-assistant key. Optional enhance uses /api/ai or Self Agent when
 * available; a missing key never bricks the tool.
 *
 * Contract: export function register(handlers)
 */

import * as kit from './kit.js';

const { esc, mountShell, setOut, textForm, downloadText, toast, askAssistant } = kit;

/* ------------------------------------------------------------------ *
 * Sentence and paragraph helpers
 * ------------------------------------------------------------------ */

const STOP = new Set(('a an the and or but if then than that this these those of in on at to for with from by as is are was ' +
  'were be been being it its it\'s do does did done have has had having will would shall should can could may might must not no ' +
  'so such very just also into over under again further more most other some any each which who whom whose what when where ' +
  'why how there here he she they them their his her him hers ours yours we you i me my our your about after before between ' +
  'during above below up down out off again once only own same too s t don now').split(' '));

export function sentences(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+(?=[A-Z"'“(\[])/)
    .map(s => s.trim().replace(/^(?:q(?:uestion)?|a(?:nswer)?|ans)\s*[:.\]]\s*/i, ''))
    .filter(s => s.length > 1);
}

export function paragraphs(text) {
  return String(text || '').split(/\r?\n\s*\r?\n/).map(p => p.trim()).filter(Boolean);
}

export function words(text) {
  return String(text || '').toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) || [];
}

export function keyTerms(text, limit = 40) {
  const seen = new Set();
  const out = [];
  for (const w of words(text)) {
    if (w.length < 4 || STOP.has(w) || /^\d+$/.test(w)) continue;
    if (seen.has(w)) continue;
    seen.add(w);
    out.push(w);
    if (out.length >= limit) break;
  }
  return out;
}

export function keyPoints(text, count = 7) {
  const all = sentences(text);
  if (!all.length) return [];
  const terms = keyTerms(text, 60);
  const freq = new Map();
  for (const w of words(text)) if (terms.includes(w)) freq.set(w, (freq.get(w) || 0) + 1);
  const scored = all.map((s, i) => {
    const ws = words(s).filter(w => freq.has(w) && !STOP.has(w));
    const score = ws.reduce((n, w) => n + (freq.get(w) || 0), 0) / Math.sqrt(Math.max(6, ws.length));
    return { s, i, score, hits: [...new Set(ws)].slice(0, 5) };
  });
  return scored
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, count))
    .sort((a, b) => a.i - b.i)
    .map(x => ({ text: x.s, score: Number(x.score.toFixed(2)), terms: x.hits }));
}

const ACTION_PATTERNS = [
  /\b(?:i|we|you|they|he|she|it|we'll|let's)\s+(?:should|must|need to|needs to|have to|has to|will|shall|are to|is to)\b/i,
  /\b(?:the\s+)?[a-z]{3,}\s+(?:must|shall|will|should|needs?\s+to|has\s+to|have\s+to|is\s+to|are\s+to)\b/i,
  /\b(?:we|team|they|all|everyone)\s+(?:decided|agreed|approved|agreed to|resolved)\b/i,
  /\b(?:action|todo|to-do|task|next step|follow[- ]?up|reminder|owner|deadline|due)\b[:\-]/i,
  /\bby\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|next\s+\w+|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\b/i,
  /^\s*[-*]\s*\[[ xX]\]/,
  /\b(?:please|kindly)\s+\w+/i
];

export function actionItems(text) {
  const out = [];
  for (const raw of sentences(text)) {
    const s = raw.trim().replace(/^[-*\d.)\s]+/, '').replace(/^\[[ xX]\]\s*/, '');
    if (s.length < 4 || s.length > 300) continue;
    if (!ACTION_PATTERNS.some(re => re.test(s))) continue;
    if (out.some(o => o.text.toLowerCase() === s.toLowerCase())) continue;
    const date = s.match(/\b(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|\d{4}-\d{2}-\d{2}|monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|next\s+\w+)\b/i);
    const owner = s.match(/\b([A-Z][a-z]{1,15}(?:\s+[A-Z][a-z]{1,15})?)\s+(?:to|will|shall|should)\b/);
    out.push({ text: s, when: date ? date[1] : null, who: owner ? owner[1] : null });
  }
  return out;
}

const CITE_PATTERNS = [
  { type: 'DOI', re: /\b10\.\d{4,9}\/[^\s"'<>)\]]+/g },
  { type: 'PMID', re: /\bPMID:?\s*(\d{5,9})\b/gi },
  { type: 'ISBN', re: /\bISBN(?:\s*-?\s*(?:10|13))?[:\s]*((?:97[89])?(?:[- ]?\d){9}[- ]?[\dXx])/gi },
  { type: 'arXiv', re: /\barXiv[:\s]*(\d{4}\.\d{4,5}(?:v\d+)?)\b/gi },
  { type: 'URL', re: /\bhttps?:\/\/[^\s"'<>()\]]+/g }
];

export function extractCitations(text) {
  const t = String(text || '');
  const found = [];
  const seen = new Set();
  for (const { type, re } of CITE_PATTERNS) {
    for (const m of t.matchAll(new RegExp(re.source, re.flags))) {
      const value = (m[1] || m[0]).replace(/[.,;]+$/, '');
      const key = `${type}:${value.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ type, value, at: t.indexOf(m[0]) });
    }
  }
  for (const m of t.matchAll(/\(([A-Z][A-Za-z'’-]+(?:\s+et\s+al\.?)?(?:\s+(?:and|&)\s+[A-Z][A-Za-z'’-]+)*(?:,?\s+[A-Z][A-Za-z'’-]+)*),\s*(\d{4}[a-z]?)\)/g)) {
    const value = m[0].slice(1, -1);
    const key = `author-year:${value.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ type: 'Author–year', value, at: m.index });
  }
  return found.sort((a, b) => a.at - b.at);
}

/**
 * Format a DOI, PMID, URL or plain citation into APA / MLA / Chicago / Vancouver.
 * Never invents an author or year — missing pieces are marked as placeholders.
 */
export function formatCitation(input, style = 'APA') {
  const t = String(input || '').trim();
  if (!t) throw new Error('Paste a DOI, URL, PMID or citation text.');
  const styleKey = String(style || 'APA').toUpperCase();
  const doiMatch = t.match(/10\.\d{4,9}\/[^\s"'<>)\]]+/);
  const pmidMatch = t.match(/PMID:?\s*(\d{4,9})/i);
  const urlMatch = t.match(/\bhttps?:\/\/[^\s"'<>()\]]+/i);
  const yearMatch = t.match(/\b(1[5-9]\d{2}|20\d{2})\b/);
  const yearStr = yearMatch ? yearMatch[1] : 'n.d.';
  const authorChunks = (t.match(/([A-Z][a-zA-Z'’-]+(?:\s+[A-Z]\.?)?(?:\s+[A-Z][a-zA-Z'’-]+){0,2})(?=\s*(?:\(|,|\d|et\s+al))/g) || [])
    .map(a => a.replace(/,$/, '').trim())
    .filter(a => a.length > 1 && !/^(PMID|ISBN|DOI|HTTP|HTTPS)$/i.test(a));
  const titleMatch = t.match(/(?:^|[.(]\s*)([A-Z][^.]{8,120})(?:\.|$)/);
  const title = titleMatch ? titleMatch[1].trim().replace(/\s+/g, ' ') : null;
  const doi = doiMatch ? doiMatch[0].replace(/[.,;]+$/, '') : null;
  const doiUrl = doi ? `https://doi.org/${doi}` : null;

  // Bare DOI-only input — acceptance case: 10.1000/xyz → APA-like line
  const bareDoi = doi && (
    t.replace(/\s+/g, '') === doi
    || (!authorChunks.length && !title && t.length < 80)
  );
  if (bareDoi) {
    if (styleKey === 'APA') return `[Author not given]. (${yearStr}). [Title not given]. ${doiUrl}`;
    if (styleKey === 'MLA') return `[Author not given]. “[Title not given].” ${doiUrl}.`;
    if (styleKey === 'CHICAGO') return `[Author not given]. “[Title not given].” ${doiUrl}.`;
    if (styleKey === 'VANCOUVER') return `[Author not given]. [Title not given]. Available from: ${doiUrl}`;
    return doiUrl;
  }

  const authorsApa = authorChunks.length
    ? authorChunks.map((a, i) => {
      const parts = a.split(/\s+/);
      if (parts.length === 1) return parts[0];
      const last = parts[parts.length - 1];
      const initials = parts.slice(0, -1).map(p => p[0].toUpperCase() + '.').join(' ');
      return `${last}, ${initials}`;
    }).join(', ').replace(/,([^,]*)$/, authorChunks.length > 1 ? ', &$1' : ',$1')
    : '[Author not given]';

  const authorsMla = authorChunks.length
    ? (() => {
      const first = authorChunks[0].split(/\s+/);
      const last = first[first.length - 1];
      const rest = first.slice(0, -1).join(' ');
      const head = rest ? `${last}, ${rest}` : last;
      if (authorChunks.length === 1) return head;
      return `${head}, et al.`;
    })()
    : '[Author not given]';

  const titleBit = title || '[Title not given]';
  const loc = doiUrl || urlMatch?.[0] || (pmidMatch ? `PMID ${pmidMatch[1]}` : '');

  if (styleKey === 'APA') {
    return `${authorsApa} (${yearStr}). ${titleBit.replace(/\.$/, '')}.${loc ? ` ${loc}` : ''}`;
  }
  if (styleKey === 'MLA') {
    return `${authorsMla}. “${titleBit.replace(/\.$/, '')}.”${yearMatch ? ` ${yearStr}.` : ''}${loc ? ` ${loc}.` : ''}`;
  }
  if (styleKey === 'CHICAGO') {
    return `${authorsMla}. “${titleBit.replace(/\.$/, '')}.”${yearMatch ? ` ${yearStr}.` : ''}${loc ? ` ${loc}.` : ''}`;
  }
  if (styleKey === 'VANCOUVER') {
    const vAuthors = authorChunks.length
      ? authorChunks.map(a => {
        const parts = a.split(/\s+/);
        const last = parts[parts.length - 1];
        const inits = parts.slice(0, -1).map(p => p[0].toUpperCase()).join('');
        return inits ? `${last} ${inits}` : last;
      }).join(', ')
      : '[Author not given]';
    return `${vAuthors}. ${titleBit.replace(/\.$/, '')}.${yearMatch ? ` ${yearStr}.` : ''}${loc ? ` Available from: ${loc}` : ''}`;
  }
  return t;
}

const GAZETTEER = {
  organisation: /\b(?:[A-Z][a-zA-Z&.\-]+(?:\s+[A-Z][a-zA-Z&.\-]+){0,3}\s+(?:Ltd|Limited|Inc|Inc\.|Corp|Corporation|Company|Co|GmbH|PLC|University|College|School|Hospital|Institute|Foundation|Association|Ministry|Department|Agency|Bank|NSSAI|WHO|UNICEF|UNESCO|ICMR))\b/g,
  place: /\b(?:[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?(?:,\s*[A-Z][a-z]+)?)\s+(?:district|state|country|city|village|nagar|thaluk|province)\b/g,
  date: /\b(?:\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4}|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4})\b/g,
  money: /\b(?:₹|Rs\.?\s?|INR|USD|EUR|GBP)\s?[\d,]+(?:\.\d+)?(?:\s?(?:crore|lakh|million|billion|thousand))?\b/gi,
  measure: /\b\d{2,3}\s?\/\s?\d{2,3}\s?mmHg\b|\b\d+(?:\.\d+)?\s?(?:%|mg|ml|g|kg|km|cm|mm|mmHg|bpm|°C|°F|mol|mIU|units?)\b/gi,
  person: /\b(?:Dr|Mr|Mrs|Ms|Prof|Prof\.|Shri|Smt)\.?\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?/g,
  law: /\b(?:Section\s+\d+[A-Z]? of the [A-Z][a-z]+ ?Act,?\s*\d{4}|[A-Z][a-z]+ ?Act,?\s*\d{4})\b/g
};

const ENTITY_LABEL = {
  organisation: 'Organisation', place: 'Place', date: 'Date', money: 'Amount',
  measure: 'Measurement', person: 'Person (titled)', law: 'Law or rule'
};

export function extractEntities(text) {
  const t = String(text || '');
  const out = [];
  for (const [kind, re] of Object.entries(GAZETTEER)) {
    const seen = new Set();
    for (const m of t.matchAll(new RegExp(re.source, re.flags))) {
      const value = m[0].replace(/\s+/g, ' ').trim();
      const key = value.toLowerCase();
      if (seen.has(key) || value.length < 3) continue;
      seen.add(key);
      out.push({ type: ENTITY_LABEL[kind] || kind, kind, value, at: m.index });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

export function detectHeadings(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.length > 90) continue;
    const md = t.match(/^(#{1,6})\s+(.{1,80})$/);
    if (md) { out.push({ level: md[1].length, text: md[2].trim() }); continue; }
    if (/^\d+(?:\.\d+)*[.)]?\s+\S/.test(t) && t.split(/\s+/).length <= 10) {
      out.push({ level: 3, text: t.replace(/^\d+(?:\.\d+)*[.)]?\s+/, '') });
      continue;
    }
    if (t === t.toUpperCase() && /[A-Z]/.test(t) && t.split(/\s+/).length <= 8) out.push({ level: 2, text: t });
  }
  return out;
}

export function sectionise(text) {
  const lines = String(text || '').split(/\r?\n/);
  const sections = [];
  let current = { heading: '', body: [] };
  for (const line of lines) {
    const isHeading = /^(#{1,6})\s+\S/.test(line.trim()) ||
      (line.trim() && line.trim() === line.trim().toUpperCase() && line.trim().split(/\s+/).length <= 8 && /[A-Z]/.test(line));
    if (isHeading) {
      if (current.heading || current.body.length) sections.push(current);
      current = { heading: line.replace(/^#{1,6}\s+/, '').trim(), body: [] };
    } else current.body.push(line);
  }
  if (current.heading || current.body.length) sections.push(current);
  return sections
    .map(s => ({ heading: s.heading, text: s.body.join('\n').trim() }))
    .filter(s => s.text || s.heading);
}

export function makeFlashcards(text, max = 20) {
  const cards = [];
  const t = String(text || '');
  for (const m of t.matchAll(/(?:^|\n)\s*(?:Q(?:uestion)?\s*[:.]\s*)(.{4,200}?)\s*(?:\n|\s)(?:A(?:nswer)?\s*[:.]\s*)(.{4,400}?)(?=\n\s*(?:Q(?:uestion)?\s*[:.])|$)/gi)) {
    cards.push({ q: m[1].trim(), a: m[2].trim() });
  }
  if (cards.length < 3) {
    for (const s of sectionise(t)) {
      if (!s.heading) continue;
      const pts = keyPoints(s.text, 2);
      if (!pts.length) continue;
      cards.push({ q: `What does the section “${s.heading}” say?`, a: pts.map(p => p.text).join(' ') });
    }
  }
  if (!cards.length) {
    for (const p of keyPoints(t, Math.min(max, 6))) {
      cards.push({ q: `True or false?\n“${p.text}”`, a: 'True — from the source text.' });
    }
  }
  return cards.slice(0, max);
}

export function makeQuiz(text, count = 6) {
  const quiz = [];
  const t = String(text || '');
  for (const m of t.matchAll(/(?:^|\n)\s*(?:Q(?:uestion)?\s*[:.]\s*)(.{4,200}?)\s*(?:\n|\s)(?:A(?:nswer)?\s*[:.]\s*)(.{2,200}?)(?=\n\s*(?:Q(?:uestion)?\s*[:.])|$)/gi)) {
    quiz.push({ q: m[1].trim(), a: m[2].trim(), options: null });
  }
  if (quiz.length >= count) return quiz.slice(0, count);
  const written = quiz.slice();
  const pts = keyPoints(t, count * 4);
  const used = written;
  for (let i = 0; i + 3 < pts.length && used.length < count; i += 4) {
    const right = pts[i];
    const distractors = pts.slice(i + 1, i + 4).map(p => p.text);
    const options = [right.text, ...distractors];
    // Deterministic shuffle from content (no Math.random — stable tests)
    const seed = words(right.text).join('').length || 1;
    options.sort((a, b) => ((a.length * seed) % 7) - ((b.length * seed) % 7));
    used.push({
      q: 'Which of these appears in the text?',
      a: right.text,
      options,
        from: 'options are sentences from your text'
    });
  }
  return used;
}

export function makeAbstract(text, sentencesWanted = 4) {
  const all = sentences(text);
  if (!all.length) return { abstract: '', terms: [], note: 'Not enough text.' };
  const first = all.slice(0, Math.max(1, Math.floor(sentencesWanted / 2)));
  const last = all.slice(-Math.max(1, Math.floor(sentencesWanted / 2)));
  const chosen = [...new Set([...first, ...last])].slice(0, sentencesWanted);
  return {
    abstract: chosen.join(' '),
    terms: keyTerms(text, 8),
    note: `First and last ${chosen.length} sentence(s) from your text.`
  };
}

export function cleanText(text, opts = {}) {
  const { trimLines = true, collapseSpaces = true, dropBlankRuns = true, dedupeLines = false, normaliseQuotes = true } = opts || {};
  let t = String(text || '').replace(/\r\n?/g, '\n');
  if (normaliseQuotes) t = t.replace(/[“”„]/g, '"').replace(/[‘’‚]/g, "'").replace(/\t/g, '    ');
  if (collapseSpaces) t = t.split('\n').map(l => l.replace(/[ ]{2,}/g, ' ')).join('\n');
  let lines = t.split('\n');
  if (trimLines) lines = lines.map(l => l.trimEnd());
  if (dedupeLines) {
    const seen = new Set();
    lines = lines.filter(l => {
      const k = l.trim().toLowerCase();
      if (!k) return true;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
  if (dropBlankRuns) lines = lines.join('\n').replace(/\n{3,}/g, '\n\n').split('\n');
  return lines.join('\n').trim();
}

export function summariseLongText(text) {
  const sections = sectionise(text);
  const points = keyPoints(text, 8);
  const actions = actionItems(text);
  return {
    sections: sections.map(s => ({ heading: s.heading || '(no heading)', points: keyPoints(s.text, 3).map(p => p.text) })),
    keyPoints: points.map(p => p.text),
    actionItems: actions,
    stats: { characters: text.length, words: words(text).length, sentences: sentences(text).length, headings: detectHeadings(text).length }
  };
}

export function renderKeyPoints(text, count) {
  const pts = keyPoints(text, count);
  if (!pts.length) return 'No ranked sentences found.';
  return pts.map((p, i) => `${i + 1}. ${p.text}\n   (${p.terms.join(', ')})`).join('\n\n');
}

export function renderActionItems(text) {
  const items = actionItems(text);
  if (!items.length) return 'No action lines found (looks for will / must / by date).';
  return items.map((it, i) => `${i + 1}. ${it.text}${it.when ? `\n   when: ${it.when}` : ''}${it.who ? `\n   who: ${it.who}` : ''}`).join('\n');
}

export function renderCitations(text) {
  const cites = extractCitations(text);
  if (!cites.length) return 'No DOI, PMID, ISBN, arXiv, URL or author–year found.';
  const grouped = {};
  for (const c of cites) (grouped[c.type] ||= []).push(c);
  return Object.entries(grouped).map(([type, list]) => `## ${type} (${list.length})\n${list.map(c => `- ${c.value}`).join('\n')}`).join('\n\n');
}

export function renderEntities(text) {
  const ents = extractEntities(text);
  if (!ents.length) return 'No organisations, dates, amounts, measurements or titled names found.';
  const grouped = {};
  for (const e of ents) (grouped[e.type] ||= []).push(e.value);
  return Object.entries(grouped).map(([type, list]) => `## ${type} (${list.length})\n${[...new Set(list)].map(v => `- ${v}`).join('\n')}`).join('\n\n');
}

export function renderFlashcards(text) {
  const cards = makeFlashcards(text);
  if (!cards.length) return 'Not enough text for cards.';
  return cards.map((c, i) => `Card ${i + 1}\nQ: ${c.q}\nA: ${c.a}`).join('\n\n');
}

export function renderQuiz(text) {
  const quiz = makeQuiz(text);
  if (!quiz.length) return 'Not enough text to build a quiz.';
  return quiz.map((q, i) => {
    let block = `Q${i + 1}. ${q.q}\nAnswer: ${q.a}`;
    if (q.options) block += `\nOptions:\n${q.options.map((o, j) => `  ${String.fromCharCode(65 + j)}. ${o}`).join('\n')}`;
    if (q.from) block += `\n(${q.from})`;
    return block;
  }).join('\n\n');
}

export function renderNotes(text) {
  const sum = summariseLongText(text);
  const heads = detectHeadings(text);
  const outline = heads.length
    ? heads.map(h => `${'  '.repeat(Math.max(0, h.level - 1))}- ${h.text}`).join('\n')
    : '(no headings — using key points)';
  return `Outline\n${outline}\n\nKey points\n${sum.keyPoints.map((p, i) => `${i + 1}. ${p}`).join('\n') || '(none)'}\n\n${sum.stats.words} words · ${sum.stats.sentences} sentences · ${sum.stats.headings} headings`;
}

export function renderStudyGuide(text) {
  const notes = renderNotes(text);
  const cards = makeFlashcards(text, 8);
  const quiz = makeQuiz(text, 4);
  return `${notes}\n\n--- Practice questions ---\n${cards.slice(0, 4).map((c, i) => `${i + 1}. ${c.q}\n   → ${c.a}`).join('\n')}\n\n--- Quick check ---\n${quiz.slice(0, 3).map((q, i) => `${i + 1}. ${q.q}`).join('\n')}`;
}

export function renderLectureNotes(text) {
  const sections = sectionise(text);
  if (!sections.length) return renderNotes(text);
  return sections.map((s, i) => {
    const pts = keyPoints(s.text || s.heading, 4).map(p => `  • ${p.text}`).join('\n') || '  • (no sentences)';
    return `${i + 1}. ${s.heading || 'Untitled'}\n${pts}`;
  }).join('\n\n');
}

export function renderAbstract(text) {
  const a = makeAbstract(text);
  return `${a.abstract}\n\nKey terms: ${a.terms.join(', ') || '(none)'}\n\n${a.note}`;
}

export function renderMeetingNotes(text) {
  const actions = renderActionItems(text);
  const points = renderKeyPoints(text, 6);
  return `Meeting notes\n\n## Actions\n${actions}\n\n## Highlights\n${points}`;
}

/* ------------------------------------------------------------------ *
 * UI helpers
 * ------------------------------------------------------------------ */

const ENHANCE_TOGGLE = `<label class="field-label" style="margin-top:8px"><input type="checkbox" id="enhance"> Also refine with writing assistant</label>`;

async function maybeEnhance(extractive, source, task) {
  try {
    const polished = await askAssistant(task, source, 'Improve clarity only. Do not invent facts that are not in the source.');
    if (!polished) return extractive;
    return `${extractive}\n\n--- Writing assistant ---\n${polished}`;
  } catch {
    return `${extractive}\n\n(Writing assistant unavailable — local result above.)`;
  }
}

function mountExtractive(root, tool, { runLabel = 'Build', hint = '', enhanceTask = '', transform }) {
  const body = mountShell(root, tool, textForm(
    `${hint ? `<p class="note">${esc(hint)}</p>` : ''}${enhanceTask ? ENHANCE_TOGGLE : ''}`
  ));
  kit.wireLiveStats(body);
  body.querySelector('#run').textContent = runLabel;
  body.querySelector('#copy').onclick = async () => {
    await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
    toast('Copied');
  };
  body.querySelector('#download-out')?.addEventListener('click', () => {
    downloadText(body.querySelector('#tool-out').textContent || '', 'megaplan-notes.txt');
  });
  body.querySelector('#run').onclick = async () => {
    try {
      const s = body.querySelector('#tool-in').value;
      if (!String(s).trim()) throw new Error('Paste some text first.');
      setOut(body, 'Working…');
      let out = transform(s, body);
      if (body.querySelector('#enhance')?.checked && enhanceTask) {
        out = await maybeEnhance(out, s, enhanceTask);
      }
      setOut(body, out);
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
  return body;
}

export const NOTE_TITLES = [
  'Flashcard Maker',
  'Quiz Maker',
  'MCQ Worksheet Maker',
  'Smart Note Maker',
  'Lecture Note Maker',
  'Meeting Note Maker',
  'Study Guide Maker',
  'Key Point Extractor',
  'Action Item Extractor',
  'Citation Extractor',
  'Citation Formatter',
  'Abstract Summarizer',
  'Transcript Summarizer',
  'Email Summarizer',
  'Text Cleaner',
  'Entity Extractor',
  'Text Rewriter'
];

/**
 * @param {Record<string, Function>} handlers
 */
export function register(handlers) {
  handlers['Flashcard Maker'] = (r, t) => mountExtractive(r, t, {
    runLabel: 'Make cards',
    hint: 'Uses your Q/A pairs, or builds cards from headings and sentences.',
    enhanceTask: 'flashcards',
    transform: s => renderFlashcards(s)
  });

  handlers['Quiz Maker'] = (r, t) => mountExtractive(r, t, {
    runLabel: 'Make quiz',
    hint: 'Uses your Q/A pairs first. Extra options are sentences from the text.',
    enhanceTask: 'quiz',
    transform: s => renderQuiz(s)
  });

  handlers['MCQ Worksheet Maker'] = (r, t) => handlers['Quiz Maker'](r, t);

  handlers['Smart Note Maker'] = (r, t) => mountExtractive(r, t, {
    runLabel: 'Make notes',
    hint: 'Outline and key sentences from the text.',
    enhanceTask: 'notes',
    transform: s => renderNotes(s)
  });

  handlers['Lecture Note Maker'] = (r, t) => mountExtractive(r, t, {
    runLabel: 'Format lecture',
    hint: 'Groups sentences under headings.',
    enhanceTask: 'lecture',
    transform: s => renderLectureNotes(s)
  });

  handlers['Meeting Note Maker'] = (r, t) => mountExtractive(r, t, {
    runLabel: 'Extract minutes',
    hint: 'Actions and key sentences from meeting text.',
    enhanceTask: 'meeting',
    transform: s => renderMeetingNotes(s)
  });

  handlers['Study Guide Maker'] = (r, t) => mountExtractive(r, t, {
    runLabel: 'Make guide',
    hint: 'Outline, practice questions and a short quiz from the text.',
    enhanceTask: 'study',
    transform: s => renderStudyGuide(s)
  });

  handlers['Key Point Extractor'] = (r, t) => mountExtractive(r, t, {
    runLabel: 'Extract points',
    hint: 'Ranks sentences from the text by content words.',
    enhanceTask: 'notes',
    transform: s => renderKeyPoints(s, 10)
  });

  handlers['Action Item Extractor'] = (r, t) => mountExtractive(r, t, {
    runLabel: 'Find actions',
    hint: 'Finds lines with will / must / by date.',
    enhanceTask: 'meeting',
    transform: s => renderActionItems(s)
  });

  handlers['Citation Extractor'] = (r, t) => mountExtractive(r, t, {
    runLabel: 'Find citations',
    hint: 'Finds DOI, PMID, ISBN, arXiv, URL and author–year in the text.',
    transform: s => renderCitations(s)
  });

  handlers['Citation Formatter'] = (r, t) => {
    const body = mountShell(r, t, textForm(
      `<p class="note">Paste a DOI (e.g. 10.1000/xyz), PMID, URL or citation. Missing author/year show as placeholders.</p>
       <label class="field-label">Style
         <select id="cite-style" class="sel">
           <option>APA</option><option>MLA</option><option>Chicago</option><option>Vancouver</option>
         </select>
       </label>`
    ));
    kit.wireLiveStats(body);
    body.querySelector('#run').textContent = 'Format citation';
    body.querySelector('#copy').onclick = async () => {
      await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
      toast('Copied');
    };
    body.querySelector('#download-out')?.addEventListener('click', () => {
      downloadText(body.querySelector('#tool-out').textContent || '', 'megaplan-citation.txt');
    });
    body.querySelector('#run').onclick = () => {
      try {
        const s = body.querySelector('#tool-in').value;
        const style = body.querySelector('#cite-style').value;
        const line = formatCitation(s, style);
        setOut(body, `${style}: ${line}\n\nSource: ${s.trim()}`);
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
      }
    };
  };

  handlers['Abstract Summarizer'] = (r, t) => mountExtractive(r, t, {
    runLabel: 'Make abstract',
    hint: 'Uses the first and last sentences of the text.',
    enhanceTask: 'summarize',
    transform: s => renderAbstract(s)
  });

  handlers['Transcript Summarizer'] = (r, t) => mountExtractive(r, t, {
    runLabel: 'Summarise',
    hint: 'Key sentences and action lines from a transcript.',
    enhanceTask: 'summarize',
    transform: s => {
      const sum = summariseLongText(s);
      return `Key points\n${sum.keyPoints.map((p, i) => `${i + 1}. ${p}`).join('\n') || '(none)'}\n\nActions\n${sum.actionItems.map((a, i) => `${i + 1}. ${a.text}`).join('\n') || '(none)'}\n\n${sum.stats.words} words · ${sum.stats.sentences} sentences`;
    }
  });

  handlers['Email Summarizer'] = (r, t) => mountExtractive(r, t, {
    runLabel: 'Summarise email',
    hint: 'Subject, key sentences and action lines.',
    enhanceTask: 'email',
    transform: s => {
      const lines = s.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      const subject = lines.find(l => /^subject\s*:/i.test(l)) || lines[0] || '(no subject)';
      return `Subject: ${subject.replace(/^subject\s*:\s*/i, '')}\n\n${renderKeyPoints(s, 5)}\n\n${renderActionItems(s)}`;
    }
  });

  handlers['Text Cleaner'] = (r, t) => {
    const body = mountShell(r, t, textForm(
      `<p class="note">Fixes quotes, spaces and blank lines. Does not change wording.</p>
       <label class="field-label"><input type="checkbox" id="dedupe"> Drop duplicate lines</label>`
    ));
    kit.wireLiveStats(body);
    body.querySelector('#run').textContent = 'Clean text';
    body.querySelector('#copy').onclick = async () => {
      await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
      toast('Copied');
    };
    body.querySelector('#download-out')?.addEventListener('click', () => {
      downloadText(body.querySelector('#tool-out').textContent || '', 'megaplan-cleaned.txt');
    });
    body.querySelector('#run').onclick = () => {
      try {
        const s = body.querySelector('#tool-in').value;
        setOut(body, cleanText(s, { dedupeLines: !!body.querySelector('#dedupe')?.checked }));
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
      }
    };
    return body;
  };

  handlers['Entity Extractor'] = (r, t) => mountExtractive(r, t, {
    runLabel: 'Find entities',
    hint: 'Finds organisations, dates, amounts, measurements and titled names.',
    transform: s => renderEntities(s)
  });

  handlers['Text Rewriter'] = (r, t) => mountExtractive(r, t, {
    runLabel: 'Clean and reflow',
    hint: 'Cleans and reflows paragraphs. Optional writing-assistant pass.',
    enhanceTask: 'rewrite',
    transform: s => {
      const cleaned = cleanText(s);
      const paras = paragraphs(cleaned);
      if (!paras.length) return cleaned;
      return paras.map(p => p.replace(/\s+/g, ' ').trim()).join('\n\n');
    }
  });
}
