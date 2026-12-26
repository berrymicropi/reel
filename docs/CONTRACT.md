# Reel — module contract (shared by all workers)

Vanilla JS, no build step, no frameworks, no remote libraries. Plain `<script>` files loaded in this order:
`seed.js, data.js, ui-kit.js, detail.js, stats.js, app.js`. Each file wraps itself in an IIFE and exposes ONE global.
Dark UI; shared styles in styles.css (read it and reuse its classes/variables: --bg --bg2 --card --line --ink --mute --dim --accent --accent2 --star --good, .btn .btn.primary .box .chip .seg .poster .card .badge .score etc.). A worker may add its own CSS file (detail.css, stats.css) linked from index.html.
Escape every string from APIs/user before putting it in HTML (`UI.esc`). Today = local date (never toISOString for dates).

## Item (stored in localStorage `reel.items` as an object keyed by id)
```
{
 id,              // 'seed-<n>' for imported rows (stable forever, same on every device); 'movie-<tmdbId>' / 'tv-<tmdbId>' for titles added later
 tmdbId, type,    // number|null, 'movie'|'tv'
 title, year,     // year number|null
 poster, backdrop,// TMDB image paths like '/abc.jpg' or null
 genres: [],      // names
 runtime,         // movie minutes | null
 epRuntime,       // tv typical episode minutes | null
 seasons, episodes, seasonEps: [], // tv: number_of_seasons, number_of_episodes, episode_count per season (index 0 = season 1)
 overview, imdbId,
 status,          // 'watchlist'|'watching'|'watched'
 rating,          // null or 0.5..5 in 0.5 steps
 notes,           // string
 watchedOn,       // '' or 'YYYY-MM-DD' (latest watch)
 rewatches: [],   // extra earlier/later watch dates 'YYYY-MM-DD'
 startedOn,       // '' or 'YYYY-MM-DD' when marked watching
 progress,        // tv watching: {s, e} last watched episode, or null
 favorite,        // bool
 addedAt, updatedAt, // ms timestamps
 deleted,         // true = tombstone (kept for sync)
 match,           // 'ok' | 'review' (low-confidence match) | 'none' (not matched yet / not found)
 q                // seed query {title,type,year}
}
```

## window.Data (data.js)
- `Data.items()` → non-deleted items array. `Data.get(id)`. `Data.all()` includes tombstones.
- `Data.patch(id, fields)` → merges, sets updatedAt, saves, emits 'change', schedules sync. Setting status to 'watched' when watchedOn is empty fills today; to 'watching' fills startedOn if empty.
- `Data.remove(id)` (tombstone) / `Data.undelete(id)`.
- `Data.findByTmdb(type, tmdbId)` → item|undefined. `Data.add(result, status)` → item (returns existing if already in library, just patching status). result = normalized search result (below).
- `Data.rematch(id, result)` → replace TMDB metadata, keep user fields, match='ok'.
- `Data.on(evt, fn)` events: 'change' (any item change), 'import' ({done,total,running}), 'sync' (syncState).
- Settings in localStorage `reel.settings`: `Data.settings()` → {tmdbKey, omdbKey, region:'US', ghToken, gistId, ui:{...}}; `Data.setSettings(partial)`.
- `Data.hasTmdb()`.
- `Data.img(path, size='w342')` → 'https://image.tmdb.org/t/p/'+size+path or ''.
- `Data.search(query)` → Promise<[result]>; `Data.trending()` → Promise<[result]>.
  result = `{key:'movie-603', tmdbId, type, title, year, poster, backdrop, overview, popularity, voteAverage, genreIds}`
- `Data.details(type, tmdbId)` → Promise<details>, cached in memory; also refreshes metadata of the library item for that title (genres, runtime, seasons, imdbId...).
  details = `{type, tmdbId, title, year, tagline, overview, genres:[names], runtime, epRuntime, seasons, episodes, seasonEps, status (e.g. 'Returning Series'), network, director/creators:[names], certification, voteAverage, imdbId, poster, backdrop,
   cast:[{name, character, profile}], trailer:{key, name, site:'YouTube'}|null,
   providers:{link, flatrate:[{name, logo}], free:[], ads:[], rent:[], buy:[]}|null,  // region from settings
   recs:[result]}` (recommendations, falling back to similar)
