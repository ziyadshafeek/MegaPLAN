/**
 * MegaPLAN AI skills — reusable job packs for AI Mode (and Wiki Agent hints).
 *
 * Format (public/data/skills.json):
 *   id, title, summary, when{any,verbs,needsFiles,score}, steps[], tools[], output, sources, examples
 *
 * Steps map to executors in ai-executors.js. Add a skill by appending JSON;
 * add a new executor only when an existing one cannot produce the output.
 */
import { canRun, normalizeRequest } from './planner.js';

/** Inlined fallback so Node tests and first paint work without a fetch. */
export const SKILLS_FALLBACK = {
  version: 1,
  skills: null // filled after load; see ensureSkills()
};

let _registry = null;

export function setSkillsRegistry(data) {
  if (!data || !Array.isArray(data.skills)) throw Error('skills registry must include a skills array');
  _registry = { version: data.version || 1, updated: data.updated || null, skills: data.skills.slice() };
  SKILLS_FALLBACK.skills = _registry.skills;
  return _registry;
}

export function listSkills() {
  ensureBuiltin();
  return (_registry || SKILLS_FALLBACK).skills.slice();
}

export function getSkill(id) {
  if (!id || id === 'auto' || id === 'none') return null;
  return listSkills().find(s => s.id === id) || null;
}

function ensureBuiltin() {
  if (_registry?.skills?.length) return;
  // Sync require of JSON is unavailable in the browser; fetch fills this later.
  // Until then use the minimal embedded set for matching/planning.
  if (!SKILLS_FALLBACK.skills) {
    SKILLS_FALLBACK.skills = EMBEDDED_SKILLS;
  }
  if (!_registry) _registry = { version: 1, skills: SKILLS_FALLBACK.skills };
}

