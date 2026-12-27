> **2026-12-27 update:** After this lands on `main`, **Initial open-directory bulk harvest** runs on push and every 3 hours until `data/collection-markers/initial-bulk-harvest.done` exists (places → encyclopedia → music → products; per-step `*.ok` markers resume failures). Geofabrik downloads retry with IPv4 preference and fall back to the OpenStreetMap.fr Kerala PBF. Collectors auto-commit without `[skip ci]` so Vercel redeploys (`VERCEL_DEPLOY_HOOK_URL` optional). Music/product shards stay under `data/` (slim public index); `vercel.json` `includeFiles` uses one brace glob so those shards ship in the function. Shared concurrency `open-directory-${{ github.ref }}` with `cancel-in-progress: false` — the 4×-daily map scraper cannot cancel a pending sibling step.

# Active collection controls and provenance

## Geographic scope (places)

**Kerala, India** — 14 districts. India-wide / world phases remain deferred.

Primary pipeline:

1. Download Geofabrik `asia/india/southern-zone` PBF (cached in `.cache/osm`, never committed), with retries / IPv4 preference; fall back to OpenStreetMap.fr `asia/india/kerala-latest.osm.pbf` if Geofabrik stays unreachable.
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
