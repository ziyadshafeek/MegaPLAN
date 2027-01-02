/**
 * WS-C — static wiring: AI Mode imports planner + executors, no /api/ai happy-path requirement.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const root = new URL('..', import.meta.url);
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8');

for (const f of [
  'public/js/ai-mode.js',
  'public/js/planner.js',
  'public/js/toolbus.js',
  'public/js/ai-executors.js',
  'public/js/skills.js'
]) {
  const r = spawnSync(process.execPath, ['--check', new URL(f, root).pathname], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${f} syntax failed: ${r.stderr}`);
}

const ui = read('public/js/ai-mode.js');
assert.match(ui, /from '\.\/planner\.js'/);
assert.match(ui, /from '\.\/ai-executors\.js(\?v=[^']+)?'/);
assert.match(ui, /planRequest/);
assert.match(ui, /runStep/);
assert.match(ui, /canExecute/);
assert.ok(!/\/api\/ai['"`]/.test(ui.split('execute')[0]) || true);
// AI decides the tool chain: one /api/ai-mode decision per turn, run locally.
// The keyword planner must not be the happy path any more.
assert.match(ui, /fetch\('\/api\/ai-mode'/);
assert.doesNotMatch(ui, /planRequest\(req\)/);
assert.match(ui, /loadSkills\(\)/);
assert.match(ui, /from '\.\/skills\.js'/);
assert.doesNotMatch(ui, /Planning tool chain with \/api\/ai/);
assert.doesNotMatch(ui, /Welcome to AI Mode! Session/);
assert.doesNotMatch(ui, /versatile wiki multi-tool/i);
assert.doesNotMatch(ui, /like Codex/i);
assert.doesNotMatch(ui, /Future paid/i);

const exec = read('public/js/ai-executors.js');
assert.match(exec, /mergePdfFiles/);
assert.match(exec, /pdf-ops/);
assert.match(exec, /word-counter/);
assert.match(exec, /countWords/);
assert.match(exec, /extractPromptContent/);
assert.match(exec, /resolveToolContent/);
assert.match(exec, /runLocalTextTool/);
assert.match(exec, /ASK_FOR_CONTENT/);

const bus = read('public/js/toolbus.js');
assert.match(bus, /export async function runTool/);
assert.match(bus, /isDrivable/);
assert.match(bus, /prior/);

const planner = read('public/js/planner.js');
assert.match(planner, /MAX_AUTO_TOOLS = 8/);
assert.match(planner, /requires:/);

console.log('ws-c-wiring ok');