/** Embedded copy kept in sync with public/data/skills.json for offline/sync planning. */
export const EMBEDDED_SKILLS = [
  {
    id: 'presentation',
    title: 'Presentation (PPT)',
    summary: 'Research a topic from Wikipedia and download a PowerPoint with sources.',
    when: { any: ['ppt', 'pptx', 'powerpoint', 'presentation', 'slide deck', 'slides', 'slide'], verbs: ['make', 'create', 'build', 'generate', 'prepare', 'need', 'want', 'give', 'download'], score: 12 },
    steps: [
      { executor: 'research', title: 'Search Wikipedia and open sources', stage: 'gather', fromTopic: true },
      { executor: 'article', title: 'Fetch article text', stage: 'gather', fromTopic: true },
      { executor: 'presentation', title: 'Create the .pptx', stage: 'output', fromTopic: true }
    ],
    tools: ['presentation-creator'],
    output: { kind: 'file', ext: 'pptx' },
    sources: ['wikipedia'],
    examples: ['Make a PPT on solar energy', 'Create a 5-slide presentation about Kerala']
  },
  {
    id: 'pdf-process',
    title: 'PDF processing',
    summary: 'Merge, split, compress, rotate, or extract text from attached PDFs.',
    when: { any: ['pdf', 'pdfs', 'merge pdf', 'split pdf', 'compress pdf', 'rotate pdf'], verbs: ['merge', 'split', 'compress', 'rotate', 'extract', 'combine', 'join', 'read'], needsFiles: ['pdf'], score: 10 },
    steps: [{ executor: 'pdf-skill', title: 'Run PDF job', stage: 'transform' }],
    tools: ['merge-pdfs', 'split-pdf', 'compress-pdf', 'pdf-to-text'],
    output: { kind: 'file', ext: 'pdf' },
    sources: [],
    examples: ['Merge these PDFs', 'Extract text from this PDF']
  },
  {
    id: 'study-notes',
    title: 'Study notes',
    summary: 'Turn a topic, PDF, or pasted text into structured study notes and flashcards.',
    when: { any: ['study notes', 'study guide', 'flashcards', 'revision notes', 'lecture notes', 'notes on', 'notes from'], verbs: ['make', 'create', 'generate', 'write', 'prepare', 'summarise', 'summarize'], score: 9 },
    steps: [
      { executor: 'research', title: 'Gather open sources when needed', stage: 'gather', fromTopic: true, optionalWhenFiles: true },
      { executor: 'file-read', title: 'Read attached text', stage: 'gather', whenFiles: ['text', 'csv', 'json'] },
      { executor: 'pdf-read', title: 'Read attached PDF', stage: 'gather', whenFiles: ['pdf'] },
      { executor: 'study-notes', title: 'Build study notes', stage: 'output' }
    ],
    tools: ['study-guide-maker', 'agentic-pdf-splitter'],
    output: { kind: 'text', ext: 'md' },
    sources: ['wikipedia'],
    examples: ['Study notes on photosynthesis', 'Flashcards from this PDF']
  },
  {
    id: 'resume',
    title: 'Resume / CV',
    summary: 'Turn pasted experience into a clean one-page resume PDF.',
    when: { any: ['resume', 'cv', 'curriculum vitae', 'résumé'], verbs: ['make', 'create', 'build', 'generate', 'write', 'draft', 'prepare'], score: 11 },
    steps: [
      { executor: 'file-read', title: 'Read attached draft', stage: 'gather', whenFiles: ['text'] },
      { executor: 'resume-pdf', title: 'Build resume PDF', stage: 'output' }
    ],
    tools: [],
    output: { kind: 'file', ext: 'pdf' },
    sources: [],
    examples: ['Make a resume\n\nName: Ada Lovelace\nSummary: Analyst\nExperience: Engine Co — Engineer (1833–1852)\nSkills: Math, notation']
  },
  {
    id: 'invoice',
    title: 'Invoice',
    summary: 'Build an invoice PDF from line items (Description | Qty | Rate).',
    when: { any: ['invoice', 'bill', 'quotation', 'quote', 'proforma'], verbs: ['make', 'create', 'build', 'generate', 'prepare', 'write'], score: 11 },
    steps: [
      { executor: 'file-read', title: 'Read attached items', stage: 'gather', whenFiles: ['text', 'csv'] },
      { executor: 'invoice-pdf', title: 'Build invoice PDF', stage: 'output' }
    ],
    tools: ['invoice-maker', 'invoice-pdf-maker'],
    output: { kind: 'file', ext: 'pdf' },
    sources: [],
    examples: ['Invoice for 3 items\n\nWidget | 2 | 100\nCable | 1 | 50']
  },
  {
    id: 'csv-analyze',
    title: 'CSV / data analysis',
    summary: 'Profile a CSV: columns, row counts, numeric stats, and a cleaned download.',
    when: { any: ['csv', 'tsv', 'spreadsheet', 'analyze data', 'analyse data', 'data analysis', 'column stats'], verbs: ['analyze', 'analyse', 'profile', 'summarise', 'summarize', 'clean', 'inspect'], needsFiles: ['csv', 'sheet', 'json'], score: 10 },
    steps: [
      { executor: 'file-read', title: 'Read the data file', stage: 'gather', whenFiles: ['csv', 'sheet', 'json', 'text'] },
      { executor: 'csv-analyze', title: 'Analyze columns and stats', stage: 'output' }
    ],
    tools: ['csv-previewer', 'csv-cleaner', 'csv-to-json'],
    output: { kind: 'text', ext: 'md' },
    sources: [],
    examples: ['Analyze this CSV', 'Clean and summarize the spreadsheet']
  },
  {
    id: 'image-edit',
    title: 'Image editing',
    summary: 'Resize, rotate, or grayscale an attached image and download the result.',
    when: { any: ['image', 'photo', 'picture', 'jpg', 'jpeg', 'png', 'webp', 'resize', 'crop', 'grayscale', 'greyscale', 'rotate image'], verbs: ['resize', 'rotate', 'crop', 'compress', 'convert', 'edit', 'make'], needsFiles: ['image'], score: 9 },
    steps: [{ executor: 'image-edit', title: 'Edit the image', stage: 'output' }],
    tools: ['image-resizer', 'image-cropper', 'image-compressor'],
    output: { kind: 'file', ext: 'png' },
    sources: [],
    examples: ['Resize this image to 800px wide', 'Grayscale this photo']
  },
  {
    id: 'research-summary',
    title: 'Research summary',
    summary: 'Look up a topic on Wikipedia and return a sourced summary.',
    when: { any: ['research', 'summarise', 'summarize', 'summary of', 'tell me about', 'what is', 'who is', 'wikipedia', 'report on', 'brief on'], verbs: ['research', 'summarise', 'summarize', 'explain', 'find', 'look up'], score: 8 },
    steps: [
      { executor: 'research', title: 'Search Wikipedia', stage: 'gather', fromTopic: true },
      { executor: 'article', title: 'Fetch full extract', stage: 'gather', fromTopic: true },
      { executor: 'research-summary', title: 'Write sourced summary', stage: 'output' }
    ],
    tools: [],
    output: { kind: 'text', ext: 'md' },
    sources: ['wikipedia'],
    examples: ['Research summary of the Kerala backwaters', 'Summarize photosynthesis from Wikipedia']
  }
];

