# Music directory snapshot

This folder stores **recording metadata only** (names, artists, albums, identifiers). It does not store audio.

## Provenance

- Default source: official **MusicBrainz JSON dumps** at `https://data.metabrainz.org/pub/musicbrainz/data/json-dumps/` (CC0 core fields only: ids, titles, artist credits, languages/areas used for filtering). Tags, ratings, annotations, and genres are not stored.
- Default entities: `recording` (standalone), `work`, `artist`, `release-group`. The full `release` dump (~22GB) is skipped by default to stay within free GitHub Actions limits.
- Enrichment: **Wikidata** SPARQL for Malayalam and Indian music entities with MusicBrainz IDs.
- Coverage is a compact Malayalam/Indian sample for the site, not a full Spotify catalogue and not Trivandrum venue listings.

## Layout

- Shards and the full index live **only** under `data/music-directory/`.
- `public/data/music-directory/index.json` is a **slim** stats/sample mirror for static hosting. Browse/search uses `/api/music-directory`, which reads the data tree.

## Collection

`.github/workflows/music-scraper.yml` runs `scripts/music-bulk-import.mjs` with **no secret required**:

- `workflow_dispatch` with `mode=bulk` or `mode=refresh` (manual default: bulk)
- weekly refresh (`17 4 * * 1`)
- first run forces bulk when `cursor.json` has no `lastBulkAt`
- Cap: 50,000 records / ~15 MB shards

Successful jobs commit `data/music-directory/` and the slim `public/data/music-directory/` index.
