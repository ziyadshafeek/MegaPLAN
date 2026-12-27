# MegaPLAN implementation plan

Date: 2026-12-27  
Live site: https://mega-plan.vercel.app  
Repo baseline: `main` @ `3f6d702`  
This document is the source of truth for the parallel implementation agents. Read `docs/DESIGN.md` before touching UI.

The owner confirmed the homepage **loads**. This plan does **not** treat the product as fully down. It records what works, what is incomplete, and how to finish every intended feature so tools, wiki, and agents actually do useful work.

---

## 1. Diagnosis (measured 2026-12-27)

### 1.1 What is working

| Surface | Evidence |
|---|---|
| Homepage HTML + CSS + JS | `GET /` 200. Headless Chrome rendered the desk: Wiki Agent, 590 tools, folder sidebar. Boot screen cleared. |
| Static assets | `/app.js`, `/styles.css`, `/js/*`, `/data/tools.json` (590), `/agent`, `/agent/view`, favicon, manifest all 200. |
| Local SPA | `scripts/dev-server.mjs` serves `/tools/word-counter` as `index.html`. |
| Inspect / DNS | `POST /api/inspect` returned example.com headers and DNS. Private IP blocking remains required. |
| Maps geocode | `POST /api/maps` `{action:geocode,q:Trivandrum}` returned OSM/Nominatim Thiruvananthapuram. |
| OSINT username | `POST /api/osint` `{username:nasa}` returned public platform checks. |
| Agent health | `GET /api/agent-health` → `aiConfigured: true`, `githubConfigured: false`, `actionsConfigured: false`. |
| Split PDF route | Exists; GET correctly 405 POST only. |
| City / map snapshots | `/api/source-status`: 6 OSM cells, 528 place occurrences, 120 Trivandrum shops, 1 music place. |
| Music snapshot | 497 MusicBrainz CC0 names indexed (bounded sample, last success 2026-09-26). |
| Presentation **locally** | `POST /api/presentation` on the local server returned a real PPTX ZIP. Handler imports on Node. |
| Test suite | `npm test` passed on this checkout (mount/routing/honesty; **not** 590 browser E2E). |
| PDF studio code | `pdf-engine.js` implements merge/split/compress/OCR/n-up/booklet/fill and limited Office wraps. Coverage test only checks titles exist. |
| Image OCR | `Image OCR` accepts an image and runs tesseract.js. |
| Audio Studio / games / maps UI | Dedicated mounts exist (`audio-studio.js`, `games.js`, `maps-tool.js`). |
| Self Agent path | Browser BYOK; key stays in `sessionStorage`. Does not need the hosted key. |
| Wiki local outline | `createLocalDraft` exists when hosted writing fails. Preview + local save can work without GitHub. |

### 1.2 What is incomplete or broken (site still loads)

These are the reasons the product feels “not working” even though `/` renders.

1. **Production SPA deep links 404.**  
   Live `GET /tools/ai-mode`, `/tools/word-counter`, `/folder/pdf`, `/wiki`, `/self`, `/desk/home` all return Vercel **404**. The homepage `/` still loads. API rewrites in the same `vercel.json` **do** work. Refreshing or sharing a tool/wiki URL dies. Wiki `tool-link` blocks navigate to `/tools/:slug` and 404. Local server does not have this bug.  
   Cause: `cleanUrls: true` plus rewrite destinations of `/index.html`. Vercel requires extensionless destinations when clean URLs are on, so those SPA rules never serve `public/index.html`. Planner shell change: destinations are now `/index`. WS-A must confirm on the next production deploy that `/tools/word-counter` returns the desk HTML.

2. **Pinned Audio Studio is unreachable from the home grid.**  
   `APPS` gives both AI Mode and Audio Studio `kind: 'tool'`. Home/sidebar/mobile pins use `data-app="${kind}"`. `openApp('tool')` always opens the first match (AI Mode).

