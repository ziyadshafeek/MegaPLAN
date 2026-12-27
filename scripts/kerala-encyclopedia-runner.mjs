#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectKeralaEncyclopedia, ENCYCLOPEDIA_KINDS } from '../lib/kerala-encyclopedia.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const kinds = (process.env.ENCYCLOPEDIA_KINDS || ENCYCLOPEDIA_KINDS.join(',')).split(',').map(s => s.trim()).filter(Boolean);
const summaryLimit = Number(process.env.ENCYCLOPEDIA_SUMMARY_LIMIT || 40);
const preserveSummaries = process.env.ENCYCLOPEDIA_PRESERVE_SUMMARIES === '1' ||
  process.env.ENCYCLOPEDIA_PRESERVE_SUMMARIES === 'true';
const index = await collectKeralaEncyclopedia({ root, kinds, summaryLimit, preserveSummaries });
console.log(JSON.stringify({
  scope: 'Kerala, India',
  kinds: index.kinds,
  lastScannedAt: index.lastScannedAt,
  license: index.license,
  preserveSummaries
}, null, 2));
