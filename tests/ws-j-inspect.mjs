/**
 * WS-J: private-network blocking + readable text extraction for /api/inspect.
 */
import assert from 'node:assert/strict';
import { extractReadable, isPrivateIp } from '../lib/api/inspect.js';

assert.equal(isPrivateIp('127.0.0.1'), true);
assert.equal(isPrivateIp('10.0.0.5'), true);
assert.equal(isPrivateIp('192.168.1.1'), true);
assert.equal(isPrivateIp('172.16.0.1'), true);
assert.equal(isPrivateIp('169.254.169.254'), true);
assert.equal(isPrivateIp('100.64.1.2'), true);
assert.equal(isPrivateIp('::1'), true);
assert.equal(isPrivateIp('8.8.8.8'), false);
assert.equal(isPrivateIp('1.1.1.1'), false);

const html = `<!doctype html><html><head>
<title>Example Domain</title>
<meta name="description" content="Example desc">
<meta property="og:title" content="OG Example">
<script>evil()</script><style>.x{color:red}</style>
</head><body><h1>Hello</h1><p>Public page text.</p></body></html>`;
const readable = extractReadable(html);
assert.equal(readable.title, 'Example Domain');
assert.equal(readable.description, 'Example desc');
assert.equal(readable.ogTitle, 'OG Example');
assert.match(readable.text, /Hello/);
assert.match(readable.text, /Public page text/);
assert.doesNotMatch(readable.text, /evil/);

// Handler-level private URL rejection (no network fetch).
const { default: handler } = await import('../lib/api/inspect.js');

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

const blocked = await post({ action: 'metadata', url: 'http://127.0.0.1/' });
assert.equal(blocked.status, 400);
assert.match(blocked.json.error || '', /Private IP|Local hosts|not allowed/i);

const blockedLocal = await post({ action: 'readable', url: 'http://localhost/secret' });
assert.equal(blockedLocal.status, 400);

const blockedLan = await post({ action: 'headers', url: 'http://192.168.0.1/' });
assert.equal(blockedLan.status, 400);

const blockedV6 = await post({ action: 'metadata', url: 'http://[::1]/' });
assert.equal(blockedV6.status, 400);
assert.match(blockedV6.json.error || '', /Private IP|Local hosts|not allowed/i);

console.log('ws-j-inspect ok: private IP block + readable extract');