SKILLS_FALLBACK.skills = EMBEDDED_SKILLS;

/**
 * Load skills from /data/skills.json when available (browser). Safe to call many times.
 */
export async function loadSkills(fetchImpl = globalThis.fetch) {
  ensureBuiltin();
  if (typeof fetchImpl !== 'function') return listSkills();
  try {
    const res = await fetchImpl('/data/skills.json', { cache: 'no-store' });
    if (!res.ok) return listSkills();
    const data = await res.json();
    if (Array.isArray(data?.skills) && data.skills.length) setSkillsRegistry(data);
  } catch { /* keep embedded */ }
  return listSkills();
}

function hasFileKinds(ctx, kinds = []) {
  if (!kinds?.length) return true;
  const set = new Set((ctx.files || []).map(f => f.kind));
  return kinds.some(k => set.has(k));
}

/**
 * Score how well a skill matches the normalized request.
 * @returns {{ skill, score, evidence } | null}
 */
export function scoreSkill(skill, ctx) {
  if (!skill?.when) return null;
  const prompt = String(ctx.prompt || '').toLowerCase();
  const evidence = [];
  let score = 0;
  const needles = skill.when.any || [];
  const hitAny = needles.filter(n => prompt.includes(String(n).toLowerCase()));
  if (!hitAny.length) return null;
  evidence.push(`matched: ${hitAny.slice(0, 3).join(', ')}`);
  score += (skill.when.score || 5) + hitAny.length;

  const verbs = skill.when.verbs || [];
  if (verbs.length) {
    const hitVerb = verbs.some(v => new RegExp(`\\b${escapeRe(v)}\\b`, 'i').test(prompt));
    if (hitVerb) {
      score += 2;
      evidence.push('verb matched');
    } else if (skill.id === 'presentation' || skill.id === 'resume' || skill.id === 'invoice') {
      // These usually need an action verb; soft-penalize but still allow noun-only picks.
      score -= 1;
    }
  }

  if (skill.when.needsFiles?.length) {
    // Auto-match only when the expected file kind is attached; manual pick still works.
    if (!hasFileKinds(ctx, skill.when.needsFiles)) return null;
    score += 3;
    evidence.push('required file kind present');
  }

  // Avoid stealing pure PDF merge when presentation keywords absent — already handled by needles.
  // Prefer presentation over research when both match.
  return { skill, score, evidence };
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Auto-pick the best skill, or null when nothing clear.
 */
export function matchSkill(raw = {}, { minScore = 8 } = {}) {
  const ctx = normalizeRequest(raw);
  ensureBuiltin();
  let best = null;
  for (const skill of listSkills()) {
    const hit = scoreSkill(skill, ctx);
    if (!hit) continue;
    if (!best || hit.score > best.score) best = hit;
  }
  if (!best || best.score < minScore) return null;
  return best;
}

/**
 * Resolve which skill to use: explicit id, auto match, or none.
 */
export function resolveSkill(raw = {}) {
  const id = raw.options?.skillId || raw.skillId || 'auto';
  if (id === 'none' || id === '') return null;
  if (id && id !== 'auto') {
    const skill = getSkill(id);
    return skill ? { skill, score: 99, evidence: ['user selected'], source: 'manual' } : null;
  }
  const hit = matchSkill(raw);
  return hit ? { ...hit, source: 'auto' } : null;
}

function topicFrom(ctx) {
  return String(ctx.topic || extractTopicHint(ctx.prompt) || ctx.prompt || '').trim().slice(0, 150);
}

function extractTopicHint(prompt) {
  const p = String(prompt || '');
  const m = p.match(/\b(?:on|about|covering|regarding|of|for)\s+(.+)$/i);
  if (m?.[1]) {
    return m[1]
      .replace(/\b(?:with|in)\s+\d+\s+slides?\b.*$/i, '')
      .replace(/[.!?]+$/, '')
      .trim()
      .slice(0, 150);
  }
  return p
    .replace(/\b(?:please|make|create|generate|build|prepare|need|want|give|download|a|an|me|pptx?|power\s*point|presentation|slide\s*deck|slides?|study notes?|flashcards?|resume|cv|invoice|research summary|summarise|summarize|wikipedia)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150);
}

function makeStep(partial, n) {
  const executor = partial.executor || null;
  const auto = Boolean(executor) && canRun(executor);
  return {
    id: `s${n}`,
    n,
    stage: partial.stage || 'transform',
    executor,
    kind: 'skill',
    title: partial.title || executor || 'Step',
    detail: partial.detail || '',
    tool: partial.tool || null,
    toolTitle: partial.toolTitle || null,
    category: partial.category || null,
    action: auto ? 'run' : 'open',
    input: partial.input || 'request',
    params: partial.params || {},
    why: partial.why || '',
    status: 'pending',
    result: null,
    auto,
    requires: partial.requires || [],
    outputKind: partial.outputKind || 'text',
    optional: Boolean(partial.optional)
  };
}

function detectPdfOp(prompt) {
  const p = String(prompt || '').toLowerCase();
  if (/\b(merge|combine|join)\b/.test(p)) return 'merge';
  if (/\b(split|cut|separate)\b/.test(p)) return 'split';
  if (/\b(compress|shrink|smaller)\b/.test(p)) return 'compress';
  if (/\b(rotate)\b/.test(p)) return 'rotate';
  if (/\b(extract|read|text|to text)\b/.test(p)) return 'text';
  if (/\b(count pages?)\b/.test(p)) return 'count';
  return 'text';
}

/**
 * Build a planner-compatible plan from a skill definition.
 */
export function buildSkillPlan(raw = {}, skillOrId) {
  const skill = typeof skillOrId === 'string' ? getSkill(skillOrId) : skillOrId;
  if (!skill) return null;
  const ctx = normalizeRequest(raw);
  const topic = topicFrom(ctx);
  const gatherIds = [];
  const steps = [];
  let n = 0;

  for (const tmpl of skill.steps || []) {
    if (tmpl.whenFiles?.length && !hasFileKinds(ctx, tmpl.whenFiles)) continue;
    if (tmpl.optionalWhenFiles && ctx.files?.length) continue;

    if (tmpl.executor === 'file-read' || tmpl.executor === 'pdf-read') {
      const kinds = tmpl.whenFiles || (tmpl.executor === 'pdf-read' ? ['pdf'] : ['text', 'csv', 'json']);
      for (const f of ctx.files || []) {
        if (!kinds.includes(f.kind) && !(tmpl.executor === 'pdf-read' && f.kind === 'pdf')) continue;
        if (tmpl.executor === 'pdf-read' && f.kind !== 'pdf') continue;
        if (tmpl.executor === 'file-read' && f.kind === 'pdf') continue;
        const s = makeStep({
          executor: tmpl.executor,
          title: `${tmpl.title || 'Read'} “${f.name}”`,
          stage: 'gather',
          params: { fileIndex: f.index, name: f.name },
          why: 'Attached file feeds later skill steps.',
          outputKind: 'text'
        }, ++n);
        steps.push(s);
        gatherIds.push(s.id);
      }
      continue;
    }

    if (tmpl.executor === 'pdf-skill') {
      const op = detectPdfOp(ctx.prompt);
      const s = makeStep({
        executor: 'pdf-ops',
        title: op === 'text' ? 'Extract PDF text' : `${op[0].toUpperCase()}${op.slice(1)} PDFs`,
        stage: 'transform',
        params: { op, fileIndexes: (ctx.files || []).map(f => f.index) },
        why: 'PDF skill maps your request onto a real pdf-lib operation.',
        outputKind: op === 'text' || op === 'count' ? 'text' : 'file'
      }, ++n);
      steps.push(s);
      continue;
    }

    const params = { ...(tmpl.params || {}) };
    if (tmpl.fromTopic || ['research', 'article', 'presentation', 'research-summary', 'study-notes'].includes(tmpl.executor)) {
      params.query = params.query || topic;
      params.topic = params.topic || topic;
      params.language = ctx.options.language || 'en';
    }
    if (tmpl.executor === 'presentation') {
      params.topic = topic;
      const slideMatch = ctx.prompt.match(/\b(\d+)\s+slides?\b/i);
      if (slideMatch) params.slideCount = Math.max(3, Math.min(8, Number(slideMatch[1])));
    }

    const s = makeStep({
      executor: tmpl.executor,
      title: tmpl.title || tmpl.executor,
      stage: tmpl.stage || 'transform',
      params,
      why: `Skill “${skill.title}”: ${skill.summary}`,
      outputKind: skill.output?.kind === 'file' && tmpl.stage === 'output' ? 'file' : 'text',
      requires: tmpl.stage === 'output' ? gatherIds.slice() : [],
      optional: Boolean(tmpl.optional)
    }, ++n);
    steps.push(s);
    if (s.stage === 'gather') gatherIds.push(s.id);
  }

  if (!steps.length) {
    steps.push(makeStep({
      executor: 'new-tool',
      title: `Skill “${skill.title}” needs more input`,
      stage: 'output',
      params: {},
      why: 'Attach the expected files or add details in the request.',
      outputKind: 'text',
      auto: false
    }, 1));
    steps[0].auto = false;
    steps[0].action = 'open';
  }

  const sourcesNote = (skill.sources || []).length
    ? `Uses ${skill.sources.join(', ')} when the skill needs current information.`
    : 'Runs on this device with your files.';

  return {
    version: 2,
    id: `skill-${skill.id}-${steps.length}`,
    created: Date.now(),
    skill: { id: skill.id, title: skill.title, summary: skill.summary, source: raw._skillSource || 'auto' },
    request: {
      prompt: ctx.prompt,
      topic,
      place: ctx.place,
      language: ctx.options.language,
      files: ctx.files.map(f => ({ name: f.name, kind: f.kind, size: f.size })),
      links: ctx.links.map(l => ({ url: l.url, kind: l.kind })),
      options: { ...ctx.options, skillId: skill.id }
    },
    intents: [{ id: `skill:${skill.id}`, label: skill.title, score: 99, evidence: ['skill pack'] }],
    gaps: [],
    steps,
    notes: [sourcesNote, skill.summary],
    alsoMatched: [],
    library: (skill.tools || []).map(slug => ({ slug, title: slug, category: 'Skills', status: 'live', description: '', score: 1, matched: [], bespoke: false })),
    needsNewTool: false,
    newTool: null,
    prompts: null,
    summary: `${skill.title}: ${skill.summary}`,
    stats: {
      steps: steps.length,
      auto: steps.filter(s => s.auto).length,
      manual: steps.filter(s => !s.auto).length,
      capabilities: new Set(steps.map(s => s.executor).filter(Boolean)).size,
      tools: 0,
      librarySize: 0,
      skill: skill.id
    }
  };
}

/**
 * Prefer a skill plan when one is selected or clearly matched; otherwise null
 * so the universal planner can run.
 */
export function planWithSkills(raw = {}) {
  const resolved = resolveSkill(raw);
  if (!resolved?.skill) return null;
  raw._skillSource = resolved.source;
  return buildSkillPlan(raw, resolved.skill);
}

/** Short Wiki / Self Agent prompt starters from skill examples. */
export function skillPromptHints(limit = 6) {
  return listSkills()
    .flatMap(s => (s.examples || []).slice(0, 1).map(ex => ({ skillId: s.id, title: s.title, prompt: ex })))
    .slice(0, limit);
}
