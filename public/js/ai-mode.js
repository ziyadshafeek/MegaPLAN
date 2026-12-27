/**
 * MegaPLAN AI Mode — plan + execute.
 *
 * Local `planRequest` builds an inspectable chain. `ai-executors.js` runs real
 * tools (merge PDFs, word count, OCR, YouTube captions, …). Hosted `/api/ai` is
 * optional refinement only — never required for the happy path.
 */
import { esc, downloadBlob, downloadText, toast } from './kit.js';
import {
  planRequest, buildIndex, planToText, draftToolSpec
} from './planner.js';
import {
  runStep, canExecute, triggerDownload, buildBatchesLocally, batchToMarkdown, countWords
} from './ai-executors.js';
import {
  listSkills, loadSkills, planWithSkills, getSkill
} from './skills.js';

const LS_SESSION = 'mp-ai-mode-session';
const LS_HISTORY = 'mp-ai-mode-history';
const HISTORY_MAX = 40;

function gen4Digit() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function getSession() {
  let s = localStorage.getItem(LS_SESSION);
  if (!s || !/^\d{4}$/.test(s)) {
    s = gen4Digit();
    localStorage.setItem(LS_SESSION, s);
  }
  return s;
}

function loadHistory() {
  try {
    const h = JSON.parse(localStorage.getItem(LS_HISTORY) || '[]');
    return Array.isArray(h) ? h.slice(-HISTORY_MAX) : [];
  } catch { return []; }
}

function saveHistory(entry) {
  const h = loadHistory();
  h.push({ ...entry, ts: Date.now(), session: getSession() });
  localStorage.setItem(LS_HISTORY, JSON.stringify(h.slice(-HISTORY_MAX)));
}

function privateKey(code) {
  return `mp-private-tools-${code}`;
}

