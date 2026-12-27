/**
 * Audit-misc register() titles + inspect rdap/ip/dns enrichment.
 */
import assert from 'node:assert/strict';
import { register } from '../public/js/audit-misc.js';
import { default as handler, isPrivateIp } from '../lib/api/inspect.js';

const handlers = {};
register(handlers);

const required = [
  'Business Days Counter',
  'Decision Table Maker',
  'Task Priority Matrix',
  'Color Palette Generator',
  'Box Shadow Generator',
  'CSS Flexbox Generator',
  'Border Radius Generator',
  'CSP Helper',
  'IP/ASN Lookup Interface',
  'ASN Lookup',
  'Domain WHOIS Interface',
  'Email Domain Hygiene Checker',
  'DNS Record Viewer',
  'DNS Lookup',
  'Favicon Extractor',
  'Calendar Generator',
  'Printable Ruler',
  'Decision Wheel',
  'Phone Country Analyzer',
  'Unit Conversion',
  'SVG Pattern Generator',
  'Responsive Breakpoint Helper',
  'Robots Meta Generator',
  'Robots.txt Viewer',
  'Sitemap Viewer',
  'HTTP Security Header Viewer',
  'Calendar Week Number',
  'Timezone Meeting Planner',
  'Date Planner',
  'File Name Cleaner',
  'Table Maker',
  'CSV Previewer',
  'QR Landing Page Maker',
  'Medical Abbreviation Helper',
  'Clinical Note Formatter',
  'YouTube Thumbnail Downloader',
  'Public Social Link Extractor',
  'Dice Roller',
  'IP Address Parser',
  'Favicon Pack Generator'
];

for (const title of required) {
  assert.equal(typeof handlers[title], 'function', `missing ${title}`);
}

assert.equal(isPrivateIp('8.8.8.8'), false);

function mockRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(k, v) { this.headers[k] = v; },
    end(s) { this.body = s; }
  };
}

async function post(body) {
  const req = { method: 'POST', body };
  const res = mockRes();
  await handler(req, res);
  return { status: res.statusCode, json: JSON.parse(res.body || '{}') };
}

const blockedIp = await post({ action: 'ip', ip: '127.0.0.1' });
assert.equal(blockedIp.status, 400);

const blockedRdap = await post({ action: 'rdap', host: 'localhost' });
assert.equal(blockedRdap.status, 400);

console.log(`ws-audit-misc ok: ${required.length} titles registered; private ip/rdap blocked`);
