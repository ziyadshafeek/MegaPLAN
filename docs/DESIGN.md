# MegaPLAN design system

Customer UI is a **file desk**: desktop browser-chrome window on large screens, Android Files on phones. Do not replace this with a marketing card grid.

Implementation agents must reuse these tokens and class names. Do not add a second palette, a second button style, or inline hex colors except for folder glyphs.

## Tokens (`public/styles.css` `:root`)

| Token | Value | Use |
|---|---|---|
| `--chrome` | `#121614` | Page backdrop |
| `--chrome-2` | `#1b211e` | Window chrome |
| `--side` | `#161b18` | Unused on paper surfaces |
| `--line` | `#2a332e` | Chrome borders |
| `--paper` | `#f3efe6` | Desk canvas |
| `--paper-2` | `#fffdf8` | Panels, pins |
| `--ink` | `#1a1f1c` | Primary text |
| `--muted` | `#5f675f` | Secondary text |
| `--accent` | `#0f7a62` | Primary actions, active nav |
| `--accent-2` | `#d7a441` | Marks, highlights |
| `--good` | `#1f8a4c` | Success |
| `--danger` | `#b42318` | Errors |
| `--folder` | `#e0b14a` | Folder tab |
| `--shadow` | `0 24px 70px rgba(8,12,10,.42)` | Window |
| `--radius` | `14px` | Cards |
| `--font` | `"Segoe UI", "SF Pro Text", ui-sans-serif, system-ui, sans-serif` | UI |
| `--mono` | `ui-monospace, "SF Mono", Consolas, monospace` | Output |
| `--tap` | `40px` | Minimum touch target |

Folder glyph colors stay in `FOLDER_META` in `public/app.js`. Maps uses `#0f7a62`, AI uses `#3d4ea8`.

## Layout shell

**Desktop (≥841px)**  
`.desktop` → `.browser` grid: traffic/tabs, omnibar, `.stage` (sidebar + files), status bar. Window is `min(1320px, 100%)` by `min(880px, calc(100dvh - 32px))`.

**Phone (≤840px)**  
`.android` → status, app bar, screen, sticky bottom nav (Files / Recent / Agent / Self). Pins are a single column of 72px+ rows. Folders are 3–4 columns.

**Standalone agent**  
`/agent` uses `public/agent/agent.css`. Chat left, preview right. Same tokens. The desk `index.html` also loads `agent.css` so Wiki Agent inside the window is styled.

## Shared components

Use these; do not restyle from scratch inside a tool file.

- `.tool-pane` — tool page padding and title
- `.tool-kicker` — uppercase category label
- `.lede` — one-sentence purpose
- `.panel` — grouped controls
- `.dropzone` / `.dropzone.has` — file intake
- `.field`, `.sel`, `.num`, `.input-area` — inputs (16px on coarse pointers)
- `.btn.primary` — ink fill, paper text
- `.btn.secondary` — paper-2 fill, line border
- `.btn.ghost` — transparent, line border
- `.out` — monospace result
- `.note` — honest limitation or hint
- `.muted` — secondary copy
- `.chip-row` / `.file-chip` — selected files
- `.progress` — job progress
- `.icon` / `.icon-grid` — desk icons
- `.a-pin` / `.a-folder` / `.a-row` — phone lists
- `.toast` — short confirmation
- `.palette` — ⌘K search

Primary actions say the job (`Merge PDFs`, `Read text`), not `Submit`.

## Navigation conventions

- Pins use `data-app="<app id>"` (`wiki-agent`, `self-agent`, `ai-mode`, `audio-studio`, `my-wiki`). Never `data-app="tool"`.
- Folders use `data-folder="<category>"`.
- Tools use `data-slug="<slug>"`.
- Wiki Agent / Self Agent mounts: `data-agent="wiki-agent|self-agent"`.
- Tool mounts: `data-tool-mount="<slug>"`.

## Copy rules

- Brand: **MegaPLAN**
- Say “writing assistant”, never a model or vendor
- Honest limits in `.note`
- No Hugging Face, local-model shelf, or FreeToolForge

## Responsive rules

- Breakpoints: 840, 520, 380
- Coarse pointer: min-height 40px, input font 16px
- Tool work grids collapse to one column at ≤840px
- Agent split stacks at ≤840px
- Safe-area padding on the phone nav

## Motion

Keep motion minimal: 120–160ms hover/focus. No decorative gradients on tool panels. Backdrop may keep a quiet radial wash.

## Files designers/implementers may edit

| File | Owner |
|---|---|
| `public/styles.css` | Shell / design |
| `public/index.html` | Shell / design |
| `public/app.js` | Shell / design |
| `public/agent/agent.css` | Wiki Agent stream, using these tokens |
| Tool JS | Own stream; markup uses the classes above |
