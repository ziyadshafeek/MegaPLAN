/**
 * MegaPLAN study tools (WS-D).
 *
 * Decision Table Maker (weighted options × criteria), PDF Study Pack Maker
 * (outline + questions + printable PDF), and question-paper helpers.
 *
 * Contract: export function register(handlers)
 */

import * as kit from './kit.js';
import {
  detectHeadings, keyPoints, makeFlashcards, makeQuiz, sectionise, sentences, words
} from './note-tools.js';

const { esc, mountShell, setOut, textForm, downloadText, downloadBlob, toast, loadPdfLib } = kit;

/**
 * Parse a decision matrix.
 *
 * Format A (scores):
 *   Cost:3
 *   Quality:5
 *   Speed:2
 *
 *   Vendor A | 8 | 6 | 9
 *   Vendor B | 5 | 9 | 4
 *
 * Format B (criteria then option blocks with criterion:score lines):
 *   Cost:3
 *   Quality:5
 *
 *   Option: Alpha
 *   Cost: 8
 *   Quality: 6
 */
export function parseDecisionTable(text) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('Add criteria and options first.');

  const blocks = raw.split(/\r?\n\s*\r?\n/).map(b => b.trim()).filter(Boolean);
  if (blocks.length < 2) {
    throw new Error('First block = criteria (Name:weight), blank line, then options with scores.');
  }

  const criteria = [];
  for (const line of blocks[0].split(/\r?\n/).map(l => l.trim()).filter(Boolean)) {
    const m = line.match(/^(.+?)\s*[:(]\s*(\d+(?:\.\d+)?)\s*\)?$/);
    if (m) criteria.push({ name: m[1].trim(), weight: Number(m[2]) || 1 });
    else criteria.push({ name: line.replace(/^[-*·\d.)\s]+/, '').trim(), weight: 1 });
  }
  if (criteria.length < 1) throw new Error('Add at least one criterion (e.g. Cost:3).');

  const options = [];
  for (const block of blocks.slice(1)) {
    const lines = block.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (!lines.length) continue;

    // One or more pipe rows in this block: Name | s1 | s2 | …
    const pipeRows = lines.filter(l => l.includes('|'));
    if (pipeRows.length === lines.length) {
      for (const row of pipeRows) {
        const parts = row.split('|').map(x => x.trim());
        const name = parts[0].replace(/^[-*·\d.)\s]+/, '');
        const scores = parts.slice(1).map(x => Number(x));
        if (scores.length !== criteria.length || scores.some(n => !Number.isFinite(n))) {
          throw new Error(`Option “${name}” needs ${criteria.length} numeric score(s) after the name, separated by |.`);
        }
        options.push({ name, scores });
      }
      continue;
    }

    // Named block with criterion: score lines
    let name = lines[0].replace(/^option\s*:\s*/i, '').replace(/^[-*·\d.)\s]+/, '');
    const scoreMap = {};
    for (const line of lines.slice(1)) {
      const m = line.match(/^(.+?)\s*[:(]\s*(-?\d+(?:\.\d+)?)\s*\)?$/);
      if (!m) continue;
      scoreMap[m[1].trim().toLowerCase()] = Number(m[2]);
    }
    if (Object.keys(scoreMap).length && /^(.+?)\s*[:(]\s*-?\d/.test(lines[0])) {
      name = `Option ${options.length + 1}`;
      const m0 = lines[0].match(/^(.+?)\s*[:(]\s*(-?\d+(?:\.\d+)?)\s*\)?$/);
      if (m0) scoreMap[m0[1].trim().toLowerCase()] = Number(m0[2]);
    }
    const scores = criteria.map(c => {
      const v = scoreMap[c.name.toLowerCase()];
      if (!Number.isFinite(v)) throw new Error(`Option “${name}” is missing a score for “${c.name}”.`);
      return v;
    });
    options.push({ name, scores });
  }

  if (!options.length) throw new Error('Add at least one option with scores.');

  const ranked = options.map(opt => {
    const weighted = criteria.map((c, i) => ({
      criterion: c.name,
      weight: c.weight,
      score: opt.scores[i],
      contribution: Number((opt.scores[i] * c.weight).toFixed(3))
    }));
    const total = Number(weighted.reduce((n, w) => n + w.contribution, 0).toFixed(3));
    const maxPossible = criteria.reduce((n, c) => n + c.weight * 10, 0);
    return {
      name: opt.name,
      scores: opt.scores,
      weighted,
      total,
      pct: maxPossible ? Math.round(total / maxPossible * 100) : 0
    };
  }).sort((a, b) => b.total - a.total);

  return { criteria, options: ranked };
}

