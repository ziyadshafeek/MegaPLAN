# Music directory snapshot

This folder stores **recording metadata only** (names, artists, albums, identifiers). It does not store audio.

## Provenance

- Published rows come from openly licensed **Wikidata** SPARQL results and, when an operator supplies a dump URL, a filtered **MusicBrainz** JSONL dump.
- The checked-in snapshot is a compact Wikidata bulk import (Malayalam and Indian focus), optionally enrichable with a MusicBrainz JSONL dump URL.
- Coverage is a sample for the site, not a full Spotify catalogue and not Trivandrum venue listings.

## Collection

`.github/workflows/music-scraper.yml` runs `scripts/music-bulk-import.mjs`:

- `workflow_dispatch` with `mode=bulk` or `mode=refresh` (manual default: bulk)
- weekly refresh (`17 4 * * 1`)
- first run forces bulk when `cursor.json` has no `lastBulkAt`

Successful jobs commit only `data/music-directory/` and `public/data/music-directory/`.