- `Data.scores(imdbId)` → Promise<{imdb:'7.9', imdbVotes:'1,234', rt:'91%'|null, mc:'80'|null}|null> via OMDb (`https://www.omdbapi.com/?i=tt..&apikey=`), cached 7 days in localStorage; null without key or on failure.
- Seed import: on first load ever, creates all `window.SEED` rows as items (ids seed-<index>, match:'none', with title/type/status/rating/watchedOn/addedAt from the row). `Data.runImport()` matches unmatched items against TMDB (uses year + type; concurrency ~4) and fills metadata; emits 'import'. Auto-runs when a TMDB key is present. `Data.importState()`.
- Sync (GitHub secret gist, file `reel-library.json`): `Data.ghConnect(token)` (find existing gist by file name via GET /gists, else create), `Data.sync()`, auto-sync debounced after changes and on app focus; merge per item by updatedAt (tombstones win if newer). Also syncs tmdbKey/omdbKey/region so a second device only needs the GitHub token. `Data.syncState()` → {status:'off'|'idle'|'busy'|'error', last, error}.
- Backup: `Data.exportJSON()` → string (no GitHub token). `Data.previewBackup(text)` → {total, missing, changed, removed}. `Data.importJSON(text, mode)`: 'merge' adds what's missing and never removes, 'replace' puts every title in the file back as it was; returns how many titles really changed. `Data.libraryCopy()` before and after + `Data.putLibrary(before, after)` = Undo, leaving alone whatever changed since.

## window.UI (ui-kit.js, written by app.js owner)
- `UI.esc(s)`, `UI.toast(msg, {undo})`, `UI.stars(rating)` → '★★★½' text, `UI.posterHTML(item|result, size)` → `<div class="poster">…</div>`, `UI.cardHTML(item|result)`, `UI.fmtDate('YYYY-MM-DD')` → 'Mar 19, 2026', `UI.today()` → 'YYYY-MM-DD', `UI.openSheet(html, {className, onClose})` → panel element, `UI.closeSheet()`.

## window.Detail (detail.js)
- `Detail.open(idOrResult)` — id of a library item, or a search/recs result (not in library yet). Opens the big view in the sheet: `.panel.detail`.

## window.Stats (stats.js)
- `Stats.render(container)` — renders the Stats tab into container using `Data.items()`; re-render on Data 'change'.

## DOM/selector contract used by the end-to-end tests
tabs `[data-tab=watchlist|watching|watched|stats]`; cards `.card[data-id]` / `.row[data-id]`; TV cards have `.badge` "TV"; `[data-type=all|movie|tv]`; `select#sort` (rating, watched, added, title, year); `[data-view=grid|list]`; `input#filter`; `[data-chip=unrated]`, `[data-chip=fav]`;
detail `.panel.detail`, `[data-status=watchlist|watching|watched]`, `.stars` with 5 `.star` (left half click = x.5, right = x.0, ArrowLeft/Right ±0.5 when focused), `.rate-val`, `#watchedOn`, `#notes` (autosave ≤1s), `#favBtn`, `.scores .score`, `.providers`, `.recs .card`, `.trailer`, `.close`, Escape closes;
search `#fab`/`#openSearch`, `#searchInput`, `.res[data-key]`, `[data-quick=watchlist|watched]`; settings `#openSettings`, `#tmdbKey`, `#omdbKey`, `#saveKeys`, `#exportBtn`, `#importFile`, `#ghToken`, `#ghConnect`; `#banner` (import progress like "120 / 241"); `#toast`.

## Additions (round 2)
Seed rows now: [title, type, year, runtimeMin, status, ratingWholeStars(0=none), dateAdded, dateWatched, notes, imdbId, epRuntimeMin, needsReview].

