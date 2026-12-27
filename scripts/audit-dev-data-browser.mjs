/**
 * Headless Chrome audit for Developer / Calculators / Text / Files & Data.
 * Writes JSON report to /tmp/megaplan-audit-dev-data.json
 *
 *   node scripts/audit-dev-data-browser.mjs [baseUrl]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const BASE = process.argv[2] || 'http://127.0.0.1:4173';
const CATS = new Set(['Developer', 'Calculators', 'Text', 'Files & Data']);
const TIMEOUT_MS = 12000;
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';

const tools = JSON.parse(fs.readFileSync(path.join(root, 'data/tools.json'), 'utf8'))
  .filter(t => CATS.has(t.category));

/** Per-slug fixtures: fill + expect (substring or regex). */
const FIX = {
  'word-counter': { text: 'one two three', expect: /Words:\s*3/ },
  'character-counter': { text: 'abc de', expect: /Characters:\s*6/ },
  'sentence-counter': { text: 'Hello world. How are you?', expect: /Sentences:\s*[12]/ },
  'paragraph-counter': { text: 'A\n\nB', expect: /Paragraphs:\s*2/ },
  'reading-time-calculator': { text: 'word '.repeat(250), expect: /Reading time/ },
  'case-converter': { text: 'hello WORLD', extras: { case: 'upper' }, expect: /HELLO WORLD/ },
  'title-case': { text: 'hello world', expect: /Hello World/ },
  'uppercase-converter': { text: 'Hi', expect: /^HI$/ },
  'lowercase-converter': { text: 'Hi', expect: /^hi$/ },
  'whitespace-cleaner': { text: 'a   b\n\n\nc', expect: /a b/ },
  'trim-lines': { text: '  a  \n  b  ', expect: /^a\nb$/ },
  'remove-duplicate-lines': { text: 'a\nb\na', expect: /^a\nb$/ },
  'sort-lines': { text: 'c\na\nb', expect: /^a\nb\nc$/ },
  'reverse-lines': { text: 'a\nb\nc', expect: /^c\nb\na$/ },
  'number-lines': { text: 'a\nb', expect: /1\. a/ },
  'list-to-csv': { text: 'apple\nbanana, split', expect: /apple|banana/ },
  'csv-to-list': { text: 'a,b\n1,2', expect: /a b|1 2/ },
  'find-and-replace': { text: 'foo bar foo', extras: { find: 'foo', repl: 'x' }, expect: /x bar x/ },
  'slug-generator': { text: 'Hello World!', expect: /hello-world/ },
  'markdown-cleaner': { text: '# Hi **bold**', expect: /Hi bold/ },
  'html-text-extractor': { text: '<p>Hello <b>World</b></p>', expect: /Hello\s*World/ },
  'text-to-qr': { text: 'megaplan', expect: /QR|PNG|saved/i },
  'qr-to-text': { special: 'qr-image', expect: /MegaPLAN-QR|Error:|QR/i },
  'morse-encoder': { text: 'SOS', expect: /\.\.\./ },
  'morse-decoder': { text: '... --- ...', expect: /SOS/i },
  'nato-phonetic-converter': { text: 'AB', expect: /Alfa|Alpha/ },
  'leetspeak-converter': { text: 'test', expect: /7357|t357|735t/i },
  'unicode-inspector': { text: 'A', expect: /U\+0041/ },
  'unicode-normalizer': { text: 'é', expect: /NFC/ },
  'text-repeater': { text: 'x', extras: { times: '2' }, expect: /^x\nx$/ },
  'random-line-picker': { text: 'a\nb\nc', expect: /^(a|b|c)$/ },
  'random-word-picker': { text: 'one two three', expect: /^(one|two|three)$/ },
  'lorem-ipsum-generator': { text: '', expect: /Lorem ipsum/ },
  'palindrome-checker': { text: 'racecar', expect: /Palindrome/ },
  'anagram-checker': { text: 'listen', extras: { other: 'silent' }, expect: /Anagram/ },
  'text-statistics': { text: 'one two', expect: /Words:\s*2/ },
  'text-diff': { special: 'diff', a: 'one\ntwo', b: 'one\nthree', expect: /Line 2/ },
  'json-formatter': { text: '{"a":1}', expect: /"a":\s*1/ },
  'json-minifier': { text: '{\n  "a": 1\n}', expect: /^\{\"a\":1\}$/ },
  'json-validator': { text: '{"ok":true}', expect: /Valid JSON/ },
  'json-to-csv': { text: '[{"n":"Ada","a":1}]', expect: /n,a|Ada/ },
  'csv-to-json': { text: 'n,a\nAda,1', expect: /"n"/ },
  'yaml-formatter': { text: 'a:\n\tb: 1', expect: /a:/ },
  'xml-formatter': { text: '<root><a>1</a></root>', expect: /<root>/ },
  'xml-validator': { text: '<ok/>', expect: /Valid XML/ },
  'base64-encoder': { text: 'hi', expect: /aGk=/ },
  'base64-decoder': { text: 'aGk=', expect: /^hi$/ },
  'url-encoder': { text: 'a b', expect: /a%20b/ },
  'url-decoder': { text: 'a%20b', expect: /^a b$/ },
  'jwt-decoder': {
    text: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiIxIn0.',
    expect: /header|payload|sub/i
  },
  'uuid-generator': { text: '', expect: /[0-9a-f-]{36}/i },
  'nano-id-generator': { text: '', expect: /.{10,}/ },
  'sha-256-hash': { text: 'x', expect: /^[0-9a-f]{64}$/i },
  'sha-512-hash': { text: 'x', expect: /^[0-9a-f]{128}$/i },
  'md5-hash': { text: 'x', expect: /^[0-9a-f]{32}$/i },
  'hmac-helper': { text: 'msg', extras: { key: 'secret' }, expect: /[0-9a-f]{16,}/i },
  'regex-tester': { text: 'abc 123', extras: { pattern: '\\d+', flags: 'g' }, expect: /123/ },
  'regex-generator-helper': { special: 'select-run', expect: /@|\\d|http/ },
  'cron-expression-helper': { text: '0 9 * * 1-5', expect: /Minute/ },
  'unix-timestamp-converter': { text: '1700000000', expect: /ISO/ },
  'epoch-converter': { text: '1700000000', expect: /ISO|Seconds/ },
  'http-header-viewer': { text: 'https://example.com/', expect: /header|status|error|Content|HTTP|example/i },
  'user-agent-parser': { text: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0', expect: /browser|Chrome|Windows/i },
  'mime-type-lookup': { text: 'png', expect: /image\/png/ },
  'url-parser': { text: 'https://example.com/a?q=1#h', expect: /example\.com/ },
  'html-escape': { text: '<b>', expect: /&lt;b&gt;/ },
  'html-unescape': { text: '&lt;b&gt;', expect: /<b>/ },
  'sql-formatter': { text: 'select a from t where x=1', expect: /SELECT|FROM/i },
  'markdown-preview': { text: '# Hello', expect: /<h1>Hello<\/h1>/ },
  'json-path-helper': { text: '{"a":{"b":2}}', extras: { path: 'a.b' }, expect: /2/ },
  'json-pointer-helper': { text: '{"a":{"b":2}}', extras: { path: '/a/b' }, expect: /2/ },
  'semver-calculator': { special: 'semver', expect: /A|B|=|>|</ },
  'color-hex-converter': { text: '#336699', expect: /RGB|51/ },
  'rgb-hsl-converter': { nums: ['255', '0', '0'], expect: /hsl|HSL|#FF0000/i },
  'css-minifier': { text: 'a { color: red; }', expect: /a\{color:red\}/ },
  'js-minifier': { text: 'const  a = 1;\n// x\nconst b = 2;', expect: /const/ },
  'html-minifier': { text: '<div>  <b>x</b>  </div>', expect: /<div><b>x<\/b><\/div>/ },
  'ip-subnet-calculator': { text: '192.168.1.10/24', expect: /Network:\s*192\.168\.1\.0/ },
  'cidr-calculator': { text: '10.0.0.5/8', expect: /Network:\s*10\.0\.0\.0/ },
  'byte-converter': { nums: ['1024'], from: 'B', to: 'KB', expect: /1\s*KB|1 KB/ },
  'file-hash-checker': { file: true, expect: /SHA-256/ },
  'random-hex-generator': { text: '', expect: /[0-9a-f]{8,}/i },
  'random-string-generator': { text: '', extras: { len: '8' }, expect: /^.{8}$/ },
  'package-name-checker': { text: 'my-pkg', expect: /valid/i },
  'percentage-calculator': { nums: ['200', '10'], expect: /20/ },
  'discount-calculator': { nums: ['100', '20'], expect: /80/ },
  'tip-calculator': { nums: ['100', '15'], expect: /15|115/ },
  'markup-calculator': { nums: ['100', '25'], expect: /125/ },
  'margin-calculator': { nums: ['125', '100'], expect: /20/ },
  'profit-calculator': { nums: ['200', '150'], expect: /50/ },
  'break-even-calculator': { nums: ['1000', '25'], expect: /40/ },
  'gst-calculator': { nums: ['100', '18'], expect: /18|118/ },
  'sales-tax-calculator': { nums: ['100', '8'], expect: /8|108/ },
  'vat-calculator': { nums: ['100', '20'], expect: /20|120/ },
  'emi-calculator': { nums: ['100000', '10', '12'], expect: /Monthly/ },
  'loan-amortization': { nums: ['10000', '12', '6'], expect: /Balance|Payment|Month/i },
  'compound-interest': { nums: ['1000', '5', '2'], expect: /1102|Future/ },
  'simple-interest': { nums: ['1000', '5', '2'], expect: /100|1100/ },
  'inflation-calculator': { nums: ['100', '5', '2'], expect: /110|Future/ },
  'roi-calculator': { nums: ['100', '150'], expect: /50/ },
  'roas-calculator': { nums: ['500', '100'], expect: /5/ },
  'salary-calculator': { nums: ['120000', '12000'], expect: /108000|9000/ },
  'hourly-rate-calculator': { nums: ['104000', '40', '52'], expect: /50/ },
  'bmi-calculator': { nums: ['70', '1.75'], expect: /BMI/ },
  'bsa-calculator': { nums: ['70', '175'], expect: /BSA|m²|m2/i },
  'anion-gap-calculator': { nums: ['140', '104', '24'], expect: /12/ },
  'corrected-calcium-calculator': { nums: ['8', '3'], expect: /8\.8|Corrected/ },
  'creatinine-clearance': { nums: ['40', '70', '1.0', '1'], expect: /mL\/min|Cockcroft/ },
  'body-fat-calculator': { nums: ['22', '30', '1'], expect: /%/ },
  'calorie-estimate': { nums: ['70', '175', '30', '1'], expect: /kcal|BMR/ },
  'iv-flow-rate-helper': { nums: ['1000', '480', '20'], expect: /gtt/ },
  'drug-dilution-helper': { nums: ['10', '1', '100'], expect: /Stock volume|Diluent/ },
  'concentration-calculator': { nums: ['5', '2'], expect: /2\.5/ },
  'molarity-calculator': { nums: ['10', '58.44', '1'], expect: /mol\/L/ },
  'unit-converter': { nums: ['1'], from: 'm', to: 'cm', expect: /100/ },
  'length-converter': { nums: ['1'], from: 'm', to: 'cm', expect: /100/ },
  'weight-converter': { nums: ['1'], from: 'kg', to: 'g', expect: /1000/ },
  'area-converter': { nums: ['1'], from: 'm2', to: 'cm2', expect: /10000/ },
  'volume-converter': { nums: ['1'], from: 'L', to: 'mL', expect: /1000/ },
  'speed-converter': { nums: ['1'], from: 'm/s', to: 'km/h', expect: /3\.6/ },
  'data-size-converter': { nums: ['1'], from: 'KB', to: 'B', expect: /1024/ },
  'temperature-converter': { special: 'temp', expect: /32|°F/ },
  'age-calculator': { special: 'age', expect: /years/ },
  'date-difference': { special: 'dates', expect: /days/ },
  'business-days-calculator': { special: 'bizdays', expect: /business/i },
  'time-difference': { special: 'times', expect: /h|min/ },
  'time-zone-converter': { special: 'tz', expect: /./ },
  'csv-cleaner': { text: ' a , b \n 1 , 2 ', expect: /a,b|1,2/ },
  'csv-deduplicator': { text: 'a,b\n1,2\n1,2', expect: /^a,b\n1,2$/ },
  'csv-column-selector': { text: 'a,b,c\n1,2,3', extras: { cols: '1,3' }, expect: /a,c|1,3/ },
  'csv-splitter': { text: 'h\n' + Array.from({ length: 5 }, (_, i) => i).join('\n'), extras: { n: '2' }, expect: /part/i },
  'csv-merger': { text: 'a,b\n1,2\n---\na,b\n3,4', expect: /3,4/ },
  'csv-transposer': { text: 'a,b\n1,2', expect: /a,1|b,2/ },
  'csv-to-tsv': { text: 'a,b\n1,2', expect: /\t/ },
  'tsv-to-csv': { text: 'a\tb\n1\t2', expect: /a,b/ },
  'json-lines-cleaner': { text: '{ "a" : 1 }\n{ "b" : 2 }', expect: /^\{\"a\":1\}\n\{\"b\":2\}$/ },
  'json-lines-merger': { text: '{"a":1}\n{"b":2}', expect: /\[\s*\{/ },
  'txt-to-csv': { text: 'one two\nthree four', expect: /one,two|one/ },
  'csv-to-xlsx': { text: 'a,b\n1,2', expect: /xlsx|XLSX|Saved|Wrote|Downloaded/i },
  'xlsx-to-csv': { file: '/tmp/audit-xlsx-to-csv.xlsx', expect: /name,qty|Ada/ },
  'file-renamer-pattern-generator': { text: 'a.png\nb.png', extras: { p: 'img-{n}' }, expect: /img-1\.png/ },
  'folder-tree-generator': { text: 'src/a.js\nsrc/b/c.js\nreadme.md', expect: /src|├|└|│/ },
  'file-extension-extractor': { text: 'a.png\nb.tar.gz', expect: /png|gz|tar\.gz/ },
  'duplicate-filename-finder': { text: 'a\nb\na', expect: /a ×2/ },
  'file-size-calculator': { nums: ['2048'], expect: /KB|2\.00|2048/ },
  'checksum-manifest-generator': { file: true, expect: /[0-9a-f]{16,}/i },
  'data-uri-encoder': { file: true, expect: /data:/ },
  'data-uri-decoder': { text: 'data:text/plain;base64,aGk=', expect: /hi|Payload|Decoded|text\/plain/i },
  'line-ending-converter': { text: 'a\nb', extras: { le: 'crlf' }, expect: /a/ },
  'utf-8-inspector': { text: 'A', expect: /41/ },
  'binary-viewer-helper': { file: true, expect: /[0-9a-f]{2}/i },
  'product-directory': { special: 'price-list', text: 'title,price\nWidget,₹100\nGadget,$20', expect: /title|price|INR|USD|Widget/i }
};

function defaultFix(tool) {
  if (tool.category === 'Calculators') return { nums: ['10', '5', '2', '1'], expect: /./ };
  if (tool.category === 'Developer') return { text: '{"x":1}', expect: /./ };
  if (tool.category === 'Text') return { text: 'Hello world.', expect: /./ };
  return { text: 'a,b\n1,2', expect: /./ };
}

/** Desk mounts desktop + phone panes; pick the visible control (non-zero box). */
async function visible$(page, selector) {
  const handle = await page.evaluateHandle((sel) => {
    const nodes = [...document.querySelectorAll(sel)];
    return nodes.find(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }) || null;
  }, selector);
  const el = handle.asElement();
  if (!el) { await handle.dispose(); return null; }
  return el;
}

async function setVisible(page, selector, value) {
  return page.evaluate((sel, v) => {
    const nodes = [...document.querySelectorAll(sel)];
    const el = nodes.find(n => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
      || nodes[0];
    if (!el) return false;
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, selector, value);
}

async function readVisibleOut(page) {
  return page.evaluate(() => {
    const nodes = [...document.querySelectorAll('#tool-out')];
    const el = nodes.find(n => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
      || nodes[0];
    return el?.textContent || '';
  });
}

async function waitOut(page, prev, ms = TIMEOUT_MS) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const text = await readVisibleOut(page);
    if (text && text !== prev && text !== 'Working…') return text;
    await new Promise(r => setTimeout(r, 80));
  }
  return readVisibleOut(page);
}

async function runOne(page, tool) {
  const fix = FIX[tool.slug] || defaultFix(tool);
  if (fix.skip) return { status: 'skipped', reason: fix.skip };

  const url = `${BASE}/tools/${encodeURIComponent(tool.slug)}`;
  await page.goto(url, { waitUntil: 'networkidle0', timeout: TIMEOUT_MS });
  await page.waitForSelector('[data-tool-mount], .tool-pane, #run', { timeout: TIMEOUT_MS });

  // Ensure mount finished
  await page.waitForFunction(() => {
    return document.querySelector('#run') || document.querySelector('.tool-pane');
  }, { timeout: TIMEOUT_MS });

  let runBtn = await visible$(page, '#run');
  if (!runBtn) {
    // Price List CSV Cleaner and a few bespoke UIs use a different primary id/label.
    runBtn = await page.evaluateHandle(() => {
      const labels = /^(clean csv|run|convert|calculate|count business days|compare|hash|encode|extract(?: csv)?|read qr|age|difference|show pattern|view)$/i;
      const candidates = [...document.querySelectorAll('button.btn.primary, button[id$="-run"], button')];
      return candidates.find(el => {
        const r = el.getBoundingClientRect();
        if (!(r.width > 0 && r.height > 0)) return false;
        const t = (el.textContent || '').trim();
        return labels.test(t) || /^-run$/.test(el.id) || /-run$/.test(el.id);
      }) || null;
    }).then(h => h.asElement());
  }
  if (!runBtn) return { status: 'fail', reason: 'no visible run button', out: '' };

  // Special UIs
  if (fix.special === 'diff') {
    await setVisible(page, '#a', fix.a);
    await setVisible(page, '#b', fix.b);
  } else if (fix.special === 'semver') {
    // defaults already set
  } else if (fix.special === 'temp') {
    await setVisible(page, '#n0', '0');
    await setVisible(page, '#from', 'C');
    await setVisible(page, '#to', 'F');
  } else if (fix.special === 'age') {
    await setVisible(page, '#dob', '2000-01-01');
  } else if (fix.special === 'dates' || fix.special === 'bizdays') {
    await setVisible(page, '#a', '2024-01-01');
    await setVisible(page, '#b', '2024-01-10');
  } else if (fix.special === 'times') {
    await setVisible(page, '#a', '09:00');
    await setVisible(page, '#b', '17:30');
  } else if (fix.special === 'tz') {
    await setVisible(page, '#time', '2024-06-15T12:00');
    await setVisible(page, '#from', 'America/New_York');
    await setVisible(page, '#to', 'Asia/Kolkata');
  } else if (fix.special === 'price-list') {
    await page.evaluate((v) => {
      const ta = [...document.querySelectorAll('textarea')].find(n => {
        const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0;
      });
      if (ta) { ta.value = v; ta.dispatchEvent(new Event('input', { bubbles: true })); }
    }, fix.text);
  } else if (fix.special === 'qr-image') {
    const pngPath = '/tmp/audit-qr.png';
    if (!fs.existsSync(pngPath)) return { status: 'fail', reason: 'missing /tmp/audit-qr.png fixture', out: '' };
    const input = await visible$(page, '#file') || await page.$('input[type=file]');
    if (!input) return { status: 'fail', reason: 'no file input for QR', out: '' };
    await input.uploadFile(pngPath);
  } else if (fix.file) {
    const input = await visible$(page, '#file') || await page.$('input[type=file]');
    if (!input) return { status: 'fail', reason: 'no file input', out: '' };
    const tmp = typeof fix.file === 'string' ? fix.file : path.join('/tmp', `audit-${tool.slug}.bin`);
    if (typeof fix.file !== 'string') fs.writeFileSync(tmp, Buffer.from('MegaPLAN audit fixture\n'));
    await input.uploadFile(tmp);
  } else if (fix.nums) {
    for (let i = 0; i < fix.nums.length; i++) {
      await setVisible(page, `#n${i}`, fix.nums[i]);
    }
    if (fix.from) await setVisible(page, '#from', fix.from);
    if (fix.to) await setVisible(page, '#to', fix.to);
  } else if (fix.text != null) {
    await setVisible(page, '#tool-in', fix.text);
  }

  if (fix.extras) {
    for (const [k, v] of Object.entries(fix.extras)) {
      await setVisible(page, `#${k}`, v);
    }
  }

  const prev = await readVisibleOut(page);
  await runBtn.click();
  const out = (await waitOut(page, prev)).trim();

  if (!out) return { status: 'fail', reason: 'empty output', out };
  if (/^Error:/i.test(out)) return { status: 'fail', reason: 'error output', out: out.slice(0, 240) };

  // Echo / unchanged detection for text transforms (skip when compact JSON already equals cleaned form)
  if (fix.text != null && fix.text !== '' && out === fix.text.trim()
      && !/counter|inspector|statistics|validator|checker|preview|encoder|hash|generator|cleaner|list to csv/i.test(tool.title)) {
    if (/converter|decoder|formatter|extractor|selector|merger|splitter|transposer|to |from /i.test(tool.title)) {
      return { status: 'fail', reason: 'output unchanged from input', out: out.slice(0, 200) };
    }
  }

  if (fix.expect) {
    const ok = fix.expect instanceof RegExp ? fix.expect.test(out) : out.includes(String(fix.expect));
    if (!ok) return { status: 'fail', reason: 'expectation mismatch', out: out.slice(0, 300) };
  }

  return { status: 'pass', out: out.slice(0, 200) };
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
});

const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });
page.setDefaultTimeout(TIMEOUT_MS);
const client = typeof page.createCDPSession === 'function' ? await page.createCDPSession() : page._client?.();
if (client?.send) await client.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: '/tmp/megaplan-dl' }).catch(() => {});

const results = [];
for (const tool of tools) {
  const t0 = Date.now();
  try {
    const r = await Promise.race([
      runOne(page, tool),
      new Promise(resolve => setTimeout(() => resolve({ status: 'fail', reason: 'per-tool timeout' }), TIMEOUT_MS + 2000))
    ]);
    results.push({ slug: tool.slug, title: tool.title, category: tool.category, ms: Date.now() - t0, ...r });
    const mark = r.status === 'pass' ? 'PASS' : r.status === 'skipped' ? 'SKIP' : 'FAIL';
    console.log(`${mark}\t${tool.slug}\t${r.reason || ''}`);
  } catch (e) {
    results.push({ slug: tool.slug, title: tool.title, category: tool.category, ms: Date.now() - t0, status: 'fail', reason: e.message });
    console.log(`FAIL\t${tool.slug}\t${e.message}`);
  }
}

await browser.close();

const summary = {
  total: results.length,
  passed: results.filter(r => r.status === 'pass').length,
  failed: results.filter(r => r.status === 'fail').length,
  skipped: results.filter(r => r.status === 'skipped').length,
  failures: results.filter(r => r.status === 'fail'),
  results
};
const outPath = '/tmp/megaplan-audit-dev-data.json';
fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
console.log(`\nSummary: ${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped / ${summary.total}`);
console.log('Wrote', outPath);
process.exit(summary.failed ? 1 : 0);