function loadPrivate(code) {
  try {
    const list = JSON.parse(localStorage.getItem(privateKey(code)) || '[]');
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

function savePrivate(code, list) {
  localStorage.setItem(privateKey(code), JSON.stringify(list.slice(0, 40)));
}

const EXAMPLES = [
  'Make a PPT on solar energy',
  'Merge these PDFs',
  'Study notes on photosynthesis',
  'Invoice for 3 items\n\nWidget | 2 | 100\nCable | 1 | 50',
  'Research summary of the Kerala backwaters',
  'Count words in this'
];

export function mountAIMode(root, tool) {
  const sessionCode = getSession();
  const id = 'aim-' + Math.random().toString(36).slice(2, 6);

  root.innerHTML = `
  <div class="tool-pane aim-root" data-aim="${id}">
    <div class="aim-chrome">
      <div>
        <div class="tool-kicker">AI Mode</div>
        <h1>AI Mode</h1>
        <p class="lede">Attach files, write what you need done, run the plan. Session <b class="aim-code">${esc(sessionCode)}</b>.</p>
      </div>
      <div class="button-row">
        <button type="button" class="btn secondary" id="${id}-newcode">New code</button>
        <button type="button" class="btn secondary" id="${id}-history">History</button>
        <button type="button" class="btn ghost" id="${id}-clear">Clear</button>
      </div>
    </div>

    <div class="aim-layout" id="${id}-main">
      <aside class="aim-side">
        <div class="panel">
          <b>Files and links</b>
          <p class="muted">PDF, image, text, or a YouTube URL.</p>
          <div class="dropzone" id="${id}-drop" role="button" tabindex="0">
            <div>Drop files or click to choose</div>
            <input id="${id}-file" type="file" multiple class="hidden" accept="*/*">
          </div>
          <div id="${id}-filelist" class="chip-row"></div>
          <div class="field-row" style="margin-top:8px">
            <input id="${id}-yt" class="field" placeholder="https://youtube.com/watch?v=…" inputmode="url">
            <button type="button" class="btn secondary" id="${id}-yt-add">Add link</button>
          </div>
        </div>

        <div class="panel">
          <b>Request</b>
          <textarea id="${id}-prompt" class="input-area" rows="4" placeholder="Make a PPT on solar energy&#10;Merge these PDFs&#10;Study notes on photosynthesis"></textarea>
          <div class="field-row" style="margin-top:8px">
            <select id="${id}-skill" class="sel" aria-label="Skill">
              <option value="auto">Skill: Auto</option>
              <option value="none">Skill: Off (universal planner)</option>
            </select>
            <select id="${id}-mode" class="sel" aria-label="Study mode">
              <option value="auto">Auto</option>
              <option value="batch">One prompt for all questions</option>
              <option value="per">One prompt per question</option>
            </select>
          </div>
          <div class="field-row" style="margin-top:8px">
            <select id="${id}-target" class="sel" aria-label="Output target">
              <option value="file">Download here</option>
              <option value="gemini">Copy prompt for Google AI Studio</option>
              <option value="notebooklm">Copy prompt for NotebookLM</option>
              <option value="assistant">Writing assistant (if configured)</option>
              <option value="local">On this device only</option>
            </select>
          </div>
          <div class="chip-row" id="${id}-skill-chips" style="margin-top:8px"></div>
          <div class="chip-row" id="${id}-examples" style="margin-top:8px"></div>
          <div class="button-row">
            <button type="button" class="btn primary" id="${id}-run">Run</button>
            <button type="button" class="btn secondary" id="${id}-build-tool">Save as private tool</button>
            <button type="button" class="btn ghost hidden" id="${id}-stop">Stop</button>
          </div>
          <p class="note" id="${id}-plan-summary">Enter a request to preview steps.</p>
        </div>

        <div class="panel">
          <b>Private tools (code ${esc(sessionCode)})</b>
          <div id="${id}-private" class="muted" style="margin-top:8px">None saved for this code.</div>
          <div class="button-row" style="margin-top:8px">
            <button type="button" class="btn ghost" id="${id}-export-private">Export JSON</button>
            <button type="button" class="btn ghost" id="${id}-push-review">Queue for review</button>
          </div>
        </div>
      </aside>

      <section class="aim-main">
        <div class="aim-progress hidden" id="${id}-progress"><i id="${id}-bar"></i></div>
        <div class="panel aim-steps-panel">
          <b>Steps</b>
          <div id="${id}-steps" class="aim-steps"></div>
        </div>
        <div class="panel">
          <b>Output</b>
          <pre id="${id}-out" class="out" style="min-height:120px">No output yet.</pre>
          <div class="button-row" id="${id}-out-acts"></div>
        </div>
        <div class="panel" id="${id}-chat-panel">
          <b>Activity</b>
          <div id="${id}-chat" class="aim-chat"></div>
        </div>
      </section>
    </div>
  </div>
  <style>
    .aim-root { padding: 0; display: flex; flex-direction: column; gap: 0; min-height: 70vh; }
    .aim-chrome {
      display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-start; justify-content: space-between;
      padding: 14px 16px; background: var(--chrome-2); color: var(--paper); border-bottom: 1px solid var(--line);
    }
    .aim-chrome .tool-kicker { color: var(--accent-2); }
    .aim-chrome h1 { margin: 4px 0 2px; font-size: 22px; color: var(--paper); }
    .aim-chrome .lede { margin: 0; color: #cbbba8; max-width: 68ch; }
    .aim-code { color: var(--accent-2); letter-spacing: 0.08em; font-size: 1.1em; }
    .aim-chrome .btn { min-height: var(--tap); }
    .aim-layout {
      display: grid; grid-template-columns: minmax(260px, 340px) 1fr; flex: 1; min-height: 0;
      background: var(--paper);
    }
    .aim-side {
      padding: 12px; overflow: auto; display: flex; flex-direction: column; gap: 12px;
      border-right: 1px solid var(--line); background: var(--paper-2);
    }
    .aim-main {
      padding: 12px; overflow: auto; display: flex; flex-direction: column; gap: 12px; min-width: 0;
    }
    .aim-progress {
      height: 3px; background: var(--line); border-radius: 2px; overflow: hidden;
    }
    .aim-progress > i {
      display: block; height: 100%; width: 0; background: var(--accent); transition: width 160ms ease;
    }
    .aim-steps { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
    .aim-step {
      display: grid; grid-template-columns: 28px 1fr; gap: 8px; padding: 10px;
      border: 1px solid var(--line); border-radius: var(--radius); background: var(--paper);
    }
    .aim-step-n {
      width: 28px; height: 28px; border-radius: 8px; display: grid; place-items: center;
      background: var(--chrome-2); color: var(--paper); font-size: 12px; font-weight: 600;
    }
    .aim-step.is-done .aim-step-n { background: var(--good); }
    .aim-step.is-failed .aim-step-n { background: var(--danger); }
    .aim-step.is-running .aim-step-n { background: var(--accent); }
    .aim-tag {
      display: inline-block; font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em;
      padding: 2px 6px; border-radius: 4px; border: 1px solid var(--line); margin-right: 6px; color: var(--muted);
    }
    .aim-tag.auto { border-color: var(--accent); color: var(--accent); }
    .aim-tag.open { border-color: var(--accent-2); color: #8a6a20; }
    .aim-tag.done { border-color: var(--good); color: var(--good); }
    .aim-tag.failed { border-color: var(--danger); color: var(--danger); }
    .aim-step-why, .aim-step-detail { margin: 4px 0 0; font-size: 12px; color: var(--muted); }
    .aim-step-out { margin-top: 6px; font-size: 13px; }
    .aim-step-out.ok { color: var(--good); }
    .aim-step-out.bad { color: var(--danger); }
    .aim-step-pre {
      margin-top: 6px; max-height: 160px; overflow: auto; font-family: var(--mono); font-size: 12px;
      white-space: pre-wrap; background: var(--paper-2); border: 1px solid var(--line); padding: 8px; border-radius: 8px;
    }
    .aim-step-acts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
    .aim-chat { display: flex; flex-direction: column; gap: 8px; max-height: 220px; overflow: auto; margin-top: 8px; }
    .aim-bubble {
      border-radius: 12px; padding: 10px 12px; font-size: 13px; line-height: 1.45; max-width: 96%; white-space: pre-wrap;
    }
    .aim-bubble.user { align-self: flex-end; background: var(--chrome-2); color: var(--paper); }
    .aim-bubble.agent { align-self: flex-start; background: var(--paper-2); border: 1px solid var(--line); color: var(--ink); }
    .aim-bubble.tool { align-self: flex-start; background: var(--chrome); color: var(--paper); font-family: var(--mono); font-size: 12px; }
    .aim-ex, .aim-skill {
      border: 1px solid var(--line); background: var(--paper); border-radius: 8px; padding: 6px 10px;
      font-size: 12px; cursor: pointer; min-height: var(--tap); display: inline-flex; align-items: center;
    }
    .aim-ex:hover, .aim-skill:hover { border-color: var(--accent); color: var(--accent); }
    .aim-skill.is-on { border-color: var(--accent); color: var(--accent); background: var(--paper-2); }
    .hidden { display: none !important; }
    @media (max-width: 840px) {
      .aim-layout { grid-template-columns: 1fr; }
      .aim-side { border-right: 0; border-bottom: 1px solid var(--line); max-height: none; }
    }
    @media (pointer: coarse) {
      .aim-root .field, .aim-root .sel, .aim-root .input-area, .aim-root .btn { font-size: 16px; min-height: var(--tap); }
    }
  </style>
  `;

  const $ = sid => root.querySelector('#' + id + '-' + sid);
  const chatEl = $('chat');
  const stepsEl = $('steps');
  const outEl = $('out');
  const outActs = $('out-acts');
  const planSummary = $('plan-summary');
  const fileInput = $('file');
  const drop = $('drop');
  const fileListEl = $('filelist');
  const privateEl = $('private');
  const progress = $('progress');
  const bar = $('bar');

  const state = {
    files: [],
    links: [],
    tools: [],
    index: null,
    plan: null,
    results: {},
    privateTools: loadPrivate(sessionCode),
    running: false,
    abort: false
  };

  function addBubble(kind, text) {
    const d = document.createElement('div');
    d.className = 'aim-bubble ' + kind;
    d.textContent = text;
    chatEl.appendChild(d);
    chatEl.scrollTop = chatEl.scrollHeight;
  }

  function renderPrivate() {
    if (!state.privateTools.length) {
      privateEl.className = 'muted';
      privateEl.textContent = 'None saved for this code.';
      return;
    }
    privateEl.className = '';
    privateEl.innerHTML = state.privateTools.map(t => `
      <div style="padding:8px;border:1px solid var(--line);border-radius:8px;margin-bottom:6px;background:var(--paper)">
        <b>${esc(t.title)}</b><br><small class="muted">${esc(t.slug)} · ${esc(t.summary || '')}</small>
        <div class="button-row" style="margin-top:4px">
          <button type="button" class="btn ghost" data-del="${esc(t.slug)}" style="font-size:12px">Delete</button>
        </div>
      </div>
    `).join('');
    privateEl.querySelectorAll('[data-del]').forEach(b => {
      b.onclick = () => {
        state.privateTools = state.privateTools.filter(x => x.slug !== b.dataset.del);
        savePrivate(sessionCode, state.privateTools);
        renderPrivate();
      };
    });
  }

  function renderFiles() {
    fileListEl.innerHTML = [
      ...state.files.map((f, i) => `<span class="file-chip">${esc(f.name)} · ${Math.round(f.size / 1024)}KB <button type="button" data-rm="${i}" aria-label="Remove">×</button></span>`),
      ...state.links.map((u, i) => `<span class="file-chip">Link: ${esc(u.slice(0, 42))} <button type="button" data-rmyt="${i}" aria-label="Remove">×</button></span>`)
    ].join('') || '<span class="muted">No files yet</span>';
    fileListEl.querySelectorAll('[data-rm]').forEach(b => {
      b.onclick = () => { state.files.splice(Number(b.dataset.rm), 1); renderFiles(); refreshPlan(); };
    });
    fileListEl.querySelectorAll('[data-rmyt]').forEach(b => {
      b.onclick = () => { state.links.splice(Number(b.dataset.rmyt), 1); renderFiles(); refreshPlan(); };
    });
  }

  const examplesEl = $('examples');
  examplesEl.innerHTML = EXAMPLES.map(ex => `<button type="button" class="aim-ex" data-ex="${esc(ex)}">${esc(ex)}</button>`).join('');
  examplesEl.querySelectorAll('[data-ex]').forEach(b => {
    b.onclick = () => { $('prompt').value = b.dataset.ex; refreshPlan(); };
  });

  drop.addEventListener('click', () => fileInput.click());
  drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('has'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('has'));
  drop.addEventListener('drop', e => {
    e.preventDefault(); drop.classList.remove('has');
    state.files.push(...[...e.dataTransfer.files]);
    renderFiles(); refreshPlan();
  });
  fileInput.addEventListener('change', () => {
    state.files.push(...[...fileInput.files]);
    renderFiles(); refreshPlan();
  });

  $('yt-add').onclick = () => {
    const v = $('yt').value.trim();
    if (!v) return toast('Paste a link');
    state.links.push(v);
    $('yt').value = '';
    renderFiles();
    refreshPlan();
    addBubble('user', `Added link: ${v}`);
  };

  $('newcode').onclick = () => {
    if (!confirm('Generate a new 4-digit code? Private tools under the old code stay stored under that code.')) return;
    localStorage.setItem(LS_SESSION, gen4Digit());
    location.reload();
  };

  $('clear').onclick = () => {
    chatEl.innerHTML = '';
    outEl.textContent = 'No output yet.';
    outActs.innerHTML = '';
    state.results = {};
    refreshPlan();
  };

  $('history').onclick = () => {
    const h = loadHistory();
    if (!h.length) return addBubble('agent', 'No history yet.');
    addBubble('agent', 'Recent runs:\n' + h.slice(-10).map(x => `${new Date(x.ts).toLocaleTimeString()} [${x.session}] ${String(x.prompt || '').slice(0, 80)}`).join('\n'));
  };

  $('export-private').onclick = () => {
    if (!state.privateTools.length) return toast('No private tools');
    downloadText(JSON.stringify(state.privateTools, null, 2), `megaplan-private-${sessionCode}.json`, 'application/json');
  };

  $('push-review').onclick = () => {
    if (!state.privateTools.length) return toast('No private tools to push');
    if (!confirm(`Queue ${state.privateTools.length} private tool(s) for public review?`)) return;
    localStorage.setItem(`mp-review-queue-${sessionCode}`, JSON.stringify(state.privateTools));
    addBubble('agent', `Queued ${state.privateTools.length} tool(s) for review (code ${sessionCode}).`);
    toast('Queued');
  };

  function currentRequest() {
    const promptEl = $('prompt');
    const modeEl = $('mode');
    const targetEl = $('target');
    const skillEl = $('skill');
    if (!promptEl || !modeEl || !targetEl) {
      return {
        prompt: '',
        files: state.files.map(f => ({ name: f.name, size: f.size, type: f.type })),
        links: state.links.slice(),
        options: { mode: 'auto', target: 'local', skillId: 'auto', hasKey: false, includeImages: true },
        tools: state.tools,
        index: state.index || undefined
      };
    }
    return {
      prompt: promptEl.value.trim(),
      files: state.files.map(f => ({ name: f.name, size: f.size, type: f.type })),
      links: state.links.slice(),
      options: {
        mode: modeEl.value,
        target: targetEl.value,
        skillId: skillEl?.value || 'auto',
        hasKey: false,
        includeImages: true
      },
      tools: state.tools,
      index: state.index || undefined
    };
  }

  function fillSkillControls() {
    const skillEl = $('skill');
    const chips = $('skill-chips');
    if (!skillEl || !chips) return;
    const current = skillEl.value || 'auto';
    const skills = listSkills();
    skillEl.innerHTML = [
      '<option value="auto">Skill: Auto</option>',
      '<option value="none">Skill: Off (universal planner)</option>',
      ...skills.map(s => `<option value="${esc(s.id)}">${esc(s.title)}</option>`)
    ].join('');
    skillEl.value = skills.some(s => s.id === current) || current === 'none' || current === 'auto' ? current : 'auto';
    chips.innerHTML = skills.map(s =>
      `<button type="button" class="aim-skill${skillEl.value === s.id ? ' is-on' : ''}" data-skill="${esc(s.id)}" title="${esc(s.summary)}">${esc(s.title)}</button>`
    ).join('');
    chips.querySelectorAll('[data-skill]').forEach(b => {
      b.onclick = () => {
        skillEl.value = b.dataset.skill;
        const skill = getSkill(b.dataset.skill);
        if (skill?.examples?.[0] && !$('prompt').value.trim()) {
          $('prompt').value = skill.examples[0];
        }
        fillSkillControls();
        refreshPlan();
      };
    });
  }

  function refreshPlan() {
    if (!planSummary || !stepsEl || !root.isConnected) return;
    const req = currentRequest();
    if (!state.index) {
      planSummary.textContent = 'Loading tool library…';
      return;
    }
    if (!req.prompt && !req.files.length && !req.links.length) {
      state.plan = null;
      planSummary.textContent = 'Enter a request or pick a skill to preview steps.';
      stepsEl.innerHTML = '<p class="muted">No steps yet.</p>';
      return;
    }
    try {
      state.plan = planWithSkills(req) || planRequest(req);
    } catch (err) {
      state.plan = null;
      planSummary.textContent = String(err?.message || err);
      return;
    }
    const auto = state.plan.steps.filter(s => s.auto).length;
    const open = state.plan.steps.filter(s => s.action === 'open').length;
    const skillBit = state.plan.skill
      ? ` · skill <b>${esc(state.plan.skill.title)}</b>`
      : '';
    planSummary.innerHTML =
      `<b>${state.plan.steps.length}</b> step${state.plan.steps.length === 1 ? '' : 's'} · ` +
      `<b>${auto}</b> run here${open ? ` · <b>${open}</b> open a tool` : ''}${skillBit} · ` +
      esc(state.plan.summary);
    renderSteps(state.plan.steps.map(s => ({ ...s, state: 'pending', result: null })), state.plan);
  }

  function renderSteps(steps, plan) {
    if (!steps.length) {
      stepsEl.innerHTML = '<p class="muted">No steps yet.</p>';
      return;
    }
    stepsEl.innerHTML = steps.map(s => {
      const st = s.state || 'pending';
      const tag = st === 'done' ? '<span class="aim-tag done">done</span>'
        : st === 'running' ? '<span class="aim-tag auto">running</span>'
        : st === 'failed' ? '<span class="aim-tag failed">failed</span>'
        : st === 'skipped' ? '<span class="aim-tag">skipped</span>'
        : s.auto ? '<span class="aim-tag auto">run</span>'
        : s.action === 'open' ? '<span class="aim-tag open">open</span>'
        : '<span class="aim-tag">you</span>';
      const res = s.result;
      return `
      <article class="aim-step is-${st}" data-step="${esc(s.id || '')}">
        <div class="aim-step-n">${s.n ?? '·'}</div>
        <div>
          <div>${tag}<strong>${esc(s.title || '')}</strong>${s.toolTitle && s.toolTitle !== s.title ? ` <span class="muted">· ${esc(s.toolTitle)}</span>` : ''}</div>
          ${s.why ? `<p class="aim-step-why">${esc(s.why)}</p>` : ''}
          ${res ? `<div class="aim-step-out ${res.ok ? 'ok' : 'bad'}">${esc(res.summary || '')}</div>` : ''}
          ${res?.text ? `<pre class="aim-step-pre">${esc(String(res.text).slice(0, 4000))}${String(res.text).length > 4000 ? '\n…' : ''}</pre>` : ''}
          <div class="aim-step-acts" data-acts></div>
        </div>
      </article>`;
    }).join('');

    for (const node of stepsEl.querySelectorAll('.aim-step')) {
      const step = steps.find(s => s.id === node.dataset.step);
      if (!step) continue;
      const acts = node.querySelector('[data-acts]');
      const add = (label, fn, cls = 'btn ghost') => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = cls;
        b.style.fontSize = '12px';
        b.textContent = label;
        b.onclick = fn;
        acts.appendChild(b);
      };
      if (step.tool && step.action === 'open') add('Open tool', () => openTool(step.tool), 'btn secondary');
      if (step.result?.text) {
        add('Copy', async () => {
          try { await navigator.clipboard.writeText(String(step.result.text)); toast('Copied'); }
          catch { toast('Copy blocked'); }
        });
      }
      if (step.state === 'failed' && step.auto) {
        add('Retry', () => retryStep(step, plan));
      }
    }
  }

  function openTool(slug) {
    history.pushState({}, '', `/tools/${encodeURIComponent(slug)}`);
    window.dispatchEvent(new Event('popstate'));
  }

  function setRunning(on) {
    state.running = on;
    $('run').disabled = on;
    $('stop').classList.toggle('hidden', !on);
    progress.classList.toggle('hidden', !on);
  }

  function setProgress(pct) {
    bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  }


  // AI decides the tools, Codex-style: ask /api/ai-mode for ONE next action,
  // run it with the real executors, report the result, ask again.
  // Returns true if the AI loop handled the run; false to fall back to the
  // local planner (hosted AI unconfigured/unavailable).
  async function aiExecute(prompt) {
    const history = [];
    const steps = [];
    state.results = {};
    for (let turn = 0; turn < 8; turn++) {
      if (state.abort) break;
      let decision;
      try {
        const r = await fetch('/api/ai-mode', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt,
            files: state.files.map(f => ({ name: f.name, type: f.type, size: f.size })),
            links: state.links.slice(),
            history
          })
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok || !data.ok) {
          if (turn === 0) return false; // fall back to local planner
          addBubble('agent', data.error || 'AI Mode stopped unexpectedly.');
          break;
        }
        decision = data;
      } catch {
        if (turn === 0) return false;
        addBubble('agent', 'Connection lost during AI Mode run.');
        break;
      }
      if (decision.action === 'finish') {
        addBubble('agent', decision.summary || 'Done.');
        outEl.textContent = decision.summary || outEl.textContent;
        break;
      }
      if (decision.action === 'ask') {
        addBubble('agent', decision.question || 'I need a bit more detail.');
        break;
      }
      if (decision.action !== 'run' || !canExecute(decision.executor)) {
        if (turn === 0) return false;
        addBubble('agent', 'AI chose a tool that cannot run here. Stopping.');
        break;
      }
      const step = {
        id: 'ai-' + (turn + 1),
        n: turn + 1,
        title: decision.title || decision.executor,
        why: decision.why || '',
        executor: decision.executor,
        params: decision.params || {},
        auto: true,
        state: 'running',
        result: null
      };
      steps.push(step);
      renderSteps(steps, state.plan);
      setProgress(Math.round(((turn + 1) / 8) * 100));
      addBubble('tool', `Running: ${step.title}`);
      let result;
      try {
        result = await runStep(step, {
          files: state.files,
          tools: state.tools,
          plan: state.plan,
          steps,
          prompt,
          results: state.results,
          onStatus: msg => { planSummary.textContent = msg; }
        });
      } catch (err) {
        result = { ok: false, summary: String(err?.message || err) };
      }
      state.results[step.id] = result;
      step.result = result;
      step.state = result.ok ? 'done' : (result.skipped ? 'skipped' : 'failed');
      renderSteps(steps, state.plan);
      addBubble('agent', result.summary || (result.ok ? 'Done.' : 'Failed.'));
      history.push({
        title: step.title,
        executor: step.executor,
        ok: Boolean(result.ok),
        summary: result.summary || '',
        text: result.text ? String(result.text).slice(0, 3000) : ''
      });
    }
    collectOutput(steps);
    return true;
  }

  async function execute() {
    if (state.running) return;
    if (!state.plan) refreshPlan();
    if (!state.plan) return toast('Add a request, file, or link');

    const prompt = $('prompt').value.trim();
    addBubble('user', prompt || '(files or links only)');
    saveHistory({
      prompt,
      mode: $('mode').value,
      target: $('target').value,
      files: state.files.map(f => f.name),
      links: state.links.slice()
    });

    state.abort = false;
    state.results = {};
    setRunning(true);
    setProgress(0);

    // AI-first: the model decides which tools to chain. Local planner is
    // only the fallback when hosted AI is unconfigured/unavailable.
    if (await aiExecute(prompt)) {
      setProgress(100);
      setTimeout(() => setProgress(0), 500);
      setRunning(false);
      return;
    }
    addBubble('agent', 'Hosted AI unavailable — running the local planner instead.');

    const steps = state.plan.steps.map(s => ({ ...s, state: 'pending', result: null }));
    renderSteps(steps, state.plan);
    addBubble('agent', planToText(state.plan));

    // Surface honest gaps before running — never report downloaders as success.
    for (const gap of state.plan.gaps || []) {
      addBubble('agent', gap.message);
    }

    const ctx = {
      files: state.files,
      tools: state.tools,
      plan: state.plan,
      steps: state.plan.steps,
      prompt,
      results: state.results,
      onStatus: msg => { planSummary.textContent = msg; }
    };

    const runnable = steps.filter(s => s.auto && canExecute(s.executor));
    let done = 0;
    for (const step of runnable) {
      if (state.abort) break;
      const live = steps.find(s => s.id === step.id);
      live.state = 'running';
      renderSteps(steps, state.plan);
      setProgress(Math.round((done / Math.max(1, runnable.length)) * 100));
      addBubble('tool', `Running: ${step.title}`);
      let result;
      try {
        result = await runStep(step, { ...ctx, results: state.results });
      } catch (err) {
        result = { ok: false, summary: String(err?.message || err) };
      }
      if (state.abort && !result.ok) result = { ...result, summary: 'Stopped at your request.' };
      state.results[step.id] = result;
      live.result = result;
      live.state = result.ok ? 'done' : (result.skipped ? 'skipped' : 'failed');
      done++;
      renderSteps(steps, state.plan);
      addBubble(result.ok ? 'agent' : 'agent', result.summary || (result.ok ? 'Done.' : 'Failed.'));
    }

    if (state.abort) {
      for (const s of steps) {
        if (s.state === 'pending' || s.state === 'running') s.state = 'skipped';
      }
      renderSteps(steps, state.plan);
    }

    // Mark open-only steps so the user can jump to studios.
    for (const s of steps) {
      if (!s.auto && s.action === 'open' && s.state === 'pending') {
        s.state = 'pending';
      }
    }

    collectOutput(steps);
    setProgress(100);
    setTimeout(() => setProgress(0), 500);
    setRunning(false);
  }

  function collectOutput(steps) {
    const texts = [];
    const artifacts = [];
    let prompts = null;
    for (const step of steps) {
      const r = state.results[step.id];
      if (!r) continue;
      if (r.text) texts.push(`## ${step.title}\n\n${r.text}`);
      if (r.artifact) artifacts.push(r.artifact);
      if (r.prompts) prompts = r.prompts;
      if (typeof r.words === 'number') texts.push(`Word count: ${r.words}`);
    }
    const body = texts.join('\n\n---\n\n') || (artifacts.length
      ? artifacts.map(a => `${a.name} (${Math.round((a.size || 0) / 1024)} KB)`).join('\n')
      : 'No text output. Open any remaining tool steps, or attach the files listed above.');
    outEl.textContent = body;
    outActs.innerHTML = '';
    if (texts.length || artifacts.length) {
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn secondary';
      copyBtn.textContent = 'Copy output';
      copyBtn.onclick = async () => {
        try { await navigator.clipboard.writeText(body); toast('Copied'); }
        catch { toast('Copy blocked'); }
      };
      outActs.appendChild(copyBtn);
      const dl = document.createElement('button');
      dl.type = 'button';
      dl.className = 'btn ghost';
      dl.textContent = 'Download .txt';
      dl.onclick = () => downloadText(body, `megaplan-ai-mode-${sessionCode}.txt`, 'text/plain');
      outActs.appendChild(dl);
    }
    if (prompts) {
      const target = $('target').value;
      const key = ['notebooklm', 'assistant', 'gemini'].includes(target) ? target : 'gemini';
      const pack = prompts[key] || prompts.gemini;
      if (pack) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn secondary';
        b.textContent = 'Copy prompt';
        b.onclick = async () => {
          try { await navigator.clipboard.writeText(pack); toast('Copied'); }
          catch { toast('Copy blocked'); }
        };
        outActs.appendChild(b);
      }
    }
  }

  async function retryStep(step, plan) {
    const ctx = {
      files: state.files,
      tools: state.tools,
      plan,
      steps: plan?.steps || [],
      prompt: $('prompt').value.trim(),
      results: state.results
    };
    const steps = (plan?.steps || []).map(s => ({
      ...s,
      state: s.id === step.id ? 'running' : (state.results[s.id] ? (state.results[s.id].ok ? 'done' : 'failed') : 'pending'),
      result: state.results[s.id] || null
    }));
    renderSteps(steps, plan);
    const result = await runStep(step, ctx);
    state.results[step.id] = result;
    const i = steps.findIndex(s => s.id === step.id);
    steps[i] = { ...steps[i], result, state: result.ok ? 'done' : 'failed' };
    renderSteps(steps, plan);
    collectOutput(steps);
  }

  $('run').onclick = execute;
  $('stop').onclick = () => { state.abort = true; toast('Stopping…'); };
  $('mode').onchange = refreshPlan;
  $('target').onchange = refreshPlan;
  $('skill').onchange = () => { fillSkillControls(); refreshPlan(); };
  $('prompt').addEventListener('input', () => {
    clearTimeout(state._planTimer);
    state._planTimer = setTimeout(refreshPlan, 220);
  });
  $('prompt').addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); execute(); }
  });

  $('build-tool').onclick = () => {
    const prompt = $('prompt').value.trim() || 'Custom workflow from uploaded files';
    const built = draftToolSpec({
      prompt,
      files: state.files,
      links: state.links,
      topic: prompt.slice(0, 60),
      options: { mode: 'auto', target: 'file', hasKey: false, includeImages: true, depth: 8, language: null },
      verbs: [], formats: [], subjects: [], youtube: [], webLinks: [], kinds: [], hasKind: () => false,
      text: prompt.toLowerCase(), words: [], place: null, language: null, say: () => false, any: () => false, tools: state.tools,
      genericVerbs: [], conversion: null
    });
    state.privateTools.push(built);
    savePrivate(sessionCode, state.privateTools);
    renderPrivate();
    addBubble('agent', `Saved “${built.title}” (${built.slug}) for code ${sessionCode}.`);
    outEl.textContent = JSON.stringify(built, null, 2);
  };

  // Load inventory
  async function loadTools() {
    try {
      const cached = localStorage.getItem('mp-tools-list');
      if (cached) {
        const list = JSON.parse(cached);
        if (Array.isArray(list) && list.length) state.tools = list;
      }
    } catch { /* ignore */ }
    try {
      const r = await fetch('/data/tools.json');
      const j = await r.json();
      if (Array.isArray(j) && j.length) {
        state.tools = j;
        localStorage.setItem('mp-tools-list', JSON.stringify(j.slice(0, 700)));
      }
    } catch { /* keep cache */ }
    await loadSkills();
    fillSkillControls();
    state.index = buildIndex(state.tools);
    planSummary.textContent = `${state.tools.length} tools · ${listSkills().length} skills loaded.`;
    refreshPlan();
  }

  addBubble('agent', `Session ${sessionCode}. Pick a skill or write a request, attach files if needed, press Run.`);
  try {
    const prefill = sessionStorage.getItem('mp-aim-prefill');
    if (prefill) {
      sessionStorage.removeItem('mp-aim-prefill');
      $('prompt').value = prefill;
    }
  } catch { /* ignore */ }
  renderPrivate();
  renderFiles();
  fillSkillControls();
  loadTools();
}

// Re-export helpers useful to tests / other modules
export { countWords, planRequest, buildIndex };