Data (data.js):
- Matching uses imdbId first: GET /find/{imdbId}?external_source=imdb_id (movie_results / tv_results by type) → match 'ok' (or 'review' if seed needsReview). Fallback to the existing search. Seed epRuntime fills item.epRuntime until details load.
- New-season / streaming alerts: `Data.alerts()` → [{id, kind:'season'|'streaming'|'episode', text, at}] and event 'alerts'. Item gets `seenSeasons` (number_of_seasons known when it was marked watched / when imported). kind 'season': TV item watched or watching whose TMDB number_of_seasons > seenSeasons (or next_episode_to_air within 14 days → 'episode' "New episode Fri"). kind 'streaming': watchlist movie that has flatrate providers in region that it didn't have before (item.streamIds changed from empty to non-empty, or contains a myServices provider). Background refresh of TV + watchlist items at most once per 24h per item, concurrency 2. `Data.dismissAlert(id)` (stores alert-dismissed key with season count so it doesn't come back).
- My services (low-key): settings.myServices = [provider_id]. `Data.providerList()` → Promise<[{id,name,logo}]> from /watch/providers/movie+tv?watch_region=region, sorted by display priority. Items store `streamIds:[provider_id]` (flatrate+free+ads in region) refreshed with details/background refresh. 
- Cast & crew: `Data.person(id)` → Promise<{id, name, profile, bio, born, died, place, knownFor, imdbId, credits:[result & {role, job, character, date}]}> via /person/{id}?append_to_response=combined_credits,external_ids; credits deduped by key, sorted by popularity desc, crew + cast merged with role text.
- details().cast items include `id`; details() also returns `crew:[{id,name,job}]` (directors, writers, creators, top 6) and `nextEpisode`.

Person (person.js): `Person.open(personId)` renders in the sheet (UI.openSheet, className 'person'): photo, name, born/died, bio (clamped, expand), "You've seen N of their titles" with those first, then filmography grid (UI.cardHTML) with filter Acting/Directing/All and a badge on titles in your library; tapping a title → Detail.open(result). Detail's cast & crew avatars open Person.open(id). Back button returns to the previous sheet (detail and person share one history stack: Detail exposes `Detail.pushHistory/back` or a shared `UI.sheetHistory`).

## Watch history (round 3)
Changes to `status`, `progress`, `watchedOn` or `rewatches` go through `follow()` in data.js, which keeps the rest consistent. `Data.patch(id, fields, {exact: true})` and `Data.restore(id, snap)` skip it (Undo).
- `stopped`: a show set aside. Still status 'watching', hidden behind the "Stopped" chip, no alerts.
- `epLog` {'YYYY-MM' | '?': n}: episodes ticked off. `base`: episodes set in one go with the picker, counted in the year of `startedOn` (null = saved by an older version). `fin` {'YYYY-MM-DD' | '?': n}: episodes only that finish date accounts for (no entry = the whole show, -1 = size not known yet). `Data.epsByYear(it)` adds them up; Stats uses nothing else.
- `mark`: what the last "Watched" tap replaced. Picking another list the same day takes that watch back. `leftOn`: the day a title left Watched; back the same day = nothing new was seen.
- `Data.startOver(id)`: rewatch from episode 1, history stays. `Data.tv(it)` → {known, total, aired, done, left, next, upcoming, caughtUp, canFinish}.
- Rule: once a year is over, its numbers only change when a watch date is edited. `tests/history.js` checks it.

## Sync merge
Every item has a clock per group of fields (`uAt`, groups in `GROUPS`), so a rating on one device and a note on another both survive. Each watch date has its own (`rwAt`, negative = removed). TMDB data goes by `metaAt`, a changed match by `matchAt`. An unreadable remote file is never overwritten without the user choosing it.

## Releasing
Run `node tools/bump-sw.js` before committing: it stamps `sw.js` from the app files. Without it installed copies never see the change.
