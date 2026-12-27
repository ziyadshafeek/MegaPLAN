/**
 * AI Mode skills — registry shape, matching, plans, and skill executors.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import {
  listSkills, getSkill, matchSkill, buildSkillPlan, planWithSkills, EMBEDDED_SKILLS, setSkillsRegistry
} from '../public/js/skills.js';
import { IMPLEMENTED_EXECUTORS, canRun } from '../public/js/planner.js';
import { canExecute, runStep, EXECUTOR_NAMES } from '../public/js/ai-executors.js';

const root = new URL('../', import.meta.url);
const json = JSON.parse(fs.readFileSync(new URL('public/data/skills.json', root), 'utf8'));
assert.ok(Array.isArray(json.skills) && json.skills.length >= 8, 'skills.json should list the starter packs');
setSkillsRegistry(json);

const ids = listSkills().map(s => s.id);
for (const id of [
  'presentation', 'pdf-process', 'study-notes', 'resume', 'invoice',
  'csv-analyze', 'image-edit', 'research-summary'
]) {
  assert.ok(ids.includes(id), `missing skill ${id}`);
  const skill = getSkill(id);
  assert.ok(skill.title && skill.summary && Array.isArray(skill.steps), `${id} shape`);
  assert.ok(skill.steps.every(st => st.executor), `${id} steps need executors`);
}

assert.equal(EMBEDDED_SKILLS.length, json.skills.length, 'embedded skills stay in sync with JSON');

const ppt = matchSkill({ prompt: 'Make a PPT on solar energy in India' });
assert.equal(ppt?.skill?.id, 'presentation');
const pptPlan = buildSkillPlan({ prompt: 'Make a PPT on solar energy in India' }, 'presentation');
assert.ok(pptPlan.skill.id === 'presentation');
assert.ok(pptPlan.steps.some(s => s.executor === 'research' && s.auto));
assert.ok(pptPlan.steps.some(s => s.executor === 'presentation' && s.auto));

const invoicePlan = planWithSkills({
  prompt: 'Invoice for 2 items\n\nWidget | 2 | 100\nCable | 1 | 50',
  options: { skillId: 'invoice' }
});
assert.equal(invoicePlan.skill.id, 'invoice');
assert.ok(invoicePlan.steps.some(s => s.executor === 'invoice-pdf'));

const resumePlan = planWithSkills({
  prompt: 'Make a resume\n\nName: Ada Lovelace\nSummary: Analyst\nExperience: Engine Co — Engineer\nSkills: Math',
  options: { skillId: 'resume' }
});
assert.ok(resumePlan.steps.some(s => s.executor === 'resume-pdf'));

const research = matchSkill({ prompt: 'Research summary of the Kerala backwaters' });
assert.equal(research?.skill?.id, 'research-summary');

const words = matchSkill({ prompt: 'count words in this' });
assert.equal(words, null, 'word count must not steal a skill pack');

const mergeNoFile = matchSkill({ prompt: 'merge these pdfs' });
assert.equal(mergeNoFile, null, 'pdf skill auto-match needs attached PDFs');

const mergeWithFile = matchSkill({
  prompt: 'merge these pdfs',
  files: [
    { name: 'a.pdf', type: 'application/pdf', size: 10 },
    { name: 'b.pdf', type: 'application/pdf', size: 10 }
  ]
});
assert.equal(mergeWithFile?.skill?.id, 'pdf-process');

for (const name of [
  'study-notes', 'resume-pdf', 'invoice-pdf', 'csv-analyze', 'image-edit', 'research-summary'
]) {
  assert.ok(IMPLEMENTED_EXECUTORS.includes(name), `planner missing ${name}`);
  assert.ok(canRun(name));
  assert.ok(canExecute(name), `executor missing ${name}`);
  assert.ok(EXECUTOR_NAMES.includes(name));
}

const inv = await runStep(
  { id: 's1', executor: 'invoice-pdf', params: {} },
  { prompt: 'Invoice\n\nWidget | 2 | 100\nCable | 1 | 50', files: [], results: {} }
);
assert.ok(inv.ok, inv.summary);
assert.ok(inv.artifact?.kind === 'pdf');
assert.ok(inv.artifact?.bytes?.length > 100);

const res = await runStep(
  { id: 's1', executor: 'resume-pdf', params: {} },
  {
    prompt: 'Make a resume\n\nName: Ada Lovelace\nSummary: Analyst and writer\nExperience: Analytical Engine — Mathematician (1833)\nSkills: Mathematics, notation',
    files: [],
    results: {}
  }
);
assert.ok(res.ok, res.summary);
assert.ok(res.artifact?.kind === 'pdf');

const csv2 = await runStep(
  { id: 's2', executor: 'csv-analyze', params: {} },
  {
    prompt: 'Analyze this CSV\n\nname,score,city\nAda,90,London\nGrace,88,New York\nAlan,70,London\n',
    files: [],
    results: {}
  }
);
assert.ok(csv2.ok, csv2.summary);
assert.match(csv2.text, /CSV analysis/);
assert.match(csv2.text, /score/);

const notes = await runStep(
  { id: 's1', executor: 'study-notes', params: { topic: 'Photosynthesis' }, requires: ['s0'] },
  {
    prompt: 'Study notes on photosynthesis',
    files: [],
    results: {
      s0: {
        ok: true,
        text: 'Photosynthesis is how plants make food. Light energy converts carbon dioxide and water into glucose. Chlorophyll in leaves absorbs sunlight. Oxygen is released as a byproduct. This process supports nearly all life on Earth.'
      }
    }
  }
);
assert.ok(notes.ok, notes.summary);
assert.match(notes.text, /Photosynthesis|Key points|Flashcards/i);

const summary = await runStep(
  { id: 's1', executor: 'research-summary', params: { topic: 'Kerala' }, requires: ['s0'] },
  {
    prompt: 'Research summary of Kerala',
    results: {
      s0: {
        ok: true,
        text: 'Kerala is a state on the Malabar Coast of India. It is known for its backwaters, literacy rate, and tropical climate. Tourism and agriculture are major sectors of the economy. The capital is Thiruvananthapuram.',
        items: [{ title: 'Kerala', url: 'https://en.wikipedia.org/wiki/Kerala', source: 'Wikipedia' }]
      }
    }
  }
);
assert.ok(summary.ok, summary.summary);
assert.match(summary.text, /Research summary/);
assert.match(summary.text, /Sources/);

for (const f of ['public/js/skills.js', 'public/js/ai-mode.js', 'public/js/ai-executors.js', 'public/agent/agent.js']) {
  const r = spawnSync(process.execPath, ['--check', new URL(f, root).pathname], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${f}: ${r.stderr}`);
}

const aim = fs.readFileSync(new URL('public/js/ai-mode.js', root), 'utf8');
assert.match(aim, /planWithSkills/);
assert.match(aim, /loadSkills/);
assert.match(aim, /Skill: Auto/);

console.log(`skills ok: ${ids.length} packs; ppt/invoice/resume/csv/notes/research executors produce output`);
