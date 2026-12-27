> **2026-12-27 update:** Kerala **places** (Geofabrik) and **encyclopedia** (Wikidata/Wikipedia) collectors **auto-commit validated snapshots** (no `[skip ci]` — Vercel Git redeploy must fire; `VERCEL_DEPLOY_HOOK_URL` remains an optional extra). Full-state place coverage: one-shot bulk via **Open data bulk harvest**, or incremental via `map-scraper.yml` (a few districts per run). Music and open-product collectors keep shards under `data/` with slim `public/data/*/index.json` only; APIs search those shards from the serverless `includeFiles` bundle. Map/music/product/encyclopedia/bulk collectors share concurrency group `open-directory-${{ github.ref }}` (`cancel-in-progress: false`) so publishes on the same ref serialize instead of racing.

# Active collection controls and provenance

## Geographic scope (places)

**Kerala, India** — 14 districts. India-wide / world phases remain deferred.

Primary pipeline:

1. Download Geofabrik `asia/india/southern-zone` PBF (cached in `.cache/osm`, never committed).
2. `osmium extract` to the Kerala bbox; filter amenity/shop/tourism/leisure/office/craft/historic/emergency/healthcare/education/transport/worship.
3. Compact places into `data/map-directory/districts/{slug}/part-NNN.json` (gzip when large) + `search/{slug}.json`.
4. **Auto-publish** via `scripts/publish-collection.mjs map` (and restaurants when extracted).

Workflows:

| Workflow | Role |
| --- | --- |
| `open-data-bulk-harvest.yml` | Dispatch `mode=bulk` (or weekly refresh): all districts + encyclopedia |
| `map-scraper.yml` | Scheduled incremental Geofabrik districts + auto-publish |
| `kerala-encyclopedia.yml` | Scheduled/dispatch encyclopedia + auto-publish |

Secondary: bounded Overpass densification for Trivandrum cells allows **partial success** (failed cells retry later) via `kerala-expansion-runner.mjs`.

## Encyclopedia

`scripts/kerala-encyclopedia-runner.mjs` pulls Wikidata entities (CC0) for districts, towns, landmarks, temples, rivers, and institutions, plus optional English Wikipedia REST summaries (CC BY-SA). Shards under `data/kerala-encyclopedia/{kind}/`.

## Image links

Weekly Openverse/Wikimedia **candidate metadata** only. Human review required before public index. Candidates publish via `publish-collection.mjs images`.

## Inception

Do not run a Chromium bot against `chat.inceptionlabs.ai`. Official API only (`INCEPTION_API_KEY`).

## Operator secrets (optional but recommended)

| Name | Purpose |
| --- | --- |
| `VERCEL_DEPLOY_HOOK_URL` | Redeploy after data commits |
| `NVIDIA_API_KEY` (+ sync workflow Vercel secrets) | Hosted writing assistant, unrelated to collectors |

See [COLLECTION-ROADMAP.md](COLLECTION-ROADMAP.md) and `data/map-directory/coverage-plan.json`.
