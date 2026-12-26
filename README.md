# Reel

A personal movie & TV tracker: watchlist, now watching, watched history with half-star ratings, notes, watch dates and rewatches, a stats tab with yearly wrap-ups, where-to-stream info, trailers, IMDb / Rotten Tomatoes scores, recommendations, cast & crew pages and new-season alerts.

Plain HTML/CSS/JS, no build step. Installable as a PWA (Safari: Share → Add to Home Screen).

- Data: [TMDB](https://www.themoviedb.org) (this product uses the TMDB API but is not endorsed or certified by TMDB), streaming availability from JustWatch via TMDB, scores via [OMDb](https://www.omdbapi.com).
- Sync: a JSON file in a private GitHub repo. The sync token is never committed; each device receives it once through a private setup link.
- Tests: `tests/run.js` (end-to-end, mocked APIs), `tests/data-unit.js` and `tests/history.js` (what was watched when; under a second).
- Before a commit: `node tools/bump-sw.js`, or installed copies won't update.