export function renderDecisionTable(text) {
  const { criteria, options } = parseDecisionTable(text);
  const head = `| Rank | Option | ${criteria.map(c => `${c.name} (×${c.weight})`).join(' | ')} | Weighted total | % of max |`;
  const sep = `| --- | --- | ${criteria.map(() => '---').join(' | ')} | --- | --- |`;
  const rows = options.map((o, i) =>
    `| ${i + 1} | ${o.name} | ${o.scores.join(' | ')} | ${o.total} | ${o.pct}% |`
  );
  const winner = options[0];
  return [
    head,
    sep,
    ...rows,
    '',
    `Top: ${winner.name} (${winner.total}).`,
    `${options.length} options × ${criteria.length} criteria. Total = score × weight.`
  ].join('\n');
}

/**
 * Build a study pack structure from source text.
 */
export function buildStudyPack(text) {
  const source = String(text || '').trim();
  if (!source) throw new Error('Paste study notes or textbook text first.');

  const headings = detectHeadings(source);
  const sections = sectionise(source);
  const points = keyPoints(source, 12);
  const cards = makeFlashcards(source, 12);
  const quiz = makeQuiz(source, 8);
  const sents = sentences(source);

  const outline = headings.length
    ? headings.map((h, i) => `${i + 1}. ${h.text}`)
    : sections.filter(s => s.heading).map((s, i) => `${i + 1}. ${s.heading}`);

  if (!outline.length) {
    outline.push(...points.slice(0, 8).map((p, i) => `${i + 1}. ${p.text.slice(0, 80)}${p.text.length > 80 ? '…' : ''}`));
  }

  const questions = [];
  for (const c of cards) questions.push({ type: 'flash', prompt: c.q, answer: c.a });
  for (const q of quiz) {
    questions.push({
      type: q.options ? 'mcq' : 'short',
      prompt: q.q,
      answer: q.a,
      options: q.options || null
    });
  }
  // Fill from key points if still thin
  if (questions.length < 4) {
    for (const p of points.slice(0, 6)) {
      questions.push({
        type: 'short',
        prompt: `Explain: “${p.text.slice(0, 120)}${p.text.length > 120 ? '…' : ''}”`,
        answer: p.text,
        options: null
      });
    }
  }

  return {
    outline,
    keyPoints: points.map(p => p.text),
    questions: questions.slice(0, 20),
    stats: {
      words: words(source).length,
      sentences: sents.length,
      headings: headings.length,
      sections: sections.length
    },
    sourcePreview: source.slice(0, 500)
  };
}

export function renderStudyPackText(pack) {
  const qBlock = pack.questions.map((q, i) => {
    let b = `Q${i + 1}. [${q.type}] ${q.prompt}`;
    if (q.options) b += `\n${q.options.map((o, j) => `   ${String.fromCharCode(65 + j)}. ${o}`).join('\n')}`;
    b += `\n   Answer: ${q.answer}`;
    return b;
  }).join('\n\n');

  return [
    'MegaPLAN Study Pack',
    '===================',
    '',
    'Outline',
    ...pack.outline.map(l => (l.startsWith('-') || /^\d/.test(l) ? l : `- ${l}`)),
    '',
    'Key points',
    ...pack.keyPoints.map((p, i) => `${i + 1}. ${p}`),
    '',
    'Questions',
    qBlock,
    '',
    `${pack.stats.words} words · ${pack.stats.sentences} sentences · ${pack.stats.headings} headings`
  ].join('\n');
}

/**
 * Printable multi-page study pack PDF.
 */
