/**
 * Agentic PDF Splitter + Question Paper to Notes
 * Heuristic split/OCR first; optional writing-assistant refine when available.
 * Works fully when /api/ai is down.
 */
import {
  esc, downloadBlob, downloadText, mountShell, wireDrop, setOut, setProgress,
  toast, loadPdfLib, loadPdfJs, loadJSZip, clamp
} from './kit.js';
import { getPdfTextLines, createFromIndices, textPagesToPdf, chooseOcrPageText } from './pdf-ops.js';

async function loadTesseract() {
  try {
    const mod = await import('https://cdn.jsdelivr.net/npm/tesseract.js@5/+esm');
    return mod.default;
  } catch {
    return null;
  }
}

/**
 * Detect numbered questions in plain text.
 * Accepts `1.`, `1)`, `Q1`, `Question 1:`, etc.
 */
export function detectQuestions(text) {
  const lines = String(text || '').split(/\n+/);
  const questions = [];
  let current = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    const qMatch =
      line.match(/^(?:Q(?:uestion)?\s*\.?\s*)?(\d+)\s*[\.\)\:\-]\s*(.*)$/i) ||
      line.match(/^(\d+)\s*[\.\)]\s*(.*)$/);

    if (qMatch) {
      const body = String(qMatch[2] || '').trim();
      // Accept bare "1." / "2." markers when following lines continue the question,
      // or when the same line already has a short stem.
      if (current) questions.push(current);
      current = {
        number: qMatch[1],
        text: body || '',
        full: line,
        startLine: i
      };
      continue;
    }

    if (current) {
      current.text = (current.text ? current.text + ' ' : '') + line;
      current.full += '\n' + line;
      if (current.text.length > 600) {
        questions.push(current);
        current = null;
      }
    }
  }
  if (current) questions.push(current);

  return questions
    .map(q => ({ ...q, text: String(q.text || '').trim(), full: String(q.full || '').trim() }))
    .filter(q => q.number && (q.text.length >= 1 || q.full.length >= 2));
}

export function detectChapters(text) {
  const lines = String(text || '').split(/\n+/);
  const chapters = [];
  let current = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    const cMatch =
      line.match(/^(?:Chapter|Ch\.?|Unit|Section)\s+(\d+|[IVXLC]+)[:\.\-]?\s*(.*)$/i) ||
      (line.length < 80 && line.length > 4 && /^[A-Z][A-Z0-9 ,.'’\-:]{4,}$/.test(line)
        ? [null, String(chapters.length + 1), line]
        : null);

    if (cMatch) {
      if (current) chapters.push(current);
      current = {
        number: String(cMatch[1] || chapters.length + 1),
        title: String(cMatch[2] || line).trim() || line,
        startLine: i,
        content: ''
      };
    } else if (current) {
      current.content += line + '\n';
    }
  }
  if (current) chapters.push(current);
  return chapters;
}

/** Map detected items onto page ranges using cumulative page text. */
export function assignPageRanges(items, pageTexts) {
  const pages = (pageTexts || []).map(t => String(t || ''));
  if (!items?.length || !pages.length) {
    return pages.map((_, i) => ({
      number: String(i + 1),
      title: `Pages ${i + 1}`,
      startPage: i,
      endPage: i + 1,
      text: pages[i] || ''
    }));
  }

  return items.map((item, idx) => {
    const needle = String(item.full || item.text || item.title || '').slice(0, 48).toLowerCase();
    let startPage = 0;
    if (needle) {
      const hit = pages.findIndex(p => p.toLowerCase().includes(needle.slice(0, 24)));
      if (hit >= 0) startPage = hit;
    }
    const next = items[idx + 1];
    let endPage = pages.length;
    if (next) {
      const nextNeedle = String(next.full || next.text || next.title || '').slice(0, 48).toLowerCase();
      const hit = nextNeedle ? pages.findIndex(p => p.toLowerCase().includes(nextNeedle.slice(0, 24))) : -1;
      if (hit > startPage) endPage = hit;
      else endPage = Math.min(pages.length, startPage + 1);
    }
    if (endPage <= startPage) endPage = Math.min(pages.length, startPage + 1);
    return {
      number: String(item.number || idx + 1),
      title: item.title || item.text || `Item ${idx + 1}`,
      text: item.text || item.full || '',
      startPage,
      endPage,
      full: item.full || item.text || ''
    };
  });
}

