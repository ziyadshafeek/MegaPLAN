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

// Music: Wikidata/MusicBrainz bulk import with auto-publish.
{
  // Ongoing weekly refresh owner only — initial-bulk-harvest also schedules music once until its done marker.
  const owners = [...workflows].filter(([name, w]) =>
    name !== 'initial-bulk-harvest.yml' && w.on.schedule && JSON.stringify(w.jobs).includes('music-bulk-import.mjs')
  );
  assert.equal(owners.length, 1, 'music: exactly one ongoing schedule owner');
  assert.equal(owners[0][0], 'music-scraper.yml');
  const w = workflows.get('music-scraper.yml');
  assert.ok(w.on.workflow_dispatch, 'music workflow keeps workflow_dispatch');
  assert.ok(w.on.schedule, 'music workflow keeps a schedule');
  assert.equal(w.on.workflow_dispatch.inputs.mode.default, 'bulk');
  assert.deepEqual(w.on.workflow_dispatch.inputs.mode.options, ['bulk', 'refresh']);
  assert.equal(w.permissions.contents, 'write');
  assert.equal(w.concurrency.group, 'open-directory-${{ github.ref }}');
  const cron = w.on.schedule[0].cron;
  assert.equal(cron, '17 4 * * 1', 'music refresh is weekly, not every 6 hours');
  const steps = w.jobs.collect.steps;
  const blob = JSON.stringify(w);
  assert.match(blob, /music-bulk-import\.mjs/);
  assert.doesNotMatch(blob, /collection-review\.mjs music/);
  assert.doesNotMatch(blob, /(?:product|music|map)-scraper-runner|auto-master|spotify|NVIDIA_API_KEY/i);
  assert.match(blob, /lastBulkAt/);
  assert.match(blob, /data\.metabrainz\.org|MusicBrainz dumps/i);
  assert.doesNotMatch(blob, /secrets\.MUSICBRAINZ/);
  const publish = steps.find(x => /git push/.test(x.run || ''));
  assert.ok(publish, 'music workflow publishes snapshot data');
  assert.match(publish.run, /git add data\/music-directory\/ public\/data\/music-directory\//);
  assert.doesNotMatch(publish.run, /git add -A|git add \.|git add --all/);
  const added = [...publish.run.matchAll(/git add ([^\n]+)/g)].flatMap(match => match[1].trim().split(/\s+/));
  assert.deepEqual(added, ['data/music-directory/', 'public/data/music-directory/']);
  assert.match(JSON.stringify(steps), /GITHUB_STEP_SUMMARY/);
  assert.match(publish.run, /git rebase(--autostash)? FETCH_HEAD|git pull --rebase|rebase --autostash/, 'music publish rebases before push');
  assert.match(publish.run, /for attempt in 1 2 3 4/, 'music publish retries rebase/push on conflict');
  assert.ok(Number(w.jobs.collect['timeout-minutes']) >= 120, 'dump streaming needs a longer Actions budget');
  assert.doesNotMatch(publish.run, /\[skip ci\]/, 'music data commits must not skip Vercel redeploy');
}

for (const name of ['product-scraper.yml', 'train-import.yml']) {
  const w = workflows.get(name);
  const steps = Object.values(w.jobs).flatMap(job => job.steps || []);
  const publish = steps.find(x => /git push/.test(x.run || ''));
  assert.ok(publish, `${name}: publish step with git push`);
  assert.match(publish.run, /git rebase FETCH_HEAD/);
  assert.match(publish.run, /for attempt in 1 2 3 4/, `${name}: retries rebase/push`);
  assert.doesNotMatch(publish.run, /\[skip ci\]/, `${name}: data commits must not skip Vercel redeploy`);
}

// Directory collectors share one concurrency group so parallel publishes serialize on the same ref.
for (const name of ['music-scraper.yml', 'product-scraper.yml', 'map-scraper.yml', 'kerala-encyclopedia.yml', 'open-data-bulk-harvest.yml', 'initial-bulk-harvest.yml']) {
  const w = workflows.get(name);
  assert.ok(w, `${name} required`);
  assert.equal(w.concurrency?.group, 'open-directory-${{ github.ref }}', `${name}: shared open-directory concurrency`);
  assert.equal(w.concurrency?.['cancel-in-progress'], false, `${name}: do not cancel in-progress sibling collectors`);
}

// One-time main harvest: marker-gated, sequential jobs, publish per step.
// Push + every-3h schedule so failed steps retry without a new commit; done marker → cheap gate exit.
{
  const w = workflows.get('initial-bulk-harvest.yml');
  assert.ok(w.on.push, 'initial bulk harvest still runs on push');
  assert.ok(w.on.schedule, 'initial bulk harvest retries on a schedule');
  assert.deepEqual(w.on.push.branches, ['main']);
  assert.equal(w.on.schedule[0].cron, '27 */3 * * *');
  const jobs = w.jobs;
  assert.ok(jobs.gate && jobs.places && jobs.encyclopedia && jobs.music && jobs.products && jobs['mark-done']);
  for (const [name, job] of Object.entries(jobs)) {
    const checkout = (job.steps || []).find(s => s.uses?.startsWith('actions/checkout'));
    assert.ok(checkout, `${name}: checkout step`);
    assert.equal(checkout.with?.ref, 'main', `${name}: checkout tip of main so queued runs see *.ok markers`);
  }
  assert.match(JSON.stringify(jobs.gate), /initial-bulk-harvest\.done/);
  assert.deepEqual(jobs.encyclopedia.needs, ['gate', 'places']);
  assert.deepEqual(jobs.music.needs, ['gate', 'encyclopedia']);
  assert.deepEqual(jobs.products.needs, ['gate', 'music']);
  assert.match(JSON.stringify(jobs.places), /publish-collection\.mjs map/);
  assert.match(JSON.stringify(jobs.places), /publish-collection\.mjs restaurants/);
  const placesPublish = jobs.places.steps.find(s => /Publish Kerala place/.test(s.name || ''));
  assert.ok(placesPublish, 'places publish step');
  assert.doesNotMatch(placesPublish.run || '', /\|\| true/, 'restaurants publish must not be swallowed');
  assert.match(JSON.stringify(jobs.encyclopedia), /publish-collection\.mjs encyclopedia/);
  assert.match(JSON.stringify(jobs.encyclopedia), /ENCYCLOPEDIA_SUMMARY_LIMIT.*300|SUMMARY_LIMIT: '300'/);
  assert.match(String(jobs.encyclopedia.if), /places\.result != 'cancelled'|places\.result != \"cancelled\"/);
  assert.match(String(jobs.music.if), /encyclopedia\.result != 'cancelled'|encyclopedia\.result != \"cancelled\"/);
  assert.match(String(jobs.products.if), /music\.result != 'cancelled'|music\.result != \"cancelled\"/);
  assert.match(JSON.stringify(jobs), /rebase --autostash FETCH_HEAD/);
  assert.match(JSON.stringify(jobs.music), /publish-collection\.mjs music/);
  assert.match(JSON.stringify(jobs.products), /publish-collection\.mjs product|open-product-runner/);
  assert.match(JSON.stringify(jobs.products), /VERCEL_DEPLOY_HOOK_URL/);
  assert.match(JSON.stringify(jobs['mark-done']), /initial-bulk-harvest\.done/);
  assert.match(JSON.stringify(jobs['mark-done']), /refusing done marker|Not all four/);
  assert.match(JSON.stringify(jobs.gate), /initial-bulk-places\.ok|need_places/);
  assert.ok(Number(jobs.places['timeout-minutes']) <= 360);
  assert.ok(Number(jobs.music['timeout-minutes']) <= 360);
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
  assert.match(JSON.stringify(enc.jobs), /ENCYCLOPEDIA_PRESERVE_SUMMARIES/);
  assert.match(JSON.stringify(enc.jobs), /SUMMARY_LIMIT.*300|summary_limit \|\| '300'/);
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
  assert.match(jobsJson, /ENCYCLOPEDIA_SUMMARY_LIMIT":"?300"?/);
  assert.match(jobsJson, /ENCYCLOPEDIA_PRESERVE_SUMMARIES/);
  assert.doesNotMatch(jobsJson, /bulk-music-import|bulk-shopping-import/);
}

console.log('Workflow safety: product open catalog, music bulk import, map Geofabrik, encyclopedia publish OK');
