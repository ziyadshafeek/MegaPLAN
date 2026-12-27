// Scheduled compact metadata from open-licensed product databases (India-prioritized).
// Never Amazon/Flipkart HTML; no invented retail prices.
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { collectOpenProducts } from '../lib/open-product-collector.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'data/product-directory');
const publicDir = path.join(root, 'public/data/product-directory');

const mode = (process.env.PRODUCT_IMPORT_MODE || process.argv.find((_, i, a) => a[i - 1] === '--mode') || 'auto').toLowerCase();
const pages = process.env.PRODUCT_PAGES ? Number(process.env.PRODUCT_PAGES) : undefined;
const drySeed = process.env.PRODUCT_DRY_SEED === '1' || process.argv.includes('--dry-seed');

const result = await collectOpenProducts({ dir, publicDir, mode, pages, drySeed });

console.log(
  `Verified ${result.completed ?? 0} open-licensed source pages; mode=${result.mode || 'seed'}; ` +
  `${result.added ?? 0} records returned this run; ${result.distinct} distinct compact products in snapshot. ` +
  `Next source index ${result.cursor?.sourceIndex}, page ${result.cursor?.page}. Retail HTML scrapers: 0.`
);