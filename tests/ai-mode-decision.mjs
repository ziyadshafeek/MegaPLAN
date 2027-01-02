import assert from 'node:assert';
import { parseDecision, fallbackDecision } from '../lib/api/ai-mode.js';
assert.equal(parseDecision('{"action":"run","executor":"presentation","params":{"topic":"x"}}').executor,'presentation');
assert.equal(parseDecision('```json\n{"action":"run","executor":"ppt","params":{"topic":"x"},}\n```').executor,'presentation');
assert.equal(parseDecision('<think>plan</think> {"executor":"research","params":{"topic":"y"}}').executor,'research');
assert.equal(parseDecision('{"action":"finish","summary":"Done, slides ready').action,'finish'); // truncated repair
assert.equal(parseDecision('{"decision":{"action":"run","executor":"outline","params":{}}}').executor,'outline');
assert.equal(parseDecision('not json'),null);
const fb=fallbackDecision('Make PPT on photosynthesis',[{executor:'research',ok:true,summary:'found'}]);
assert.equal(fb.executor,'presentation');
assert.equal(fallbackDecision('Make PPT',[{executor:'research',ok:true},{executor:'presentation',ok:true}]).action,'finish');
console.log('ai-mode-decision ok');
