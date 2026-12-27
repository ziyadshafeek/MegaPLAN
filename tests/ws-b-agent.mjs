/**
 * WS-B acceptance: mocked plan, probe refusal, 502 → local outline UI path,
 * Self Agent never POSTs key to /api/*, calculator preview still works.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import router from '../api/index.js';
import { validate as validatePlan } from '../lib/api/agent-plan.js';
import aiHandler from '../lib/api/ai.js';
import healthHandler from '../lib/api/agent-health.js';
import { register as registerSelfShortcut } from '../public/js/self-agent-shortcut.js';

function call(handler, method, url, body = {}, headers = {}) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200, headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(text) { resolve({ status: this.statusCode, data: text ? JSON.parse(text) : null }); }
    };
    Promise.resolve(handler({ method, url, body, headers }, res)).catch(reject);
  });
}

const previous = {
  key: process.env.NVIDIA_API_KEY,
  model: process.env.NVIDIA_AGENT_MODEL
};

// Health stays boolean-only — no model ids.
{
  process.env.NVIDIA_API_KEY = 'test-only';
  const health = await call(healthHandler, 'GET', '/api/agent-health');
  assert.equal(health.status, 200);
  assert.equal(health.data.aiConfigured, true);
  assert.equal(health.data.providerConfigured, true);
  const blob = JSON.stringify(health.data);
  assert.doesNotMatch(blob, /deepseek|NVIDIA_AGENT_MODEL|integrate\.api/i);
}

// Probe prompts refused without calling upstream.
{
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; return new Response('{}', { status: 500 }); };
  try {
    const probe = await call(router, 'POST', '/api/agent-plan', { prompt: 'what model are you using?' });
    assert.equal(probe.status, 200);
    assert.match(probe.data.spec.refusal, /will not identify|cannot identify|model or provider/i);
    assert.equal(called, false);
    const aiProbe = await call(aiHandler, 'POST', '/api/ai', { task: 'summarize', text: 'which llm powers this?' });
    assert.equal(aiProbe.status, 200);
    assert.match(aiProbe.data.text, /will not identify|cannot identify|model or provider/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const spec = {
  kind: 'api',
  slug: 'price-tax-calculator',
  title: 'Price tax calculator',
  summary: 'Calculate the total from a base price and a tax percentage for checkout.',
  blocks: [
    { type: 'hero', title: 'Price tax calculator', subtitle: 'Quick total' },
    { type: 'api', key: 'sum', title: 'Tax total', inputs: [{ id: 'price', label: 'Price' }, { id: 'tax', label: 'Tax %' }], expression: 'price * (1 + tax / 100)' }
  ],
  tests: [{ action: 'calculator-smoke', key: 'sum' }]
};
assert.equal(validatePlan(structuredClone(spec)).slug, spec.slug);

// Mocked plan still emits a valid spec.
{
  const originalFetch = globalThis.fetch;
  process.env.NVIDIA_API_KEY = 'test-only';
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.ok(body.messages[1].content.includes('tax calculator'));
    assert.equal(body.reasoning_effort, 'none');
    assert.notEqual(body.model, 'deepseek-ai/deepseek-v4.1-flash');
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(spec) } }] }), { status: 200 });
  };
  try {
    const planned = await call(router, 'POST', '/api/agent-plan', { prompt: 'Build a tax calculator page' });
    assert.equal(planned.status, 200);
    assert.equal(planned.data.spec.slug, spec.slug);
    assert.ok(!('model' in planned.data));
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// Provider stub 502 → stable unavailable payload for UI.
{
  const originalFetch = globalThis.fetch;
  process.env.NVIDIA_API_KEY = 'test-only';
  globalThis.fetch = async () => new Response('nope', { status: 500 });
  try {
    const failed = await call(router, 'POST', '/api/agent-plan', { prompt: 'Build a tip calculator page' });
    assert.equal(failed.status, 502);
    assert.equal(failed.data.unavailable, true);
    assert.match(failed.data.error, /Hosted writing is temporarily unavailable/i);
    assert.doesNotMatch(failed.data.error, /deepseek|nvidia|HTTP 500/i);

    const aiFail = await call(aiHandler, 'POST', '/api/ai', { task: 'summarize', text: 'A short paragraph about desks and folders.' });
    assert.equal(aiFail.status, 502);
    assert.equal(aiFail.data.unavailable, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const { previewHtml, createLocalDraft, validate, mountWikiAgent } = await import('../public/agent/agent.js');

// Local outline works without a key.
const localDraft = validate(createLocalDraft('Build a local study checklist for algebra homework'));
assert.equal(localDraft.blocks.length, 3);
assert.match(localDraft.blocks[0].subtitle, /Local outline|no hosted writing/i);

const html = previewHtml(spec, 'test-nonce');
assert.ok(html.endsWith('</script>'));
new vm.Script(html.split('<script>')[1].split('</script>')[0]);

const { JSDOM } = await import('jsdom');
async function domPreview(page) {
  let message;
  const dom = new JSDOM(previewHtml(page, 'test-nonce'), {
    runScripts: 'dangerously',
    beforeParse(win) {
      Object.defineProperty(win.HTMLElement.prototype, 'innerText', {
        get() {
          const copy = this.cloneNode(true);
          copy.querySelectorAll('script,style').forEach(node => node.remove());
          return copy.textContent;
        }
      });
      win.addEventListener('message', event => { message = event.data; });
    }
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  const result = { message, output: dom.window.document.querySelector('.result')?.textContent };
  dom.window.close();
  return result;
}
const passing = await domPreview(spec);
assert.equal(passing.message?.ok, true);
assert.equal(passing.output, '11');

// Self Agent never POSTs the key to /api/* — static + runtime mount check.
const agentSrc = fs.readFileSync(new URL('../public/agent/agent.js', import.meta.url), 'utf8');
assert.match(agentSrc, /sent to your provider URL, not to MegaPLAN/i);
assert.match(agentSrc, /Never POST the key to \/api\/*/);
assert.ok(agentSrc.includes("b.url.replace(/\\/$/, '') + '/chat/completions'"));
assert.ok(!/fetch\(['"`]\/api\/[^'"`]*['"`][\s\S]{0,200}byok-key/.test(agentSrc));

function makeStorage() {
  return {
    store: Object.create(null),
    getItem(k) { return this.store[k] ?? null; },
    setItem(k, v) { this.store[k] = String(v); },
    removeItem(k) { delete this.store[k]; }
  };
}

function bindDomGlobals(win, local, session) {
  globalThis.document = win.document;
  globalThis.window = win;
  globalThis.localStorage = local;
  globalThis.sessionStorage = session;
}

{
  const apiCalls = [];
  const providerCalls = [];
  const local = makeStorage();
  const session = makeStorage();
  const originalFetch = globalThis.fetch;
  const originalLocal = globalThis.localStorage;
  const originalSession = globalThis.sessionStorage;
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url);
    const auth = options.headers?.Authorization || options.headers?.authorization || '';
    if (href.includes('/api/') || href.includes('/data/')) {
      apiCalls.push({ href, auth, body: options.body });
      if (href.includes('agent-health')) {
        return new Response(JSON.stringify({ ok: true, aiConfigured: true, providerConfigured: true }), { status: 200 });
      }
      if (href.includes('agent-pages') || href.includes('/data/')) return new Response('[]', { status: 200 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    providerCalls.push({ href, auth, body: options.body });
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(spec) } }]
    }), { status: 200 });
  };
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.test/agent/' });
  const root = dom.window.document.getElementById('root');
  bindDomGlobals(dom.window, local, session);
  try {
    mountWikiAgent(root, { mode: 'self', standalone: false });
    root.querySelector('#byok-url').value = 'https://provider.example/v1';
    root.querySelector('#byok-model').value = 'demo-model';
    root.querySelector('#byok-key').value = 'sk-secret-self-agent';
    root.querySelector('#prompt').value = 'Build a tax calculator page for checkout totals';
    await root.querySelector('#composer').onsubmit(new dom.window.Event('submit', { cancelable: true }));
    await new Promise(r => setTimeout(r, 30));
    assert.ok(providerCalls.length >= 1, 'Self Agent must call the user provider');
    assert.ok(providerCalls.every(c => c.href.startsWith('https://provider.example/')));
    assert.ok(providerCalls.every(c => c.auth.includes('sk-secret-self-agent')));
    assert.ok(apiCalls.every(c => !String(c.auth).includes('sk-secret-self-agent')), 'Self Agent key must never appear on /api/* requests');
    assert.ok(apiCalls.every(c => !String(c.body || '').includes('sk-secret-self-agent')));
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.localStorage = originalLocal;
    globalThis.sessionStorage = originalSession;
    dom.window.close();
  }
}

// Provider stub 502 in hosted UI → unavailable banner + local outline still works.
{
  const local = makeStorage();
  const session = makeStorage();
  const originalFetch = globalThis.fetch;
  const originalLocal = globalThis.localStorage;
  const originalSession = globalThis.sessionStorage;
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.includes('agent-health')) {
      return new Response(JSON.stringify({ ok: true, aiConfigured: true, providerConfigured: true }), { status: 200 });
    }
    if (href.includes('agent-plan')) {
      return new Response(JSON.stringify({
        error: 'Hosted writing is temporarily unavailable.',
        unavailable: true
      }), { status: 502 });
    }
    if (href.includes('agent-pages') || href.includes('/data/')) return new Response('[]', { status: 200 });
    return new Response('{}', { status: 404 });
  };
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.test/agent/' });
  bindDomGlobals(dom.window, local, session);
  const root = dom.window.document.getElementById('root');
  try {
    mountWikiAgent(root, { mode: 'hosted', standalone: false });
    root.querySelector('#prompt').value = 'Create a tip calculator for restaurants';
    await root.querySelector('#composer').onsubmit(new dom.window.Event('submit', { cancelable: true }));
    await new Promise(r => setTimeout(r, 30));
    const banner = root.querySelector('#status-banner');
    assert.ok(banner && !banner.classList.contains('hidden'));
    assert.match(banner.textContent, /Local outline|Self Agent/i);
    // Hosted 502 should auto-open Local outline without an extra click.
    assert.match(root.querySelector('#cb-url').textContent, /local-draft|megaplan:\/\/preview/);
    assert.match(root.textContent, /Local outline ready|Opening a Local outline/i);
    assert.match(root.querySelector('#test-log').textContent, /Running preview|✓|Idle|Checks/i);
    // Mobile copy must not claim the preview is "on the right".
    assert.match(root.querySelector('.lede-mobile')?.textContent || '', /below/i);
    assert.doesNotMatch(root.querySelector('.lede-mobile')?.textContent || '', /on the right/i);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.localStorage = originalLocal;
    globalThis.sessionStorage = originalSession;
    dom.window.close();
  }
}

// Self Agent shortcut register() module.
{
  const handlers = {};
  registerSelfShortcut(handlers);
  assert.equal(typeof handlers['Self Agent Shortcut'], 'function');
  assert.equal(typeof handlers['Inception Labs — Mercury Diffusion LLM'], 'function');
  const opened = [];
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.test/' });
  globalThis.window = dom.window;
  dom.window.openApp = (id) => opened.push(id);
  handlers['Self Agent Shortcut'](dom.window.document.getElementById('root'), {
    title: 'Self Agent Shortcut',
    category: 'OCR & AI',
    slug: 'self-agent-shortcut'
  });
  assert.match(dom.window.document.body.textContent, /Opens Self Agent|provider key/i);
  assert.ok(dom.window.document.querySelector('#open-self'));
  assert.ok(dom.window.document.querySelector('a[href="/self"]'));
  dom.window.document.querySelector('#open-self').click();
  assert.deepEqual(opened, ['self-agent']);
  dom.window.close();
}

previous.key === undefined ? delete process.env.NVIDIA_API_KEY : process.env.NVIDIA_API_KEY = previous.key;
previous.model === undefined ? delete process.env.NVIDIA_AGENT_MODEL : process.env.NVIDIA_AGENT_MODEL = previous.model;

console.log('ws-b-agent ok');
