# Collection markers

Committed flags that gate one-shot GitHub Actions.

- `initial-bulk-harvest.done` — written by `.github/workflows/initial-bulk-harvest.yml` only after places, encyclopedia, music, and products all succeed. While absent, a push to `main` or the every-3-hours schedule starts (or resumes) that chain. Once present, those runs exit at the gate with no collector work.
- `initial-bulk-places.ok` / `initial-bulk-encyclopedia.ok` / `initial-bulk-music.ok` / `initial-bulk-products.ok` — per-step success markers. A retry skips steps that already have an `.ok` file and only re-runs failures.
