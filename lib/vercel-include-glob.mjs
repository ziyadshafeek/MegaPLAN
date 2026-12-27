/**
 * Expand nested brace globs the way Vercel/micromatch expect for includeFiles.
 * A comma-separated string without an outer brace group is one invalid pattern.
 */
import fs from 'node:fs';
import path from 'node:path';

export function expandBraceGlob(pattern) {
  const input = String(pattern || '').trim();
  if (!input) return [];
  if (!input.includes('{')) return [input];

  const out = new Set();
  const queue = [input];
  while (queue.length) {
    const cur = queue.pop();
    const start = cur.indexOf('{');
    if (start < 0) {
      out.add(cur);
      continue;
    }
    let depth = 0;
    let end = -1;
    for (let i = start; i < cur.length; i++) {
      if (cur[i] === '{') depth++;
      else if (cur[i] === '}') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) throw Error(`Unbalanced braces in includeFiles pattern: ${pattern}`);
    const pre = cur.slice(0, start);
    const body = cur.slice(start + 1, end);
    const post = cur.slice(end + 1);
    for (const part of splitTopLevel(body)) queue.push(pre + part + post);
  }
  return [...out].sort();
}

function splitTopLevel(body) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  return parts;
}

export function matchGlob(relPath, glob) {
  const norm = relPath.replace(/\\/g, '/');
  const g = String(glob).replace(/\\/g, '/');
  if (g.endsWith('/**')) {
    const prefix = g.slice(0, -3);
    return norm === prefix || norm.startsWith(prefix + '/');
  }
  if (!g.includes('*')) return norm === g;
  const re = new RegExp('^' + g.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  return re.test(norm);
}

function walkFiles(absDir, root, out) {
  let names;
  try {
    names = fs.readdirSync(absDir);
  } catch {
    return;
  }
  for (const name of names) {
    const full = path.join(absDir, name);
    let st;
    try {
      st = fs.statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      walkFiles(full, root, out);
      continue;
    }
    out.push(path.relative(root, full).replace(/\\/g, '/'));
  }
}

/** List relative files under repo root matched by an includeFiles brace glob. */
export function listIncludeMatches(root, includeFilesPattern) {
  const patterns = expandBraceGlob(includeFilesPattern);
  const hits = new Set();
  for (const glob of patterns) {
    const prefix = glob.endsWith('/**') ? glob.slice(0, -3) : glob.includes('*') ? glob.split('*')[0].replace(/\/$/, '') : path.dirname(glob);
    const abs = path.join(root, prefix);
    if (!fs.existsSync(abs)) continue;
    const st = fs.statSync(abs);
    if (st.isFile()) {
      const rel = path.relative(root, abs).replace(/\\/g, '/');
      if (matchGlob(rel, glob)) hits.add(rel);
      continue;
    }
    const files = [];
    walkFiles(abs, root, files);
    for (const rel of files) if (matchGlob(rel, glob)) hits.add(rel);
  }
  return [...hits].sort();
}
