# MegaPLAN copy style

Short rules for customer-facing words on the desk, tool pages, wiki chrome, and share metadata. Integration agents should prefer this file and `docs/tool-copy.json` over inventing new phrasing.

## Voice

- Plain and specific. Say what the control does in one short sentence.
- Human. Write like a careful person explaining a folder of utilities, not a launch blog.
- Honest. If a job is limited, local-only, educational, or unavailable, say so in ordinary words.
- Brand: **MegaPLAN**. Never FreeToolForge, Agent Online Store, or old product names.

## Do

- Lead with the job: “Merge several PDFs into one file.”
- Name the input and output when it helps: “Paste captions, download SRT.”
- Prefer verbs visitors use: merge, split, count, crop, export, copy, open.
- Keep privacy factual: “Runs in your browser.” / “Stays on this device.” / “Uses MegaPLAN only for the network step.”
- For tax, health, and finance helpers: “Educational only — not advice.”
- For public-data tools: “Public sources only. No private accounts or bypasses.”
- Primary buttons name the job (`Merge PDFs`, `Read text`), not `Submit` or `Get started`.

## Do not

- Hype or filler: seamless, leverage, empower, cutting-edge, robust, unlock, elevate, next-gen, revolutionary, blazing-fast, all-in-one, game-changer.
- Vague AI tone: “supercharge your workflow,” “harness the power of,” “delightful experience,” “your AI-powered companion.”
- Fake social proof: testimonials, star ratings, invented user counts, “trusted by thousands.”
- Provider or model names on customer pages (NVIDIA, DeepSeek, Hugging Face, TrOCR, and similar). Say “writing assistant” when needed.
- Promise downloads that bypass YouTube, SlideShare, or other platform controls.
- Label a tool live if it only echoes input or shows a mock.

## Length

- Tool one-liner: about 80–180 characters, one or two sentences.
- Home blurb under an app icon: one line, under ~90 characters.
- Page `<meta description>`: one sentence, under ~160 characters.
- Status bar / footer: one quiet fact, not a slogan parade.

## Home desk

- The UI is a file desk, not a marketing landing page. Do not replace folders with promo cards.
- Wiki Agent and Self Agent stay pinned and named clearly.
- Discovery copy points at real tools (“Merge PDFs”, “Word Counter”), never invented metrics.
- Search placeholder: “Search tools” or “Search all tools…” — not “Ask MegaPLAN anything.”

## Examples

| Weak | Better |
|---|---|
| Seamlessly leverage our powerful PDF suite. | Merge, split, or compress PDFs in your browser. |
| AI-powered writing companion for modern teams. | Describe a page. Wiki Agent drafts it and runs preview checks. |
| Blazing-fast tools trusted by millions. | Free PDF, image, text, and calculator tools on a file desk. |
| Unlock insights from any video. | Pull captions from a public YouTube video into SRT or text. |

## Related files

- `docs/tool-copy.json` — slug → `{ title, description }` for registry rewrites (WS-K / WS-INT apply; do not edit `data/tools.json` from the marketing stream).
- `docs/DESIGN.md` — tokens, layout, component classes.
- `public/index.html` — document title, description, Open Graph, Twitter card.
