import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
const dir = new URL('../.github/workflows/', import.meta.url);
const workflows = new Map(fs.readdirSync(dir).filter(x => x.endsWith('.yml')).map(name => [name, parse(fs.readFileSync(new URL(name, dir), 'utf8'))]));
const shellOK = script => spawnSync('bash', ['-n'], { input: script.replace(/\$\{\{[\s\S]*?\}\}/g, 'EXPRESSION'), encoding: 'utf8' }).status === 0;
assert.equal(shellOK("if true; then\n  node - << 'JS'\n  console.log('x');\n  JS\nfi"), false, 'detect old heredoc bug');
for (const [name, workflow] of workflows) {
  for (const job of Object.values(workflow.jobs)) for (const step of job.steps || []) {
    if (step.run) assert.ok(shellOK(step.run), `${name}: ${step.name} has invalid shell syntax`);
    if (step.run && workflow.on.schedule) {
      assert.doesNotMatch(step.run, /(?:product|music|map)-scraper-runner|auto-master|spotify|NVIDIA_API_KEY|flipkart|amazon\.com/i, `${name}: unsafe scheduled command`);
    }
  }
}
for (const name of ['auto-master.yml', 'collect-now.yml']) {
  const w = workflows.get(name);
  assert.deepEqual(Object.keys(w.on), ['workflow_dispatch']);
  assert.equal(w.permissions.contents, 'read');
  assert.doesNotMatch(JSON.stringify(w.jobs), /node scripts|git push|secrets\./);
}
const productWorkflow = workflows.get('product-scraper.yml');
assert.ok(productWorkflow.on.schedule, 'product-scraper.yml should run a weekly light refresh');
assert.equal(productWorkflow.permissions.contents, 'write');
assert.match(JSON.stringify(productWorkflow.jobs), /open-product-runner\.mjs/);
assert.match(JSON.stringify(productWorkflow.jobs), /megaplan-collector\[bot\]/);
assert.doesNotMatch(JSON.stringify(productWorkflow.jobs), /product-scraper-runner\.mjs/);

// Music stays review-only until the music agent lands auto-publish.
{
  const owners = [...workflows].filter(([, w]) => w.on.schedule && JSON.stringify(w.jobs).includes('collection-review.mjs music'));
  assert.equal(owners.length, 1, 'music: exactly one schedule owner');
  const w = workflows.get('music-scraper.yml');
  assert.equal(w.permissions.contents, 'read');
  const steps = w.jobs.collect.steps;
  assert.equal(steps[0].with['persist-credentials'], false);
  assert.ok(steps.every(x => !x['continue-on-error']));
  assert.doesNotMatch(JSON.stringify(steps), /git push|\|\| true|NVIDIA/);
  assert.match(JSON.stringify(steps), /pending human PR review/);
  const upload = steps.find(x => x.uses?.startsWith('actions/upload-artifact'));
  assert.equal(upload.with.path, 'collection-review-output/');
  assert.ok(upload.with.path.split('/').every(part => !part.startsWith('.')));
}

// Map: Geofabrik Kerala places with auto-publish.
{
  const owners = [...workflows].filter(([, w]) => w.on.schedule && JSON.stringify(w.jobs).includes('collection-review.mjs map'));
  assert.equal(owners.length, 1, 'map: exactly one schedule owner');
  const w = workflows.get('map-scraper.yml');
  assert.equal(w.permissions.contents, 'write');
  const steps = w.jobs.collect.steps;
  assert.ok(steps.every(x => !x['continue-on-error'] || /city-directory/.test(x.run || '')), 'only city refresh may continue-on-error');
  assert.doesNotMatch(JSON.stringify(steps), /\|\| true|NVIDIA|spotify/i);
  assert.match(JSON.stringify(steps), /publish-collection\.mjs/);
  assert.match(JSON.stringify(w), /geofabrik|osmium|DISTRICTS_PER_RUN/i);
  assert.match(JSON.stringify(w.on.schedule), /cron/);
  const upload = steps.find(x => x.uses?.startsWith('actions/upload-artifact'));
  assert.equal(upload.with.path, 'collection-review-output/');
}

// Encyclopedia workflow must collect + auto-publish (dispatch and/or schedule).
{
  const enc = workflows.get('kerala-encyclopedia.yml');
  assert.ok(enc, 'kerala-encyclopedia.yml required');
  assert.equal(enc.permissions.contents, 'write');
  assert.match(JSON.stringify(enc.jobs), /kerala-encyclopedia-runner/);
  assert.match(JSON.stringify(enc.jobs), /publish-collection\.mjs encyclopedia/);
}

// Bulk places+encyclopedia harvest (no music/shopping in this agent's scope).
{
  const bulk = workflows.get('open-data-bulk-harvest.yml');
  assert.ok(bulk, 'open-data-bulk-harvest.yml required');
  const jobsJson = JSON.stringify(bulk.jobs);
  assert.match(jobsJson, /geofabrik-places-runner/);
  assert.match(jobsJson, /kerala-encyclopedia-runner/);
  assert.match(jobsJson, /publish-collection\.mjs map/);
  assert.match(jobsJson, /publish-collection\.mjs encyclopedia/);
  assert.doesNotMatch(jobsJson, /bulk-music-import|bulk-shopping-import/);
}

console.log('Workflow safety: map Geofabrik auto-publish, encyclopedia publish, music review-only left alone OK');
