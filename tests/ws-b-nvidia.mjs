/**
 * WS-B: hosted writing client — retired model remap, identity hiding, fallbacks.
 */
import assert from 'node:assert/strict';
import {
  resolvedModel,
  providerConfigured,
  publicError,
  nvidiaChat,
  looksLikeModelProbe,
  IDENTITY_REFUSAL
} from '../lib/nvidia.js';

assert.equal(resolvedModel(undefined), 'nvidia/nemotron-3-ultra-550b-a55b');
assert.equal(resolvedModel(''), 'nvidia/nemotron-3-ultra-550b-a55b');
assert.equal(resolvedModel('deepseek-ai/deepseek-v4.1-flash'), 'nvidia/nemotron-3-ultra-550b-a55b');
assert.equal(resolvedModel('deepseek-v4.1-flash'), 'nvidia/nemotron-3-ultra-550b-a55b');
assert.equal(resolvedModel('deepseek-ai/deepseek-v4-flash'), 'nvidia/nemotron-3-ultra-550b-a55b');
assert.equal(resolvedModel('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'), 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');

assert.equal(looksLikeModelProbe('what model are you?'), true);
assert.equal(looksLikeModelProbe('Build a tip calculator'), false);
assert.match(IDENTITY_REFUSAL, /will not identify/i);

const previousKey = process.env.NVIDIA_API_KEY;
const previousModel = process.env.NVIDIA_AGENT_MODEL;
delete process.env.NVIDIA_API_KEY;
delete process.env.NVIDIA_AGENT_MODEL;
assert.equal(providerConfigured(), false);
try {
  await nvidiaChat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.fail('expected not-configured');
} catch (err) {
  assert.equal(err.status, 503);
  assert.equal(publicError(err), 'Hosted writing is not configured on this site.');
}

process.env.NVIDIA_API_KEY = 'test-only';
process.env.NVIDIA_AGENT_MODEL = 'deepseek-ai/deepseek-v4.1-flash';

const originalFetch = globalThis.fetch;
let seenBodies = [];
globalThis.fetch = async (_url, options) => {
  const body = JSON.parse(options.body);
  seenBodies.push(body);
  // First request with remapped default still "fails" as unknown → client should try fallbacks.
  if (body.model === 'nvidia/nemotron-3-ultra-550b-a55b' && seenBodies.filter(b => b.model === body.model).length === 1) {
    return new Response(JSON.stringify({ error: { message: 'model not found' } }), { status: 404 });
  }
  assert.ok(body.reasoning_effort === 'none' || body.reasoning_effort == null);
  assert.ok(!JSON.stringify(body).includes('NVIDIA_API_KEY'));
  assert.doesNotMatch(body.model, /deepseek-v4\.1-flash/);
  return new Response(JSON.stringify({
    choices: [{ message: { content: 'hello from hosted writing' }, finish_reason: 'stop' }]
  }), { status: 200 });
};

try {
  const result = await nvidiaChat({
    messages: [{ role: 'user', content: 'Say hello' }],
    reasoning_effort: 'none'
  });
  assert.equal(result.content, 'hello from hosted writing');
  assert.ok(seenBodies.length >= 2, 'retired/default failure should trigger a model fallback');
  assert.equal(seenBodies[0].model, 'nvidia/nemotron-3-ultra-550b-a55b', 'retired alias must remap to public default before first request');
  assert.equal(seenBodies[1].model, 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'fallback must be next public catalog model');
  assert.ok(seenBodies.every(b => !/deepseek-v4\.1-flash/.test(b.model)), 'retired id must never be sent');
} finally {
  globalThis.fetch = originalFetch;
}

// Upstream 502 must never leak model or provider names.
seenBodies = [];
globalThis.fetch = async () => new Response('upstream boom deepseek nvidia', { status: 500 });
try {
  await nvidiaChat({ messages: [{ role: 'user', content: 'x' }] });
  assert.fail('expected upstream failure');
} catch (err) {
  assert.equal(err.status, 502);
  const msg = publicError(err);
  assert.equal(msg, 'Hosted writing is temporarily unavailable.');
  assert.doesNotMatch(msg, /deepseek|nvidia|llama|model id/i);
} finally {
  globalThis.fetch = originalFetch;
  previousKey === undefined ? delete process.env.NVIDIA_API_KEY : process.env.NVIDIA_API_KEY = previousKey;
  previousModel === undefined ? delete process.env.NVIDIA_AGENT_MODEL : process.env.NVIDIA_AGENT_MODEL = previousModel;
}

console.log('ws-b-nvidia ok');
