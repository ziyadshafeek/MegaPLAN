/**
 * Slice B: Wiki Agent / tool-maker / OSINT / agent-plan reliability.
 * Live evidence (2027-01-02): BMI + todo 3/3, unit converter 0/3 (502),
 * nonexistent OSINT username "found" on 5/10 platforms.
 */
import assert from 'node:assert/strict';
import { validate, parseSpecPayload } from '../lib/api/agent-plan.js';
import { decideExists } from '../lib/api/osint.js';
import { validate as validateBrowser } from '../public/agent/agent.js';

// 1. One-hyphen slug (live BMI slug) passes BOTH server and browser validators.
const bmi = {
  kind: 'page', slug: 'bmi-calculator', title: 'BMI Calculator',
  summary: 'Enter weight and height to get your body mass index and category.',
  blocks: [
    { type: 'hero', title: 'BMI Calculator' },
    { type: 'calculator', id: 'bmi', operation: 'bmi', title: 'BMI', inputs: [{ id: 'kg', label: 'Weight (kg)' }, { id: 'm', label: 'Height (m)' }] }
  ],
  tests: [{ action: 'calculator-smoke' }]
};
const checkedBmi = validate(structuredClone(bmi));
assert.equal(checkedBmi.blocks[1].key, 'bmi');
assert.deepEqual(checkedBmi.blocks[1].labels, ['Weight (kg)', 'Height (m)']);
assert.equal(checkedBmi.tests[0].key, 'bmi');
assert.doesNotThrow(() => validateBrowser(structuredClone(checkedBmi)));

// 2. Unit converter: api blocks, expression/id repair, alias blocks/tests.
const unit = validate({
  kind: 'tool', slug: 'Unit Converter!!', title: 'Unit Converter',
  summary: 'Convert kilometres to miles and Celsius to Fahrenheit quickly.',
  blocks: [
    { type: 'heading', title: 'Unit Converter', content: 'Two converters.' },
    { type: 'api', id: 'km-mi', title: 'km to miles', inputs: [{ id: 'Kilometres', label: 'Kilometres' }], expression: 'result = Kilometres × 0.621371' },
    { type: 'calculator', operation: 'unit-conversion', title: 'C to F', inputs: [{ id: 'celsius', label: 'Celsius' }], expression: 'celsius * 9 / 5 + 32' },
    { type: 'calculator', operation: 'percentage', title: 'Wrong-formula bait', labels: ['km', 'x'] },
    { type: 'nonsense', title: 'drop me' }
  ],
  tests: [{ type: 'smoke', key: 'missing-key' }, { action: 'bogus' }]
});
assert.equal(unit.slug, 'unit-converter');
assert.equal(unit.blocks[1].type, 'api');
assert.equal(unit.blocks[1].inputs[0].id, 'kilometres');
assert.equal(unit.blocks[1].expression, 'kilometres * 0.621371');
assert.equal(unit.blocks[2].type, 'api', 'unsupported calculator op with expression becomes api');
assert.equal(unit.tests.length, 1);
assert.equal(unit.tests[0].key, unit.blocks[1].key);
assert.doesNotThrow(() => validateBrowser(structuredClone(unit)));

// 3. Malformed-ish payloads: fences, think tags, prose around JSON.
assert.equal(parseSpecPayload('```json\n{"slug":"a-b"}\n```').slug, 'a-b');
assert.equal(parseSpecPayload('<think>plan</think>Here: {"slug":"a-b","x":{"y":1}} done').slug, 'a-b');
assert.throws(() => parseSpecPayload('no json here'));

// 4. Missing tests / short summary are repaired, not a 502.
const repaired = validate({
  slug: 'todo', title: 'Todo List', summary: 'short',
  blocks: [{ type: 'hero', title: 'Todo' }, { type: 'list', title: 'Tasks', items: ['a'] }]
});
assert.equal(repaired.slug, 'todo-page');
assert.ok(repaired.summary.length >= 24);
assert.equal(repaired.tests[0].action, 'assert-blocks');

// 5. OSINT: shell/login responses are unknown, never "found".
assert.equal(decideExists('instagram', 'zzqq', { status: 302, location: 'https://www.instagram.com/accounts/login/', text: '' }), null);
assert.equal(decideExists('instagram', 'github', { status: 200, text: '"username":"github"' }), true);
assert.equal(decideExists('twitter', 'github', { status: 200, text: '<title>X</title>' }), null);
assert.equal(decideExists('pinterest', 'zzqq', { status: 200, text: '<title></title>' }), null);
assert.equal(decideExists('tiktok', 'zzqq', { status: 200, text: 'shell', truncated: false }), false);
assert.equal(decideExists('tiktok', 'github', { status: 200, text: '"uniqueId":"github"' }), true);
assert.equal(decideExists('twitch', 'zzqq', { status: 200, text: '<title>Twitch</title>' }), false);
assert.equal(decideExists('twitch', 'github', { status: 200, text: '<title>GitHub - Twitch</title>' }), true);
assert.equal(decideExists('github', 'zzqq', { status: 404, text: '' }), false);
assert.equal(decideExists('reddit', 'github', { status: 403, text: '' }), null);
assert.equal(decideExists('reddit', 'zzqq', { status: 200, text: '<title>Reddit</title>' }), null);
assert.equal(decideExists('youtube', 'nasa', { status: 200, text: '<title>NASA - YouTube</title>' }), true);

// 6. Corrective retry: first reply invalid, second valid -> 200 (mocked upstream).
process.env.NVIDIA_API_KEY = process.env.NVIDIA_API_KEY || 'test-only-not-a-real-key';
const planHandler = (await import('../lib/api/agent-plan.js')).default;
function mockRes() {
  return {
    statusCode: 0, headers: {}, body: '',
    setHeader(k, v) { this.headers[k] = v; },
    end(b) { this.body = b; }
  };
}
{
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (_url, options) => {
    calls++;
    const body = JSON.parse(options.body);
    const content = calls === 1
      ? JSON.stringify({ slug: 'x', title: 'x', summary: 'x', blocks: [], tests: [] })
      : JSON.stringify(bmi);
    if (calls === 2) assert.match(body.messages[1].content, /previous reply was rejected/);
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
  };
  try {
    const res = mockRes();
    await planHandler({ method: 'POST', body: { prompt: 'Build a BMI calculator' } }, res);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(JSON.parse(res.body).spec.slug, 'bmi-calculator');
    assert.equal(calls, 2);
  } finally { globalThis.fetch = originalFetch; }
}

console.log('ws-b-sliceb ok');