3. **Hosted writing is configured but failing.**  
   Health reports `aiConfigured: true`, but live `POST /api/ai` and `POST /api/agent-plan` return `The writing assistant is temporarily unavailable.` (mapped 502). Wiki Agent **Run**, OCR & AI writing tools, Agentic PDF AI split, AI Mode planning, and YouTube “Summarize with AI” all depend on this. Local outline still works. Self Agent still works with a user key. Operator must rotate/repair `NVIDIA_API_KEY` on **Vercel** (GitHub secrets are not visible to the website). Code must surface a clear unavailable state and keep local/BYOK paths working.

4. **`/api/presentation` is unavailable in production.**  
   Live GET/POST return 500 `Handler presentation is unavailable`. Local POST builds a PPTX. Likely Vercel bundle miss for `pptxgenjs` / presentation helpers. Presentation Creator and AI Mode “make a PPT” fail on the live site.

5. **YouTube transcript and playlist fail on production.**  
   Live transcript for captioned videos returned `triedTracks: 0` and “YouTube blocked the request.” Playlist extract failed. UI exists; the serverless fetch path is not succeeding from Vercel.

6. **AI Mode does not run tools.**  
   `planner.js` and `toolbus.js` exist on `main` (PR #6) but `ai-mode.js` never imports them. Run calls `/api/ai` for a chat plan, asks the user to open Agentic PDF Splitter, and prints Gemini/NotebookLM prompt templates. It does not OCR, split, merge, or chain tools.

7. **Wiki publish / GitHub runner are unconfigured.**  
   `githubConfigured` and `actionsConfigured` are false. Local wiki save is the supported path until operator tokens exist. Do not pretend Deploy published.

8. **Many registry “live” tools do not do the named job.** See §3.

9. **Unmerged branch `arena/01a0e1a1-megaplan` already rebuilt OCR, notes, business PDFs, video, and AI Mode** on top of an older main. Do **not** merge it blindly. Cherry-pick ideas only after this plan’s module split; production is `main`.

10. **Directory / collection limits.** Product index is empty (no authorized feed). MusicBrainz scheduled jobs have been failing. Image links: 48 candidates, 0 public. Inception key not configured. These must stay honest; replace useless customer tools rather than fake coverage.

### 1.3 Shared interfaces (do not break)

Keep these contracts so workstreams can land independently.

**Registry row** (`data/tools.json` and identical `public/data/tools.json`):

```json
{ "slug": "kebab", "title": "Exact Title", "category": "PDF", "status": "live", "processing": "browser|hybrid|server", "description": "plain customer sentence", "privacy": "local where practical", "adSlots": ["top","inline","bottom"] }
```

`status` after this program: only `live`. Remove `beta` and `catalogued` by finishing or replacing the tool.

**Mount**

```js
// public/js/engines.js
export async function mountTool(root, tool)
// HANDLERS[tool.title](root, tool)
```

Every runner must render a real control surface. Shared chrome:

- `#tool-in`, `#run`, `#tool-out`, `#copy`, `#file`, `#drop`, `#n0`… for ToolBus
- `mountShell` / `textForm` / `fileForm` / `calcForm` from `kit.js`
- Downloads named `megaplan-*`

**Tool module contract** (new files):

```js
/** @typedef {{ title: string, slug: string, category: string }} Tool */
export function register(handlers) {
  handlers['Exact Title'] = (root, tool) => { /* mount */ };
}
```

**AI Mode step**

```js
{ id, kind: 'tool'|'capability'|'open'|'gap', action: 'auto'|'open'|'refuse', tool, title, why, input?: 'text'|'file'|'none' }
```

**Wiki spec** — unchanged: blocks `hero, text, markdown, list, table, note, tool-link, calculator, faq, api`. `api.expression` stays `^[0-9a-zA-Z_+\-*/().\s]+$`.

**Hosted AI response** — `{ text }` or `{ spec }` only. Never return model ids, provider names, or raw upstream errors.

**CSS / DOM the shell owns** — `.desktop`, `.android`, `.boot`, `#composer`, `#pal-q`, `[data-agent]`, `[data-tool-mount]`, `[data-app]`, `[data-folder]`, `[data-slug]`. Implementation agents style tools with existing `.tool-pane`, `.panel`, `.btn`, `.field`, `.dropzone`, `.out`. Do not invent a second design system.

**Env (never commit values)**

| Name | Where | Used for |
|---|---|---|
| `NVIDIA_API_KEY` | Vercel + GitHub Actions | Hosted `/api/ai`, `/api/agent-plan` |
| `NVIDIA_AGENT_MODEL` | optional | Defaults in `lib/nvidia.js` only |
| `VERCEL_TOKEN` | GitHub Actions | Sync AI env to Vercel |
| `GITHUB_TOKEN`, `AGENT_WRITE_TOKEN`, `GITHUB_OWNER`, `GITHUB_REPO`, `GITHUB_BRANCH` | Vercel | Wiki publish |
| `GITHUB_ACTIONS_DISPATCH_TOKEN` | Vercel | Autonomous runner |
| `BRAVE_SEARCH_API_KEY` | Vercel optional | Presentation web search; Wikipedia works without it |
| `INCEPTION_API_KEY` | Vercel optional | Only if the Inception tool is kept; otherwise replace the tool |
| `DATA_INGEST_TOKEN` | local/operator | Directory writes; Vercel stays read-only |
| `AUTHORIZED_PRODUCT_FEED` + feed secrets | operator | Product import; never scrape shops |

Prefer client-side or keyless public APIs (pdf-lib, pdf.js, tesseract.js, lamejs, OSM/Nominatim/Overpass, MusicBrainz, Wikipedia). YouTube/SlideShare downloaders must not fetch private media or bypass controls.

---

## 2. Product rules for every workstream

- Real-world utility only. No placeholders, mocks, coming-soon, or identity functions (`s => s`) dressed up as tools.
- If a job cannot be done lawfully or in-browser, **replace** the registry row with a useful alternative and say why.
- Honest limits in customer language. No model/provider names on customer pages.
- Files stay on device when the job can run in the browser.
- Mobile and desktop. Touch ≥ 40px, inputs 16px on coarse pointers.
- Vercel: static `public/`, one `api/index.js` router, handlers in `lib/api/`.
- `npm test` and `python3 scripts/validate_registry.py` must pass.
- Do not replace the file-desk with a marketing card grid. Wiki Agent and Self Agent stay on the home screen.

---

## 3. Tool honesty audit and replacements

Registry today: **590** tools — 547 `live`, 40 `beta`, 3 `catalogued`. Mount tests only prove a page appears.

### 3.1 Replace (useless, unlawful, or fake)

| Current | Why it fails | Replace with | Why the replacement is useful |
|---|---|---|---|
| YouTube Video Downloader | Catalogued refusal; cannot download | Keep **YouTube Transcript** (already exists) and add **YouTube Caption Downloader** if transcript API is fixed | People need captions/SRT, not a pirate download |
| YouTube Audio Extractor | Same refusal | **YouTube Chapters from Captions** (exists as Chapter Generator) | Study workflow without ripping audio |
| SlideShare Downloader | Refusal / scrape | **Slide Outline from PDF** (user uploads a deck they own → page text outline) | Legitimate study notes |
| Network Speed Test Interface | Explicitly does not test speed | **Connection Information** (online/offline, effectiveType if present, RTT via `/api/inspect` to a public URL the user pastes) | Real diagnostics without a fake speed farm |
| Product Directory / Product Search | 0 products, scraping forbidden | **Price List CSV Cleaner** (normalize a CSV the user already has: title, price, currency, URL) | Useful for a seller’s own list |
| Inception Labs tool | Key not configured; extra vendor surface | **Self Agent shortcut** page that opens Self Agent | BYOK already works |
| Map Auto Scraper | Visitor scraping retired | **Saved Map Scans** (IndexedDB list of the user’s manual scans) | Matches current architecture |
| Kerala Expansion / 10 Day Sprint as customer tools | Operator collector, not a visitor job | **Kerala District Lookup** using published OSM snapshot + `/api/maps` | Read-only public data |
| Placeholder Image Generator | Toy canvas | **Open Graph Image Maker** that actually draws title + size presets (1200×630, 1080×1080) | Real social/image job |
| Barcode Generator | Stores payload, does not draw a barcode | **Code 128 / EAN barcode PNG** drawn on canvas | Printable barcode |
| Color Blindness Simulator | Grayscale only | **Color-vision simulation** (protan/deutan/tritan matrices) | Real accessibility check |
| Public Image Downloader | Tells user to open a URL | **Image URL Saver** that fetches a public image the user has rights to, with CORS/honest failure | Actual download when the host allows |
| Webpage Asset Saver | Dumps inspect JSON | Keep inspect under OSINT; replace this row with **Public Page Text Extractor** via `/api/inspect` metadata + readable text snippet | Useful research |

### 3.2 Finish in place (named job is valid)

**Identity / no-op (must become real):**

- Citation Formatter — parse DOI/URL/plain citation → APA/MLA/Chicago/Vancouver
- Subtitle Timing Helper — shift/scale SRT/VTT timestamps
- Decision Table Maker — options × criteria weighted scores
- Subtitle Formatter — currently only strips `\r`; emit valid SRT

**OCR cluster wired as text assistants (cannot take an image):**

OCR Image to Text, Handwriting OCR, Receipt OCR, Invoice OCR, Table OCR, Form OCR, ID Document OCR. Rebuild on tesseract.js + field parsers. ID OCR must mask all but last 4 and never upload.

**Writing tools that can stay assistant-backed** once `/api/ai` works: summarizers, rewriters, flashcards, quiz. They must still work offline with a deterministic extractive fallback (headings, bullets, Q/A from the source) so a missing key does not brick the tool.

**Video `beta` aliases of Mute Video** (honest refusal today): Compressor, Trimmer, Cutter, Merger, Extract Audio, GIF/MP4/WebM converts, Resize, Crop, Rotate. Implement with `HTMLVideoElement` + canvas + `MediaRecorder` where the browser can encode; otherwise replace with a tool the browser can finish (frame ZIP, contact sheet, mute-by-download of captured frames is not mute). Prefer: trim/cut via MediaRecorder, extract audio via WebAudio → WAV, contact sheet (already possible), GIF via canvas frames + gif encoder from CDN.

**Audio aliases that over-claim:** Dereverb, Voice Isolation, Sample Rate Converter, Audio Compressor. Either implement a real WebAudio graph (high-pass + gate for voice; OfflineAudioContext resample) or rename to what the gate actually does.

**Business document makers:** `docPdf` is one A4 page, stops at y<60, same layout for payslip/SOP/business card. Generate real multi-page PDFs with the fields that document needs.

**PDF conversions:** Word/Excel/PPT/EPUB → PDF are text extracts (documented). Improve to preserve headings/tables where JSZip can read them. PDF → Word/Excel/PPT are text wraps — keep honest descriptions; add simple heading detection.

**Education aliases:** PDF Study Pack Maker currently numbers lines. Make a real pack: outline + questions + printable PDF.

**Directory betas:** show published snapshots with attribution; never invent rows. Empty product list must say so and offer the CSV cleaner.

**Games:** keep; they are real. Tetris is `beta` only as a label — mark live if the game plays.

### 3.3 Already useful (do not rewrite unless broken)

Text utilities, most calculators, India tax helpers (keep “not advice”), image canvas ops, Audio Studio, Merge/Split/Rotate PDF, Image OCR, maps geocode, public inspect, city shop directory (120 OSM rows), music metadata search against the snapshot, timers, QR, hash/dev formatters.

---

## 4. Feature-by-feature target

### Desk / navigation
Home pins, folders, search, ⌘K, recents, icon/list, Android Files chrome. Deep links `/`, `/folder/:cat`, `/tools/:slug`, `/wiki`, `/self`, `/agent`, `/desk/*` must survive refresh on Vercel.

### Wiki Agent
Prompt → spec → sandboxed preview tests → local save. Hosted Run uses `/api/agent-plan`. If hosted AI is down, Local outline + Self Agent remain. Deploy only with operator token. `/agent/view?slug=` opens saved pages. Tool links must use working `/tools/:slug` URLs.

### Self Agent
BYOK OpenAI-compatible. Key never sent to MegaPLAN. Same preview/tests as Wiki Agent.

### AI Mode
Must **execute**:
1. Local `planRequest` (no hosted key required)
2. ToolBus / programmatic executors on user files
3. Honest gaps
4. Optional hosted `/api/ai` only to refine a plan, never as the only engine
5. 4-digit session private tools stored locally
6. Prompt export for Gemini 1M / NotebookLM **after** local OCR/split, not instead of work

### Audio Studio
Multi-track, waveform, trim, mix, WAV, MP3 if encoder loads, IndexedDB autosave, mic record.

### YouTube
Transcript + playlist + chapters. Keyless. If YouTube blocks Vercel, add Piped/Invidious fallbacks that already exist in code and a paste-captions path so the tool still works.

### Agentic PDF + Question Paper to Notes
pdf.js text, tesseract OCR, question/chapter detect, batch PDFs, prompts. AI split optional; heuristics must work without `/api/ai`.

### Presentation Creator
Wikipedia (+ optional Brave) → PPTX download. Production handler must load.

### Directories
Read-only published snapshots. Manual map scan stays local. No visitor auto-scrape.

### StudyBridge extension
Out of the customer desk; keep `api/split-pdf`. Do not regress.

---

## 5. Parallel workstreams

Planner/design already owns: `docs/MEGAPLAN_PLAN.md`, `docs/DESIGN.md`, shell CSS/HTML, `public/app.js` pin routing, `vercel.json` SPA rewrites (extensionless `/index` destinations), `scripts/dev-server.mjs` `/wiki`.

Each workstream owns **distinct files**. Only **WS-INT** may edit `public/js/engines.js`, `public/js/engines-rest.js`, `data/tools.json`, `public/data/tools.json`, `package.json` test list, and `api/index.js`.

Other streams export `register(handlers)` from their module. WS-INT wires them.

### WS-A — Production routing and API bundle
**Owns:** `vercel.json` (if further rewrite fixes), `api/index.js`, `tests/vercel-bundle.mjs`, `lib/api/presentation.js`, `lib/presentation-*.js`  
**Build:** After deploy, confirm SPA fallback (`/tools/word-counter` 200 HTML). Rewrite destinations must stay extensionless (`/index`) while `cleanUrls` is true; `/index.html` 404s. Fix presentation 500 by making `@vercel/nft` include `pptxgenjs` and presentation libs (literal imports, `includeFiles` if needed). Add a bundle assertion for `pptxgenjs`.  
**Accept:** Live or `vercel build` trace contains presentation deps. `GET /tools/ai-mode` returns the desk HTML, not 404. `POST /api/presentation` `{topic, notes}` returns PPTX bytes.

### WS-B — Hosted AI, Wiki Agent, Self Agent
**Owns:** `lib/nvidia.js`, `lib/api/ai.js`, `lib/api/agent-plan.js`, `lib/api/agent-health.js`, `public/agent/agent.js`, `public/agent/view.html`, `public/agent/setup.html`, `tests/agent-integration.mjs`  
**Build:** Keep identity hiding. If upstream fails, return a stable customer error and let the client offer Local outline / Self Agent. Health stays boolean-only. Agent UI follows `docs/DESIGN.md`. Local outline and preview tests must pass without a key. Do not log secrets. Document operator repair of the Vercel key (no values).  
**Accept:** Mocked plan still emits a valid spec. Probe prompts refused. With provider stub 502, UI shows unavailable + local outline. Self Agent never POSTs the key to `/api/*`. Preview calculator test still works.

### WS-C — AI Mode execution
**Owns:** `public/js/ai-mode.js`, `public/js/planner.js`, `public/js/toolbus.js`, new `public/js/ai-executors.js`, `tests/ai-mode-*.mjs` (new)  
**Build:** Wire planner + bus. Natural language + files must run real tools (merge PDFs, OCR image, word count, YouTube transcript). Studios open instead of fake auto-run. No `/api/ai` required for the happy path. Mobile layout stacks.  
**Accept:** “merge these pdfs” with two PDFs produces a PDF. “count words in this” returns a number. Catalogued/replaced downloaders never report success. Works at 390px width.

### WS-D — OCR and study engines
**Owns:** new `public/js/ocr-engine.js`, `public/js/note-tools.js`, `public/js/study-tools.js`  
**Build:** Image-capable OCR for the seven OCR titles. Receipt/invoice/table/form parsers. Extractive notes/flashcards/quiz without a key; optional assistant enhance. Citation Formatter real. Question paper helpers emit printable structure.  
**Accept:** Fixture PNG with the word `TOTAL` returns text containing `TOTAL` (tesseract may be mocked in Node with a stub recognizer plus one browser check). Citation input `10.1000/xyz` yields an APA-like line. No OCR tool is a paste-only assistant.

### WS-E — PDF studio and agentic PDF
**Owns:** `public/js/pdf-engine.js`, `public/js/pdf-ops.js`, `public/js/agentic-pdf.js`, `tests/pdf-engine-coverage.mjs`  
**Build:** Keep current studio. Heuristic split/OCR without hosted AI. Multi-page text PDF. Honest Office conversion copy. Agentic PDF usable when `/api/ai` is down.  
**Accept:** Merge two 1-page PDFs → 2 pages. Split produces a ZIP. OCR PDF on a text PDF returns page text. Agentic splitter with a text PDF listing `1.` `2.` detects questions without AI.

### WS-F — Video and caption tools
**Owns:** new `public/js/video-engine.js`, `public/js/video-tools.js`, `public/js/subtitle-tools.js`  
**Build:** Real trim/cut/extract-audio/contact-sheet/resize-or-frame-export as the browser allows. Subtitle timing shift. Replace downloaders per §3.1.  
**Accept:** 2-second fixture WebM → contact sheet or frames ZIP. SRT `00:00:01,000` shifted +1s becomes `00:00:02,000`. Downloader replacements never fetch YouTube media bytes.

### WS-G — Audio tools (not the studio)
**Owns:** new `public/js/audio-tools.js`, `public/js/audio-studio.js` only for bugfixes  
**Build:** WAV/MP3 paths that already work stay. Resample with OfflineAudioContext. Voice cleanup = high-pass + gate, labeled as such if isolation is impossible. Studio pin must open Audio Studio (shell already fixed routing).  
**Accept:** WAV fixture → MP3 or documented WAV fallback with a file download. Resample 48k→16k changes `sampleRate` in the WAV header.

### WS-H — Business documents and India helpers
**Owns:** new `public/js/business-docs.js`  
**Build:** Distinct multi-page PDFs for invoice, quotation, receipt, PO, payslip, attendance, business card, shipping label, SOP. Barcode PNG. Keep GST/HRA/etc. educational.  
**Accept:** Invoice with 30 lines paginates to page 2. Business card PDF page size is card-like, not a leftover invoice. Barcode run downloads a PNG wider than 100px.

### WS-I — YouTube APIs
**Owns:** `lib/api/youtube-transcript.js`, `lib/api/youtube-playlist.js`, `public/js/youtube-tools.js`  
**Build:** Make production transcript/playlist succeed for public captioned videos, or fail with a paste-captions / paste-URL-list path that still exports SRT/CSV. No API key. No media download.  
**Accept:** Unit test with mocked timedtext returns segments. Playlist mock returns ≥1 video. UI can export SRT from pasted captions when the network path fails.

### WS-J — Maps, directories, OSINT
**Owns:** `public/js/maps-tool.js`, `public/js/map-directory.js`, `public/js/city-directory.js`, `public/js/music-directory.js`, `public/js/product-directory.js`, `public/js/kerala-*.js`, `public/js/osint-advanced.js`, `public/js/source-status-tool.js`, `lib/api/maps.js`, `lib/api/inspect.js`, `lib/api/osint.js`, `lib/api/source-status.js`  
**Build:** Read-only snapshots, OSM attribution, empty states. Replace product/scraper/auto-scrape tools per §3.1. Inspect stays public-only.  
**Accept:** Shop directory lists ≥1 published OSM shop with attribution. Product tool does not invent prices. Inspect of `http://127.0.0.1` is rejected.

### WS-K — Registry rewrite
**Owns after other streams land titles:** `data/tools.json`, `public/data/tools.json`, `scripts/validate_registry.py`  
**Build:** Apply §3 replacements, set every remaining tool `live`, keep `data/` and `public/data/` identical, descriptions that match the real runner.  
**Accept:** `validate_registry.py` passes. Zero `beta`/`catalogued`. Every title has a runner. No FreeToolForge customer strings.

### WS-L — Design follow-through (studios only)
**Owns:** `public/js/audio-studio.js` chrome classes, `public/agent/agent.css` if WS-B did not, `public/js/ai-mode.js` layout **only if WS-C has finished** — otherwise WS-C owns AI Mode visuals using DESIGN.md.  
Prefer WS-C/B own their CSS. This stream exists only if studio UIs still use inline styles that break the new tokens.  
**Accept:** Audio Studio and Wiki Agent readable at 390px and 1280px; no model names.

### WS-INT — Integration and verification (last)
**Owns:** `public/js/engines.js`, `public/js/engines-rest.js`, `package.json`, `tests/tool-mount.mjs`, `tests/smoke.mjs`, `docs/CHANGELOG.md`, `docs/ARCHITECTURE.md`  
**Build:** Import every `register()` module. Remove dead aliases. Update tests to drive outputs, not only mounts.  
**Accept:** see §6.

Do not start WS-K or WS-INT until A–J have pushed their modules. WS-A/B/I can start immediately (disjoint files). WS-C can start immediately on AI Mode files. WS-D–H, J can start immediately on **new** files.

---

## 6. Final integration and verification

WS-INT + a human or verifier agent:

1. `npm test` and `python3 scripts/validate_registry.py`
2. Local `npm start`: home, folder, tool, wiki, self, agent, refresh on `/tools/word-counter`
3. Production after merge: same URLs on https://mega-plan.vercel.app (SPA 200)
4. Browser desktop 1280 and mobile 390:
   - Open Word Counter, type, Run, see counts
   - Open Audio Studio from the pin (must not open AI Mode)
   - Open Wiki Agent, Local outline, preview checks
   - Open AI Mode, run a text request that executes a tool
   - Open Merge PDFs UI
5. APIs: `/api/agent-health`, `/api/inspect`, `/api/maps`, `/api/ai` (success **or** honest 503/502), `/api/presentation` PPTX, transcript or honest paste path
6. No customer page contains NVIDIA, DeepSeek, FreeToolForge, Hugging Face, TrOCR
7. Record remaining operator-only gaps (Vercel key, GitHub publish tokens) without blocking local tools

Do not claim 590 Chromium E2E unless that run actually happened.

---

## 7. Operator checklist (not code)

1. Confirm `NVIDIA_API_KEY` on the Vercel project; redeploy. GitHub secret alone is not enough.
2. Optional: `AGENT_WRITE_TOKEN` + GitHub tokens for publish.
3. Optional: Brave key for broader presentation search.
4. Do not paste secrets into the repo or customer UI.

---

## 8. Out of scope

- Scraping Flipkart/Amazon/Spotify or YouTube media
- Reverse-engineered third-party chat
- Visitor-side automatic collectors
- Putting provider keys in `public/`
- Rebranding as FreeToolForge
