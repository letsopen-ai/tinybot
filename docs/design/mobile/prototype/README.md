# Mobile prototype

Design prototype for the direction A v2 mobile plan (`../REPORT.md`).

- `src.html` + `app.js` + `assets/` are the sources.
- `tinybots-mobile-prototype.html` is generated (about 1.4 MB, not committed). Build it with:

  ```sh
  node build.mjs
  ```

- `capture.mjs` regenerates the screenshots in `../screens/` from the built HTML. It needs Playwright
  resolvable from this directory (for example `npm i --no-save playwright` or `NODE_PATH=...`) and,
  optionally, `PLAYWRIGHT_CHROMIUM_PATH` for a specific Chromium:

  ```sh
  node build.mjs && node capture.mjs
  ```