export async function studyPackToPdf(pack) {
  const { PDFDocument, StandardFonts, rgb } = await loadPdfLib();
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const pageW = 595;
  const pageH = 842;
  const margin = 48;
  const maxW = pageW - margin * 2;
  const lineH = 14;
  const ink = rgb(0.1, 0.12, 0.11);

  let page = doc.addPage([pageW, pageH]);
  let y = pageH - margin;

  const newPage = () => {
    page = doc.addPage([pageW, pageH]);
    y = pageH - margin;
  };

  const ensure = (need = lineH) => {
    if (y - need < margin) newPage();
  };

  const wrap = (text, size, f = font) => {
    const wordsArr = String(text || '').split(/\s+/);
    const lines = [];
    let cur = '';
    for (const w of wordsArr) {
      const trial = cur ? `${cur} ${w}` : w;
      if (f.widthOfTextAtSize(trial, size) > maxW && cur) {
        lines.push(cur);
        cur = w;
      } else cur = trial;
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [''];
  };

  const drawLines = (text, size, f = font, gap = lineH) => {
    for (const line of wrap(text, size, f)) {
      ensure(gap);
      page.drawText(line, { x: margin, y, size, font: f, color: ink });
      y -= gap;
    }
  };

  const heading = (label) => {
    y -= 8;
    ensure(22);
    page.drawText(label, { x: margin, y, size: 14, font: bold, color: ink });
    y -= 20;
  };

  page.drawText('MegaPLAN Study Pack', { x: margin, y, size: 20, font: bold, color: ink });
  y -= 28;
  drawLines(`${pack.stats.words} words · ${pack.questions.length} questions`, 10);

  heading('Outline');
  for (const line of pack.outline) drawLines(line, 11);

  heading('Key points');
  pack.keyPoints.forEach((p, i) => drawLines(`${i + 1}. ${p}`, 10));

  heading('Questions');
  pack.questions.forEach((q, i) => {
    ensure(40);
    drawLines(`Q${i + 1}. ${q.prompt}`, 11, bold);
    if (q.options) {
      q.options.forEach((o, j) => drawLines(`   ${String.fromCharCode(65 + j)}. ${o}`, 10));
    }
    drawLines(`   Answer: ${q.answer}`, 10);
    y -= 6;
  });

  heading('Notes');
  drawLines('Answers sit under each question. Cover them while practising.', 10);

  const bytes = await doc.save();
  return new Blob([bytes], { type: 'application/pdf' });
}

/**
 * Format a pasted question paper into numbered structure.
 */
export function formatQuestionPaper(text) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) throw new Error('Paste questions first.');

  const items = [];
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    items.push(buf.join(' ').replace(/\s+/g, ' ').trim());
    buf = [];
  };

  for (const line of lines) {
    if (/^(?:q(?:uestion)?\s*)?\d+[.)]\s*/i.test(line) || /^(?:section\s+[A-Z]|part\s+[A-Z])/i.test(line)) {
      flush();
      if (/^(?:section|part)\b/i.test(line)) {
        items.push({ section: line });
      } else {
        buf.push(line.replace(/^(?:q(?:uestion)?\s*)?\d+[.)]\s*/i, ''));
      }
    } else if (/^[A-D][.)]\s*/.test(line) && buf.length) {
      buf.push(line);
    } else {
      buf.push(line);
    }
  }
  flush();

  let qn = 0;
  const out = [];
  for (const it of items) {
    if (it && typeof it === 'object' && it.section) {
      out.push(`\n## ${it.section}\n`);
      continue;
    }
    qn += 1;
    const marks = String(it).match(/\[(\d+)\s*m(?:arks?)?\]/i);
    out.push(`Q${qn}. ${it}${marks ? '' : ''}`);
    out.push('Answer space: ________________________________');
    out.push('');
  }
  return `Question paper (${qn} question(s))\n\n${out.join('\n').trim()}`;
}

export function makeAnswerSheet(text) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) throw new Error('Paste questions or prompts, one per line.');
  return lines.map((q, i) => {
    const prompt = q.replace(/^(?:q(?:uestion)?\s*)?\d+[.)]\s*/i, '');
    return `${i + 1}. ${prompt}\nAnswer:\n\n_______________________________________________\n_______________________________________________\n_______________________________________________\n`;
  }).join('\n');
}

export function makeOutline(text) {
  const heads = detectHeadings(text);
  if (heads.length) {
    return heads.map((h, i) => `${'  '.repeat(Math.max(0, h.level - 1))}${i + 1}. ${h.text}`).join('\n');
  }
  const pts = keyPoints(text, 12);
  if (!pts.length) {
    return String(text || '').split(/\r?\n/).filter(Boolean).map((x, i) => `${i + 1}. ${x}`).join('\n');
  }
  return pts.map((p, i) => `${i + 1}. ${p.text}`).join('\n');
}