export function batchItems(items, batchMode) {
  const list = items || [];
  if (batchMode === 'batch5') {
    const out = [];
    for (let i = 0; i < list.length; i += 5) out.push(list.slice(i, i + 5));
    return out;
  }
  if (batchMode === 'batch10') {
    const out = [];
    for (let i = 0; i < list.length; i += 10) out.push(list.slice(i, i + 10));
    return out;
  }
  if (batchMode === 'all') return [list];
  return list.map(it => [it]);
}

/**
 * Extract per-page text via pdf.js. Optionally OCR sparse pages with tesseract.
 * @returns {Promise<{name:string, numPages:number, pages:string[], text:string, buffer:ArrayBuffer, usedOcr:boolean}>}
 */
export async function extractPdfDocument(file, { ocr = true, onProgress, maxPages = 80 } = {}) {
  const buffer = await file.arrayBuffer();
  const pdfjs = await loadPdfJs();
  const task = await pdfjs.getDocument({ data: new Uint8Array(buffer) }).promise;
  const numPages = task.numPages;
  const limit = Math.min(numPages, maxPages);
  const pages = [];
  let usedOcr = false;
  let Tesseract = null;

  for (let i = 1; i <= limit; i++) {
    onProgress?.(i, limit, 'Reading text layer');
    const page = await task.getPage(i);
    const layerText = getPdfTextLines(await page.getTextContent()).join('\n').trim();
    let ocrText = '';

    if (ocr && layerText.replace(/\s+/g, '').length < 40) {
      if (!Tesseract) Tesseract = await loadTesseract();
      if (Tesseract) {
        onProgress?.(i, limit, 'OCR page');
        const vp = page.getViewport({ scale: 1.6 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(vp.width);
        canvas.height = Math.ceil(vp.height);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
        const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
        const { data } = await Tesseract.recognize(blob, 'eng');
        ocrText = String(data?.text || '').trim();
        canvas.width = 1;
        canvas.height = 1;
      }
    }

    const chosen = chooseOcrPageText(layerText, ocrText);
    if (chosen.source === 'ocr') usedOcr = true;
    pages.push(chosen.text);
    await page.cleanup?.();
  }

  if (numPages > limit) {
    pages.push(`… ${numPages - limit} more page(s) not loaded in this pass.`);
  }

  await task.cleanup?.();
  return {
    name: file.name,
    numPages,
    pages,
    text: pages.join('\n\n'),
    buffer,
    usedOcr
  };
}

function buildExternalPrompts({ files, items, batches, batchMode, mode, target, notesFocus }) {
  const fileNames = files.map(f => f.name).join(', ');
  const itemLabel = mode === 'chapters' ? 'chapters' : 'questions';
  const sample = (items || []).slice(0, 12).map(it =>
    `${it.number}. ${String(it.title || it.text || '').slice(0, 160)}`
  ).join('\n');
  const batchLabel = batchMode === 'per' ? 'one at a time' : batchMode === 'all' ? 'all together' : `groups of ${batchMode === 'batch5' ? 5 : 10}`;

  const studio = `Files: ${fileNames}
${items.length} ${itemLabel} in ${batches.length} batch(es) (${batchLabel}).

${notesFocus
    ? 'For each question, write short notes from the uploaded source PDF only. Note page numbers if you see them.'
    : `Answer each ${itemLabel.slice(0, -1)} from the uploaded PDFs only. Keep answers short.`}

Items:
${sample || '(add your list)'}

Start with batch 1. Do not use sources that were not uploaded.`;

  const notebook = `${notesFocus ? 'Notes from the uploaded PDFs only.' : 'Answers from the uploaded PDFs only.'}

${sample || 'Paste questions here.'}

- Stay inside the uploads
- ${batchMode === 'per' ? 'One item at a time' : 'Work in batches'}
- Note page/chapter when visible
- Short bullets

(${target})`;

  return { studio, notebook };
}

function extractiveNotes(questions, sourceText) {
  const src = String(sourceText || '');
  const sentences = src.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(s => s.length > 25);
  return (questions || []).map(q => {
    const terms = String(q.text || '').toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length > 3).slice(0, 8);
    const scored = sentences.map(s => {
      const low = s.toLowerCase();
      const hits = terms.reduce((n, t) => n + (low.includes(t) ? 1 : 0), 0);
      return { s, hits };
    }).filter(x => x.hits > 0).sort((a, b) => b.hits - a.hits);
    const bullets = (scored.length ? scored : sentences.slice(0, 3).map(s => ({ s }))).slice(0, 4).map(x => x.s);
    return {
      number: q.number,
      question: q.text,
      notes: bullets
    };
  });
}

function shellInner({ notesFocus }) {
  return `
    <div class="dropzone" id="drop" data-label="Drop PDFs or click to browse">
      <div class="dz-label">Drop PDFs or click to browse</div>
      <div class="muted" style="margin-top:6px">PDF stays in this browser.</div>
      <input id="file" type="file" multiple accept="application/pdf,.pdf" class="hidden">
    </div>
    <div id="file-chips" class="chip-row"></div>
    <label class="field-label"><input type="checkbox" id="do-ocr" checked> OCR pages with little text</label>
    <div class="field-row" style="margin-top:10px">
      <select id="mode" class="sel" aria-label="Detect mode">
        <option value="questions" selected>Questions (1. 2. Q1…)</option>
        <option value="chapters">Chapters / sections</option>
        <option value="pages">Every N pages</option>
        <option value="ai">Local find, then assistant if available</option>
      </select>
      <select id="batch" class="sel" aria-label="Batch size">
        <option value="per">Per item</option>
        <option value="batch5">Batches of 5</option>
        <option value="batch10">Batches of 10</option>
        <option value="all">All at once</option>
      </select>
    </div>
    <div class="field-row">
      <label class="field-label">Pages per part <input id="pages" class="num" type="number" min="1" value="5"></label>
      <select id="target" class="sel" aria-label="Prompt target">
        <option value="both" selected>Both prompt styles</option>
        <option value="studio">Long-context prompt</option>
        <option value="notebook">Notebook-style prompt</option>
      </select>
    </div>
    <p class="note">Question/chapter find and OCR run here. Assistant mode is optional.</p>
    <div id="progress" class="progress hidden"><div id="progress-bar"></div><span id="progress-label"></span></div>
    <div class="button-row">
      <button class="btn primary" id="run">${notesFocus ? 'Find questions & notes' : 'Find & split'}</button>
      <button class="btn secondary" id="ocr-only">Extract text</button>
    </div>
    <div id="status" class="note" style="margin-top:10px">Choose a PDF.</div>
    <pre id="tool-out" class="out" style="margin-top:10px"></pre>
    <div class="field-row" style="margin-top:10px">
      <div>
        <b>Found</b>
        <div id="structure" class="out" style="min-height:100px;max-height:220px;overflow:auto"></div>
      </div>
      <div>
        <b>Batches</b>
        <div id="batches" class="out" style="min-height:100px;max-height:220px;overflow:auto"></div>
      </div>
    </div>
    <div style="margin-top:12px">
      <b>Copy-paste prompts</b>
      <div class="field-row" style="margin-top:8px">
        <pre id="prompt-studio" class="out" style="min-height:120px;max-height:200px;overflow:auto"></pre>
        <pre id="prompt-notebook" class="out" style="min-height:120px;max-height:200px;overflow:auto"></pre>
      </div>
      <div class="button-row">
        <button class="btn secondary" id="copy-studio">Copy long prompt</button>
        <button class="btn secondary" id="copy-notebook">Copy notebook prompt</button>
        <button class="btn primary" id="dl-pdf">${notesFocus ? 'Download notes PDF' : 'Download split PDFs'}</button>
        <button class="btn ghost" id="dl-prompts">Download prompts</button>
        <button class="btn ghost" id="dl-questions">Download questions</button>
      </div>
    </div>`;
}

function mountAgentic(root, tool, { notesFocus = false } = {}) {
  const patched = {
    ...tool,
    description: notesFocus
      ? 'Find numbered questions in a PDF, pull short notes from the text, export prompts and a notes PDF.'
      : 'Find questions or chapters in a PDF, OCR if needed, split into parts, export prompts.'
  };
  const host = mountShell(root, patched, shellInner({ notesFocus }));
  const q = id => host.querySelector('#' + id) || root.querySelector('#' + id);

  let docs = [];
  let detected = { questions: [], chapters: [], ranged: [] };
  let batches = [];
  let notes = [];

  const drop = wireDrop(host);

  async function loadDocs(doOcr) {
    const list = (drop.getFiles?.() || []).filter(f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    if (!list.length) throw Error('Choose at least one PDF.');
    docs = [];
    for (const f of list) {
      const doc = await extractPdfDocument(f, {
        ocr: doOcr,
        onProgress: (i, total, label) => {
          setProgress(host, (i / total) * 100, `${label} ${i}/${total} · ${f.name}`);
          q('status').textContent = `${label} page ${i} of ${total} (${f.name})`;
        }
      });
      docs.push(doc);
    }
    setProgress(host, null);
    return docs;
  }

  async function analyze() {
    try {
      const doOcr = q('do-ocr')?.checked !== false;
      const mode = q('mode')?.value || 'questions';
      const batchMode = q('batch')?.value || 'per';
      const target = q('target')?.value || 'both';
      const pagesPer = Math.max(1, Number(q('pages')?.value) || 5);

      q('status').textContent = 'Reading…';
      await loadDocs(doOcr);

      const combinedText = docs.map(d => d.text).join('\n\n');
      let questions = detectQuestions(combinedText);
      let chapters = detectChapters(combinedText);
      let assistantNote = '';

      if (mode === 'ai') {
        q('status').textContent = 'Calling writing assistant…';
        try {
          const r = await fetch('/api/ai', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              task: 'custom',
              text: combinedText.slice(0, 12000),
              extra: `Return JSON only: {"type":"questions"|"chapters","items":[{"title":"…","summary":"…"}]}. Split this document into ${batchMode === 'per' ? 'individual items' : 'grouped batches'}.`
            })
          });
          const j = await r.json().catch(() => ({}));
          if (r.ok && (j.text || j.result)) {
            const raw = String(j.text || j.result || '');
            const aiData = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] || '{}');
            if (Array.isArray(aiData.items) && aiData.items.length) {
              if (aiData.type === 'chapters') {
                chapters = aiData.items.map((it, i) => ({
                  number: String(i + 1),
                  title: it.title || it.summary || `Chapter ${i + 1}`,
                  content: it.summary || ''
                }));
              } else {
                questions = aiData.items.map((it, i) => ({
                  number: String(i + 1),
                  text: it.title || it.summary || '',
                  full: it.title || it.summary || ''
                }));
              }
              assistantNote = 'Writing assistant used.';
            } else {
              assistantNote = 'Writing assistant returned no list; kept local find.';
            }
          } else {
            assistantNote = 'Writing assistant down; kept local find.';
          }
        } catch {
          assistantNote = 'Writing assistant down; kept local find.';
        }
      }

      const pageTexts = docs.flatMap(d => d.pages);
      let ranged;
      if (mode === 'pages') {
        ranged = [];
        let page = 0;
        for (const d of docs) {
          for (let start = 0; start < d.numPages; start += pagesPer) {
            const end = Math.min(d.numPages, start + pagesPer);
            ranged.push({
              number: String(ranged.length + 1),
              title: `${d.name} pages ${start + 1}-${end}`,
              startPage: page + start,
              endPage: page + end,
              text: d.pages.slice(start, end).join('\n')
            });
          }
          page += d.numPages;
        }
      } else if (mode === 'chapters' || (mode === 'ai' && chapters.length >= questions.length && chapters.length)) {
        ranged = assignPageRanges(chapters.map(c => ({ ...c, text: c.title, full: c.title })), pageTexts);
      } else {
        ranged = assignPageRanges(questions, pageTexts);
        if (!questions.length && !ranged.length) {
          ranged = assignPageRanges([], pageTexts);
        }
      }

      detected = { questions, chapters, ranged };
      batches = batchItems(ranged.length ? ranged : (questions.length ? questions : chapters), batchMode);

      if (notesFocus) {
        const sourceText = docs.map(d => d.text).join('\n');
        notes = extractiveNotes(questions.length ? questions : ranged, sourceText);
      }

      q('structure').innerHTML = `
        <div>${questions.length} question(s)</div>
        ${questions.slice(0, 12).map(qq => `<div>Q${esc(qq.number)}: ${esc(String(qq.text || '').slice(0, 100))}</div>`).join('')}
        <div style="margin-top:8px">${chapters.length} chapter(s)</div>
        ${chapters.slice(0, 8).map(c => `<div>${esc(c.title.slice(0, 80))}</div>`).join('')}
        ${notesFocus && notes.length ? `<div style="margin-top:8px">${notes.length} note block(s)</div>` : ''}
      `;
      q('batches').innerHTML = batches.slice(0, 24).map((b, i) =>
        `<div><b>Batch ${i + 1}</b> · ${b.length}<br><span class="muted">${esc(b.map(x => x.title || x.text || `Q${x.number}`).join(' · ').slice(0, 140))}</span></div>`
      ).join('') || '<span class="muted">None</span>';

      const prompts = buildExternalPrompts({
        files: docs,
        items: ranged.length ? ranged : questions,
        batches,
        batchMode,
        mode: mode === 'chapters' ? 'chapters' : 'questions',
        target,
        notesFocus
      });
      q('prompt-studio').textContent = prompts.studio;
      q('prompt-notebook').textContent = prompts.notebook;

      const preview = [
        `Files: ${docs.map(d => `${d.name} (${d.numPages}p${d.usedOcr ? ', OCR' : ''})`).join('; ')}`,
        `Questions: ${questions.length} · Chapters: ${chapters.length} · Batches: ${batches.length}`,
        assistantNote,
        '',
        combinedText.slice(0, 1800)
      ].filter(Boolean).join('\n');
      setOut(host, preview);
      q('status').textContent = `${questions.length} question(s), ${chapters.length} chapter(s), ${batches.length} batch(es). ${assistantNote}`.trim();
    } catch (e) {
      setProgress(host, null);
      q('status').textContent = 'Error: ' + (e.message || e);
      setOut(host, 'Error: ' + (e.message || e));
    }
  }

  q('run').onclick = analyze;

  q('ocr-only').onclick = async () => {
    try {
      await loadDocs(true);
      const text = docs.map(d => `--- ${d.name} (${d.numPages} pages${d.usedOcr ? ', OCR' : ''}) ---\n${d.text}`).join('\n\n');
      setOut(host, text.slice(0, 12000));
      downloadText(text, 'megaplan-pdf-extract.txt', 'text/plain');
      q('status').textContent = 'Saved megaplan-pdf-extract.txt.';
    } catch (e) {
      q('status').textContent = 'Error: ' + (e.message || e);
    }
  };

  q('copy-studio').onclick = async () => {
    const t = q('prompt-studio').textContent;
    if (!t) return toast('Run Find first');
    await navigator.clipboard.writeText(t);
    toast('Copied');
  };
  q('copy-notebook').onclick = async () => {
    const t = q('prompt-notebook').textContent;
    if (!t) return toast('Run Find first');
    await navigator.clipboard.writeText(t);
    toast('Copied');
  };
  q('dl-prompts').onclick = () => {
    const a = q('prompt-studio').textContent;
    const b = q('prompt-notebook').textContent;
    if (!a && !b) return toast('Run Find first');
    downloadText(`LONG PROMPT\n\n${a}\n\n---\nNOTEBOOK PROMPT\n\n${b}`, 'megaplan-study-prompts.txt', 'text/plain');
  };
  q('dl-questions').onclick = () => {
    if (!detected.questions.length) return toast('No questions found');
    downloadText(detected.questions.map(qq => `Q${qq.number}: ${qq.text}`).join('\n\n'), 'megaplan-questions.txt', 'text/plain');
  };

  q('dl-pdf').onclick = async () => {
    try {
      if (!docs.length) return toast('Run Find first');
      const { PDFDocument, StandardFonts, rgb } = await loadPdfLib();

      if (notesFocus) {
        if (!notes.length && !detected.questions.length) return toast('No questions found');
        const packNotes = notes.length ? notes : detected.questions.map(qq => ({
          number: qq.number,
          question: qq.text,
          notes: ['No matching lines in the source PDF. Add a textbook PDF.']
        }));
        const pages = packNotes.map(n => ({
          label: `Q${n.number}`,
          text: `${n.question}\n\nNotes:\n${n.notes.map(b => `• ${b}`).join('\n')}`
        }));
        const doc = await textPagesToPdf(PDFDocument, StandardFonts, rgb, pages, 'MegaPLAN notes');
        const bytes = await doc.save({ useObjectStreams: true, addDefaultPage: false });
        downloadBlob(new Blob([bytes], { type: 'application/pdf' }), 'megaplan-question-notes.pdf');
        q('status').textContent = `Saved notes PDF (${packNotes.length} question(s)).`;
        return;
      }

      if (!detected.ranged.length && !batches.length) return toast('Run Find first');
      const first = docs[0];
      const src = await PDFDocument.load(first.buffer, { ignoreEncryption: true });
      const pagesPer = Math.max(1, Number(q('pages')?.value) || 5);
      const JSZip = await loadJSZip();
      const zip = new JSZip();
      let partCount = 0;

      if (detected.ranged.length && q('mode')?.value !== 'pages') {
        for (const item of detected.ranged) {
          const start = clamp(item.startPage ?? 0, 0, Math.max(0, first.numPages - 1));
          const end = clamp(item.endPage ?? start + 1, start + 1, first.numPages);
          const indices = Array.from({ length: end - start }, (_, i) => start + i);
          if (!indices.length) continue;
          const part = await createFromIndices(src, indices, PDFDocument);
          const bytes = await part.save({ useObjectStreams: true, addDefaultPage: false });
          partCount++;
          zip.file(`part-${String(partCount).padStart(2, '0')}-q${item.number}.pdf`, bytes);
        }
      } else {
        for (let start = 0; start < first.numPages; start += pagesPer) {
          const end = Math.min(first.numPages, start + pagesPer);
          const part = await createFromIndices(src, Array.from({ length: end - start }, (_, i) => start + i), PDFDocument);
          const bytes = await part.save({ useObjectStreams: true, addDefaultPage: false });
          partCount++;
          zip.file(`part-${String(partCount).padStart(2, '0')}-p${start + 1}-${end}.pdf`, bytes);
        }
      }

      if (partCount === 1) {
        const name = Object.keys(zip.files)[0];
        downloadBlob(await zip.file(name).async('blob'), name);
      } else {
        downloadBlob(await zip.generateAsync({ type: 'blob' }), 'megaplan-agentic-split.zip');
      }
      q('status').textContent = `Downloaded ${partCount} part(s).`;
    } catch (e) {
      q('status').textContent = 'Split failed: ' + (e.message || e);
    }
  };
}

export function mountAgenticPdfSplitter(root, tool) {
  return mountAgentic(root, tool, { notesFocus: false });
}

export function mountQuestionPaperToNotes(root, tool) {
  return mountAgentic(root, tool, { notesFocus: true });
}

/** WS-INT wires these titles via register(). */
export function register(handlers) {
  handlers['Agentic PDF Splitter'] = (root, tool) => mountAgenticPdfSplitter(root, tool);
  handlers['Question Paper to Notes AI'] = (root, tool) => mountQuestionPaperToNotes(root, tool);
}
