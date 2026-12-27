/**
 * WS-D mount smoke: register() produces image file inputs for OCR titles
 * and text controls for citation / decision / study pack.
 */
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { register as registerOcr, OCR_TITLES } from '../public/js/ocr-engine.js';
import { register as registerNotes } from '../public/js/note-tools.js';
import { register as registerStudy } from '../public/js/study-tools.js';
import { formatCitation } from '../public/js/note-tools.js';

const dom = new JSDOM(`<!doctype html><html><body><div id="root"></div></body></html>`, {
  url: 'http://localhost/',
  pretendToBeVisual: true
});
Object.defineProperty(globalThis, 'window', { value: dom.window, configurable: true });
Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true });
Object.defineProperty(globalThis, 'HTMLElement', { value: dom.window.HTMLElement, configurable: true });
Object.defineProperty(globalThis, 'Node', { value: dom.window.Node, configurable: true });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
Object.defineProperty(globalThis, 'localStorage', { value: dom.window.localStorage, configurable: true });
Object.defineProperty(globalThis, 'sessionStorage', { value: dom.window.sessionStorage, configurable: true });
globalThis.Blob = dom.window.Blob;
globalThis.URL = dom.window.URL;
globalThis.File = dom.window.File;

const handlers = {};
registerOcr(handlers);
registerNotes(handlers);
registerStudy(handlers);

const root = document.getElementById('root');
const tool = { title: 'OCR Image to Text', category: 'OCR & AI', slug: 'ocr-image-to-text', description: 'Read text from images.' };

handlers['OCR Image to Text'](root, tool);
assert.ok(root.querySelector('#file'), 'OCR mounts a file input');
assert.equal(root.querySelector('#file').getAttribute('accept'), 'image/*');
assert.ok(root.querySelector('#run'), 'OCR has a run button');
assert.match(root.textContent, /Reads text from the image/);

handlers['Receipt OCR'](root, { ...tool, title: 'Receipt OCR' });
assert.ok(root.querySelector('#file'));
assert.equal(root.querySelector('#file').multiple, false);

handlers['Citation Formatter'](root, { title: 'Citation Formatter', category: 'Education', slug: 'citation-formatter', description: 'Format citations.' });
assert.ok(root.querySelector('#tool-in'), 'Citation has text input');
assert.ok(root.querySelector('#cite-style'));
root.querySelector('#tool-in').value = '10.1000/xyz';
root.querySelector('#run').click();
assert.match(root.querySelector('#tool-out').textContent, /doi\.org\/10\.1000\/xyz/);
assert.match(root.querySelector('#tool-out').textContent, /\(n\.d\.\)/);

handlers['Decision Table Maker'](root, { title: 'Decision Table Maker', category: 'Productivity', slug: 'decision-table-maker', description: 'Weighted scores.' });
assert.ok(root.querySelector('#tool-in'));
root.querySelector('#tool-in').value = 'Cost:3\nQuality:5\n\nA | 8 | 6\nB | 5 | 9';
await root.querySelector('#run').onclick();
assert.match(root.querySelector('#tool-out').textContent, /Weighted total|Top:/);

handlers['PDF Study Pack Maker'](root, { title: 'PDF Study Pack Maker', category: 'Education', slug: 'pdf-study-pack-maker', description: 'Study pack.' });
assert.ok(root.querySelector('#tool-in'));
assert.ok(root.querySelector('#make-pdf'));
root.querySelector('#make-pdf').checked = false;
root.querySelector('#tool-in').value = '# Topic\nThe mitochondria produce ATP. Chlorophyll absorbs light. Ribosomes build proteins.';
await root.querySelector('#run').onclick();
assert.match(root.querySelector('#tool-out').textContent, /Study Pack|Outline|Questions/i);

assert.equal(typeof formatCitation('10.1000/xyz', 'APA'), 'string');
for (const title of OCR_TITLES.slice(0, 7)) assert.ok(handlers[title]);

console.log('ok   WS-D mount + citation + decision + study pack UI');
console.log('1/1 WS-D mount tests passed');
