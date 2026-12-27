# Collection markers

Committed flags that gate one-shot GitHub Actions.

- `initial-bulk-harvest.done` — written by `.github/workflows/initial-bulk-harvest.yml` after the first post-merge bulk run on `main`. While this file is absent, a push to `main` starts places → encyclopedia → music → products sequentially. Once present, that workflow becomes a no-op.
