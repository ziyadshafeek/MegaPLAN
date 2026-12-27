#!/usr/bin/env node
// Guarded commit + push for validated collector outputs. Never commits secrets or caches.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = process.argv[2];
const ALLOWED = {
  map: [
    'data/map-directory/',
    'public/data/map-directory/',
    'data/city-directory/',
    'public/data/city-directory/'
  ],
  encyclopedia: [
    'data/kerala-encyclopedia/',
    'public/data/kerala-encyclopedia/'
  ],
  music: ['data/music-directory/', 'public/data/music-directory/'],
  product: ['data/product-directory/', 'public/data/product-directory/'],
  restaurants: ['data/restaurant-directory/', 'public/data/restaurant-directory/'],
  images: ['data/image-links/candidates.json']
};
const MESSAGES = {
  map: 'data: publish Kerala OSM district shards [skip ci]',
  encyclopedia: 'data: publish Kerala encyclopedia shards [skip ci]',
  music: 'data: refresh open music metadata shards [skip ci]',
  product: 'data: refresh open product catalog [skip ci]',
  restaurants: 'data: refresh OSM restaurant directory [skip ci]',
  images: 'data: refresh image-link candidates requiring review [skip ci]'
};

if (!ALLOWED[source]) {
  console.error('Usage: node scripts/publish-collection.mjs <map|encyclopedia|music|product|restaurants|images>');
  process.exit(1);
}

function git(args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) throw Error(`git ${args.join(' ')} failed: ${(result.stderr || result.stdout || '').trim()}`);
  return result.stdout.trim();
}

git(['config', 'user.name', 'megaplan-collector[bot]']);
git(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com']);
git(['add', '--', ...ALLOWED[source]]);

const staged = git(['diff', '--cached', '--name-only']);
if (!staged) {
  console.log('No validated collection changes to publish.');
  process.exit(0);
}

const forbidden = staged.split('\n').filter(Boolean).filter(file => {
  return !ALLOWED[source].some(prefix => file === prefix.replace(/\/$/, '') || file.startsWith(prefix));
});
if (forbidden.length) {
  console.error('Refusing to publish paths outside the write boundary:', forbidden.join(', '));
  process.exit(1);
}
if (staged.split('\n').some(f => /(^|\/)\.env|secret|token|credential|\.cache\//i.test(f))) {
  console.error('Refusing to publish secret-like or cache paths');
  process.exit(1);
}

git(['commit', '-m', MESSAGES[source]]);
const branch = process.env.GITHUB_REF_NAME || git(['rev-parse', '--abbrev-ref', 'HEAD']);
const maxAttempts = 4;
let lastError = '';
for (let attempt = 1; attempt <= maxAttempts; attempt++) {
  try {
    git(['fetch', 'origin', branch]);
    const rebase = spawnSync('git', ['rebase', 'FETCH_HEAD'], { cwd: root, encoding: 'utf8' });
    if (rebase.status !== 0) {
      spawnSync('git', ['rebase', '--abort'], { cwd: root });
      throw Error(`rebase onto origin/${branch} failed: ${(rebase.stderr || rebase.stdout || '').trim()}`);
    }
    git(['push', 'origin', `HEAD:${branch}`]);
    console.log(`Published ${source} collection to ${branch} (attempt ${attempt})`);
    lastError = '';
    break;
  } catch (err) {
    lastError = err.message || String(err);
    console.error(`Publish attempt ${attempt}/${maxAttempts} failed: ${lastError}`);
    if (attempt === maxAttempts) throw Error(`publish failed after ${maxAttempts} rebase/push attempts: ${lastError}`);
    spawnSync('git', ['rebase', '--abort'], { cwd: root });
  }
}

const hook = process.env.VERCEL_DEPLOY_HOOK_URL;
if (hook && /^https:\/\//.test(hook)) {
  const response = await fetch(hook, { method: 'POST', signal: AbortSignal.timeout(15000) });
  console.log(`Vercel deploy hook status ${response.status}`);
  if (!response.ok) throw Error(`Deploy hook failed with HTTP ${response.status}`);
}
