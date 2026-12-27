#!/usr/bin/env node
// Guarded commit + push for validated collector outputs. Never commits secrets or caches.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = process.argv[2];
export const ALLOWED = {
  map: [
    'data/map-directory/',
    'public/data/map-directory/',
    'data/city-directory/',
    'public/data/city-directory/',
    // geofabrik-places-runner also rewrites restaurants; keep them in the same commit
    // so rebase is not blocked by leftover unstaged restaurant-directory files.
    'data/restaurant-directory/',
    'public/data/restaurant-directory/'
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
  map: 'data: publish Kerala OSM district shards (+ restaurants)',
  encyclopedia: 'data: publish Kerala encyclopedia shards',
  music: 'data: refresh open music metadata shards',
  product: 'data: refresh open product catalog',
  restaurants: 'data: refresh OSM restaurant directory',
  images: 'data: refresh image-link candidates requiring review'
};

/** True only for secret-like path segments / basenames — not ordinary words like "tokenizer". */
export function looksSecretPath(file) {
  const norm = String(file || '').replace(/\\/g, '/');
  if (/(^|\/)\.cache(\/|$)/i.test(norm)) return true;
  const parts = norm.split('/').filter(Boolean);
  for (const part of parts) {
    if (part === '.env' || part.startsWith('.env.')) return true;
    if (/^(secrets?|credentials?)$/i.test(part)) return true;
  }
  const base = parts[parts.length - 1] || '';
  if (/^(secret|secrets|credential|credentials|token|tokens)(\.|$)/i.test(base)) return true;
  if (/\.(pem|p12|pfx|key)$/i.test(base)) return true;
  return false;
}

function git(args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) throw Error(`git ${args.join(' ')} failed: ${(result.stderr || result.stdout || '').trim()}`);
  return result.stdout.trim();
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (!ALLOWED[source]) {
    console.error('Usage: node scripts/publish-collection.mjs <map|encyclopedia|music|product|restaurants|images>');
    process.exit(1);
  }

  git(['config', 'user.name', 'megaplan-collector[bot]']);
  git(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com']);

  const existing = ALLOWED[source].filter(rel => fs.existsSync(path.join(root, rel)));
  if (!existing.length) {
    console.log(`No allowed paths exist yet for ${source}; nothing to publish.`);
    process.exit(0);
  }
  git(['add', '--', ...existing]);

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
  const secretHits = staged.split('\n').filter(Boolean).filter(looksSecretPath);
  if (secretHits.length) {
    console.error('Refusing to publish secret-like or cache paths:', secretHits.join(', '));
    process.exit(1);
  }

  git(['commit', '-m', MESSAGES[source]]);
  const branch = process.env.GITHUB_REF_NAME || git(['rev-parse', '--abbrev-ref', 'HEAD']);
  const maxAttempts = 4;
  let lastError = '';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      git(['fetch', 'origin', branch]);
      const rebase = spawnSync('git', ['rebase', '--autostash', 'FETCH_HEAD'], { cwd: root, encoding: 'utf8' });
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
}
