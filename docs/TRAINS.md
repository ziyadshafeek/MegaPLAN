# Kerala train open-data snapshot

MegaPLAN publishes a **static** Indian Railways / Kochi Metro snapshot focused on Kerala and trains that serve Kerala. The files are imported by `scripts/train-import.mjs` and committed under `data/trains/` and `public/data/trains/`.

This is **not** live running status, seat availability, or a substitute for official railway enquiry.

## What is published

| File | Contents |
|---|---|
| `meta.json` | Region, generation time, bulk/refresh mode, sources, licenses, counts |
| `stations.json` | Station code, name, lat/lon, district/division when known, sources |
| `routes.json` | Train number, name, type, origin/destination, compact stop-code list |
| `timetables.json` | Map of train number → `[station, arrive, depart, dayOffset]` rows |
| `status.json` | Last import attempt, per-source outcome, fallback flag |

`data/trains/seed/` holds a small openly attributable sample used when live fetch fails or `--offline` is set. Seed files are not mirrored into `public/data/trains/`.

Payload target: about 1–2 MB total for the public JSON. Unused GTFS fields, shapes, and fares are dropped. The full Kochi Metro GTFS zip is **not** committed.

## Sources and licenses

Only openly licensed or official open-data feeds are used.

| Source | What we take | License / attribution |
|---|---|---|
| [Wikidata SPARQL](https://query.wikidata.org/) | Kerala railway stations (`P31` railway station, `P131*` Kerala), Indian Railways station codes (`P5696`), coordinates | CC0 |
| [OpenStreetMap Overpass](https://overpass-api.de/) | `railway=station` / `halt` in a Kerala + bordering bbox | ODbL. Attribute **© OpenStreetMap contributors** |
| [Kochi Metro GTFS](https://kochimetro.org/opendata/KMRLOpenData.zip) | Metro stops, route, representative stop times | KMRL open data. Attribute **Contains data provided by Kochi Metro Rail Limited**. Terms: https://kochimetro.org/opendata/TermsOfUse.pdf |
| [DataMeet railways](https://github.com/datameet/railways) | CC0 station/train/schedule JSON, filtered to trains that stop in Kerala | CC0. Community compilation from 2016; **stale versus current IR timetables** |
| [data.gov.in](https://www.data.gov.in/catalog/indian-railways-train-time-table) | Optional historical IR timetable catalog | NDSAP. The official API requires `DATA_GOV_IN_API_KEY`. Without a key the importer skips this source |
| `data/trains/seed/` | Offline/CI fallback | Mixed open attribution listed in the seed `meta.json` |

### Live IRCTC / NTES scraping is not done

The importer **does not** scrape IRCTC, NTES, `enquiry.indianrail.gov.in`, or any other live railway enquiry site. It does not fetch private media or bypass platform controls. Published `meta.json` states that the snapshot is static and not live running status.

Live running-status APIs, if added later, belong in a separate server route. Optional operator env vars reserved for that other work (not read by this importer):

- `RAIL_LIVE_STATUS_API_URL`
- `RAIL_LIVE_STATUS_API_KEY`

## Freshness

Published `meta.json` always includes `timetableVintage` so the Kerala Train Search UI can show the **timetable source year** without visitors mistaking old stop times for live IRCTC data.

- Station geography from Wikidata/OSM/KMRL is refreshed when the workflow runs.
- Kochi Metro times come from the official GTFS zip. The importer records `feed_start_date` / `feed_end_date` / `feed_version` from `feed_info.txt` under `timetableVintage.kochiMetro`.
- Indian Railways stop lists/times from DataMeet are a **2016 CC0 snapshot**. They are useful as a compact open route index, not as today’s official timetable. The UI labels them as **year 2016**.
- data.gov.in IR timetable resources are historical catalog files (2015/2017) and are used only when an API key is configured (then the IR vintage year becomes **2017**).

### Newer community GTFS evaluated and not used

[Mobility Database mdb-2867](https://mobilitydatabase.org/feeds/gtfs/mdb-2867) / [Neo2308/indianrailways-gtfs](https://github.com/Neo2308/indianrailways-gtfs) publishes a recent unofficial IR GTFS (`feed_version` observed **2026-08-30**, service dates into 2027). MegaPLAN **does not** import that feed: the repository has **no LICENSE file**, and Mobility Database lists an **empty** `urls.license`. Without a clear open license, the snapshot stays on clearly licensed DataMeet (CC0) + KMRL open data. IRCTC/NTES are still not scraped.

Always treat times as last-imported open data. Confirm with official railway channels before travel.

## How to run locally

```bash
node scripts/train-import.mjs
node scripts/train-import.mjs --offline
node scripts/train-import.mjs --bulk
node scripts/train-import.mjs --refresh
node tests/train-import.mjs
```

- First run, or a missing/empty published `stations.json`, uses **bulk** mode.
- Later runs use **refresh**: live records merge onto the previous snapshot; if a route source fails, the previous routes are kept.
- `--offline` skips the network and writes a valid snapshot from seed (or keeps the previous snapshot on refresh).

Optional env:

- `DATA_GOV_IN_API_KEY` — enables the data.gov.in catalog fetch
- `TRAIN_IMPORT_OFFLINE=1` — same as `--offline`

## How to trigger the GitHub workflow

Workflow: `.github/workflows/train-import.yml`

1. GitHub → Actions → **Kerala train open-data import** → **Run workflow** (`workflow_dispatch`).
2. A weekly schedule also runs (`23 3 * * 1`, Monday 03:23 UTC).
3. A push that changes the workflow file or `scripts/train-import.mjs` starts a run.

The job checks out the branch, sets up Node 24, runs `node scripts/train-import.mjs`, then commits `data/trains/**` and `public/data/trains/**` when the snapshot changed. It needs `contents: write`. The step summary prints counts and source outcomes.

The workflow does **not** scrape IRCTC/NTES. Production still requires a merge to `main` and the usual Vercel deploy; a branch commit alone is not the live site.

## Schema notes

`timetables.json` uses compact arrays to stay gzip-friendly:

```json
{ "12626": [["TVC", "21:50", null, 2]] }
```

Each stop is `[stationCode, arriveHH:MM|null, departHH:MM|null, dayOffset]`. Day offset `0` is the train’s start day.

Station `kind` is omitted for ordinary rail stations and set to `metro` or `halt` when known. `bordering: true` marks nearby junctions outside Kerala that trains use to enter or leave the state.