function mountText(root, tool, { runLabel, hint, extra = '', transform, onExtra } = {}) {
  const body = mountShell(root, tool, textForm(
    `${hint ? `<p class="note">${esc(hint)}</p>` : ''}${extra}`
  ));
  kit.wireLiveStats(body);
  if (runLabel) body.querySelector('#run').textContent = runLabel;
  body.querySelector('#copy').onclick = async () => {
    await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
    toast('Copied');
  };
  body.querySelector('#download-out')?.addEventListener('click', () => {
    downloadText(body.querySelector('#tool-out').textContent || '', 'megaplan-study.txt');
  });
  body.querySelector('#run').onclick = async () => {
    try {
      const s = body.querySelector('#tool-in').value;
      setOut(body, 'Working…');
      const out = await transform(s, body);
      setOut(body, out);
      if (onExtra) await onExtra(s, body, out);
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
    }
  };
  return body;
}

export const STUDY_TITLES = [
  'Decision Table Maker',
  'PDF Study Pack Maker',
  'Question Paper Formatter',
  'Answer Sheet Generator',
  'Note Outline Maker',
  'Lecture Note Formatter'
];

/**
 * @param {Record<string, Function>} handlers
 */
export function register(handlers) {
  handlers['Decision Table Maker'] = (r, t) => mountText(r, t, {
    runLabel: 'Score options',
    hint: 'Criteria (Name:weight), blank line, then Option | score | score… (0–10).',
    extra: `<pre class="muted" style="white-space:pre-wrap;font-size:12px;margin:8px 0 0">Cost:3
Quality:5
Delivery:2

Vendor A | 8 | 6 | 9
Vendor B | 5 | 9 | 4
Vendor C | 7 | 7 | 7</pre>`,
    transform: s => renderDecisionTable(s)
  });

  handlers['PDF Study Pack Maker'] = (r, t) => {
    const body = mountShell(r, t, textForm(
      `<p class="note">Outline, questions and optional PDF from your notes.</p>
       <label class="field-label"><input type="checkbox" id="make-pdf" checked> Download PDF</label>`
    ));
    kit.wireLiveStats(body);
    body.querySelector('#run').textContent = 'Make study pack';
    body.querySelector('#copy').onclick = async () => {
      await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
      toast('Copied');
    };
    body.querySelector('#download-out')?.addEventListener('click', () => {
      downloadText(body.querySelector('#tool-out').textContent || '', 'megaplan-study-pack.txt');
    });
    body.querySelector('#run').onclick = async () => {
      try {
        const s = body.querySelector('#tool-in').value;
        setOut(body, 'Building study pack…');
        const pack = buildStudyPack(s);
        const text = renderStudyPackText(pack);
        setOut(body, text);
        if (body.querySelector('#make-pdf')?.checked) {
          const blob = await studyPackToPdf(pack);
          downloadBlob(blob, 'megaplan-study-pack.pdf');
          setOut(body, text + '\n\nSaved megaplan-study-pack.pdf');
          toast('PDF saved');
        }
      } catch (e) {
        setOut(body, 'Error: ' + e.message);
      }
    };
  };

  handlers['Question Paper Formatter'] = (r, t) => mountText(r, t, {
    runLabel: 'Format paper',
    hint: 'Numbers questions, keeps sections, adds answer lines.',
    transform: s => formatQuestionPaper(s)
  });

  handlers['Answer Sheet Generator'] = (r, t) => mountText(r, t, {
    runLabel: 'Make answer sheet',
    hint: 'One question per line → numbered prompts with blank lines.',
    transform: s => makeAnswerSheet(s)
  });

  handlers['Note Outline Maker'] = (r, t) => mountText(r, t, {
    runLabel: 'Make outline',
    hint: 'Uses headings if present; otherwise key sentences.',
    transform: s => {
      if (!String(s).trim()) throw new Error('Paste notes first.');
      return makeOutline(s);
    }
  });

  handlers['Lecture Note Formatter'] = (r, t) => mountText(r, t, {
    runLabel: 'Format lecture',
    hint: 'Outline plus key sentences from lecture text.',
    transform: s => {
      if (!String(s).trim()) throw new Error('Paste lecture text first.');
      const outline = makeOutline(s);
      const pts = keyPoints(s, 8);
      return `Lecture outline\n${outline}\n\nTalking points\n${pts.map((p, i) => `${i + 1}. ${p.text}`).join('\n') || '(none)'}`;
    }
  });
}
