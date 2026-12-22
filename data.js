/* Reel — data layer (window.Data). See CONTRACT.md.
 * Storage (localStorage, all optional — falls back to memory if unavailable):
 *   reel.items     {id: item}  (lean: no cast/providers)
 *   reel.settings  {tmdbKey, omdbKey, region, ghToken, gistId, ui, keysAt}  (user overrides only; never holds config.js secrets)
 *   reel.seeded    '1'
 *   reel.import    {total, failed:{id:ts}}  (resumable import progress)
 *   reel.genres    {movie:{id:name}, tv:{id:name}, at}
 *   reel.scores    {imdbId: {t, v}}  (OMDb cache, 7 days)
 *   reel.sync      {last, error}
 *   reel.dismissed {alertId: ts}  (dismissed new-season / episode / streaming alerts; local to the device)
 *   reel.provnames {providerId: name}  (watch-provider names seen so far, for alert text)
 *   reel.provlist  {region, at, list}  (Data.providerList cache, 7 days)
 * window.REEL_CONFIG (config.js, filled at deploy time) supplies defaults: tmdbKey/omdbKey/region are used whenever the
 * user's settings leave them empty, and sync{owner,repo,token} turns on GitHub-repo sync automatically on every device.
 * A gist token the user connects manually (settings.ghToken) wins over the configured repo.
 * Items carry two clocks: updatedAt (user fields: status/rating/notes/dates…) and metaAt (TMDB metadata).
 * Sync/import merge each group independently so a background metadata refresh on one device can never
 * overwrite a rating made on another.
 */
(function () {
  'use strict';

  var TMDB = 'https://api.themoviedb.org/3';
  var IMG = 'https://image.tmdb.org/t/p/';
  var GH = 'https://api.github.com';
  var GIST_FILE = 'reel-library.json';
  var DAY = 864e5;

  var USER_FIELDS = ['status', 'rating', 'notes', 'watchedOn', 'rewatches', 'startedOn', 'progress', 'favorite', 'deleted', 'addedAt'];
  var META_FIELDS = ['tmdbId', 'type', 'title', 'year', 'poster', 'backdrop', 'genres', 'runtime', 'epRuntime', 'seasons', 'episodes',
    'seasonEps', 'overview', 'imdbId', 'match', 'q', 'detailsAt', 'seenSeasons', 'streamIds', 'streamSince', 'nextEp'];

  // ------------------------------------------------------------------ storage (never throws)
  var mem = {};
  var lsOk = (function () {
    try { var k = '__reel_t'; localStorage.setItem(k, '1'); localStorage.removeItem(k); return true; } catch (e) { return false; }
  })();
  function lsGet(k) {
    if (lsOk) { try { var v = localStorage.getItem(k); if (v !== null) return v; } catch (e) { /* fall through */ } }
    return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null;
  }
  function lsSet(k, v) {
    mem[k] = v;
    if (lsOk) { try { localStorage.setItem(k, v); } catch (e) { /* quota / private mode: memory copy kept */ } }
  }
  function lsDel(k) { delete mem[k]; if (lsOk) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } } }
  function readJSON(k, dflt) {
    var s = lsGet(k);
    if (!s) return dflt;
    try { var v = JSON.parse(s); return v == null ? dflt : v; } catch (e) { return dflt; }
  }
  function writeJSON(k, v) { try { lsSet(k, JSON.stringify(v)); } catch (e) { /* ignore */ } }

  // ------------------------------------------------------------------ helpers
  function now() { return Date.now(); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function today() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parseLocal(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(s || ''));
    if (!m) return 0;
    return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)).getTime();
  }
  function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }
  function yearOf(s) { var y = parseInt(String(s || '').slice(0, 4), 10); return y > 1800 ? y : null; }
  function isDate(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s); }
  function normRating(r) {
    if (r === null || r === undefined || r === '') return null;
    var n = Number(r);
    if (!isFinite(n) || n <= 0) return null;
    n = Math.round(n * 2) / 2;
    return Math.min(5, Math.max(0.5, n));
  }
  function stable(v) {
    if (v === undefined) return 'null';
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    return '{' + Object.keys(v).filter(function (k) { return v[k] !== undefined; }).sort()
      .map(function (k) { return JSON.stringify(k) + ':' + stable(v[k]); }).join(',') + '}';
  }
  function strHash(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function warn() { try { console.warn.apply(console, ['[Reel]'].concat([].slice.call(arguments))); } catch (e) { /* ignore */ } }

  // Concurrency limiter: run(fn) -> promise
  function limiter(n) {
    var active = 0, q = [];
    function next() {
      if (active >= n || !q.length) return;
      var job = q.shift(); active++;
      Promise.resolve().then(job.fn).then(job.res, job.rej).then(function () { active--; next(); });
    }
    return function (fn) { return new Promise(function (res, rej) { q.push({ fn: fn, res: res, rej: rej }); next(); }); };
  }

  // ------------------------------------------------------------------ events
  var listeners = {};
  function on(evt, fn) {
    (listeners[evt] = listeners[evt] || []).push(fn);
    return function off() { listeners[evt] = (listeners[evt] || []).filter(function (f) { return f !== fn; }); };
  }
  function emit(evt, data) {
    (listeners[evt] || []).slice().forEach(function (fn) { try { fn(data); } catch (e) { warn('listener error', evt, e); } });
  }
  var changeTimer = null;
  function emitChangeSoon() { // coalesced 'change' for background work (import / enrich / sync)
    if (changeTimer) return;
    changeTimer = setTimeout(function () { changeTimer = null; emit('change', { batch: true }); checkAlerts(); }, 300);
  }

  // ------------------------------------------------------------------ built-in config (config.js)
  function cfgStr(v) { return typeof v === 'string' ? v.trim() : ''; }
  var CFG = (function () {
    var c = {};
    try { c = window.REEL_CONFIG && typeof window.REEL_CONFIG === 'object' ? window.REEL_CONFIG : {}; } catch (e) { c = {}; }
    var sc = c.sync && typeof c.sync === 'object' ? c.sync : {};
    var path = cfgStr(sc.path).replace(/^\/+|\/+$/g, '') || 'reel-library.json';
    return {
      tmdbKey: cfgStr(c.tmdbKey), omdbKey: cfgStr(c.omdbKey), region: (cfgStr(c.region) || 'US').toUpperCase(),
      sync: {
        provider: cfgStr(sc.provider) || 'github-repo', owner: cfgStr(sc.owner), repo: cfgStr(sc.repo), path: path,
        branch: cfgStr(sc.branch) || 'main', token: cfgStr(sc.token),
      },
    };
  })();
  // The sync token is never shipped in the public app. Each device gets it once from a private setup link
  // (index.html#connect=<base64url token>), which is stored on the device and removed from the address bar.
  // iOS keeps Home Screen apps' storage separate from Safari and launches them at the URL saved when they
  // were added, so on iOS (outside the installed app) the link is kept in the page URL as ?connect=...
  // and the manifest is dropped, so "Add to Home Screen" saves a URL that carries the token.
  function decodeTok(v) {
    try { var t = atob(String(v).replace(/-/g, '+').replace(/_/g, '/')); return /^(github_pat_|ghp_)[A-Za-z0-9_]+$/.test(t) ? t : ''; } catch (e) { return ''; }
  }
  function isIOS() { try { return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); } catch (e) { return false; } }
  function isStandalone() { try { return !!navigator.standalone || matchMedia('(display-mode: standalone)').matches; } catch (e) { return false; } }
  function takeSetupLink() {
    try {
      var hm = /^#connect=([A-Za-z0-9_\-]+={0,2})$/.exec(location.hash || '');
      var qm = /[?&]connect=([A-Za-z0-9_\-]+={0,2})/.exec(location.search || '');
      var raw = hm ? hm[1] : qm ? qm[1] : '';
      var t = raw && decodeTok(raw);
      if (!raw) return '';
      var keep = !!t && isIOS() && !isStandalone();
      var url = location.pathname + (keep ? '?connect=' + raw : '') + (hm ? '' : location.hash);
      history.replaceState(null, '', url);
      if (keep) {
        try { var lm = document.querySelector('link[rel="manifest"]'); if (lm) lm.remove(); } catch (e) { /* ignore */ }
      }
      if (t) localStorage.setItem('reel.syncToken', t);
      return t;
    } catch (e) { return ''; }
  }
  (function () {
    takeSetupLink();
    if (!CFG.sync.token) { try { CFG.sync.token = cfgStr(localStorage.getItem('reel.syncToken')); } catch (e) { /* ignore */ } }
  })();
  // Setup link opened in a tab that already has the app loaded (only the hash changes, no reload).
  try {
    window.addEventListener('hashchange', function () {
      if (!/^#connect=/.test(location.hash || '')) return;
      var t = takeSetupLink();
      if (t) setDeviceSyncToken(t);
    });
  } catch (e) { /* non-browser */ }
  function setDeviceSyncToken(t) {
    t = cfgStr(t);
    try { if (t) localStorage.setItem('reel.syncToken', t); else localStorage.removeItem('reel.syncToken'); } catch (e) { /* ignore */ }
    CFG.sync.token = t;
    if (repoConfigured()) setTimeout(function () { sync(); }, 0);
    return repoConfigured();
  }
  function repoConfigured() { var c = CFG.sync; return c.provider === 'github-repo' && !!(c.token && c.owner && c.repo); }

  // ------------------------------------------------------------------ settings
  var DEFAULT_SETTINGS = { tmdbKey: '', omdbKey: '', region: CFG.region, ghToken: '', gistId: '', ui: {}, keysAt: 0, myServices: [] };
  var settingsObj = Object.assign({}, DEFAULT_SETTINGS, readJSON('reel.settings', {}));
  if (!settingsObj.ui || typeof settingsObj.ui !== 'object') settingsObj.ui = {};
  settingsObj.myServices = normServices(settingsObj.myServices);
  function normServices(a) {
    return Array.isArray(a) ? a.map(Number).filter(function (n, i, arr) { return n > 0 && arr.indexOf(n) === i; }) : [];
  }
  function settings() { return settingsObj; }
  function setSettings(partial) {
    partial = partial || {};
    var prev = Object.assign({}, settingsObj);
    var next = Object.assign({}, settingsObj, partial);
    if (partial.ui) next.ui = Object.assign({}, settingsObj.ui || {}, partial.ui);
    ['tmdbKey', 'omdbKey', 'ghToken', 'gistId', 'region'].forEach(function (k) { if (typeof next[k] === 'string') next[k] = next[k].trim(); });
    next.myServices = normServices(next.myServices);
    if (!next.region) next.region = CFG.region;
    next.region = next.region.toUpperCase();
    var keysChanged = prev.tmdbKey !== next.tmdbKey || prev.omdbKey !== next.omdbKey || prev.region !== next.region;
    var prevProvider = syncProvider();
    if (keysChanged && !partial.__fromSync) next.keysAt = now();
    delete next.__fromSync;
    settingsObj = next;
    writeJSON('reel.settings', settingsObj);
    if (prev.region !== next.region) { detailsCache.clear(); provListMem = null; }
    if (stable(prev.myServices) !== stable(next.myServices) || prev.region !== next.region) setTimeout(checkAlerts, 0);
    if (tmdbKeyOf(prev) !== tmdbKeyOf(next) && tmdbKeyOf(next)) {
      importFailed = {}; saveImportMeta();
      setTimeout(function () { runImport(); }, 0);
    }
    if (omdbKeyOf(prev) !== omdbKeyOf(next)) scoresMem = {};
    if (keysChanged && !partial.__fromSync) scheduleSync();
    if (prev.ghToken !== next.ghToken || prevProvider !== syncProvider()) {
      setSyncState({ status: syncProvider() ? 'idle' : 'off', error: '' });
      // dropping a manual gist token falls back to the built-in repo sync (if configured)
      if (!next.ghToken && syncProvider()) scheduleSync();
    }
    return settingsObj;
  }
  // Effective keys: the user's own setting wins, else the built-in config.js value.
  function tmdbKeyOf(s) { return cfgStr((s && s.tmdbKey) || '') || CFG.tmdbKey; }
  function omdbKeyOf(s) { return cfgStr((s && s.omdbKey) || '') || CFG.omdbKey; }
  function hasTmdb() { return !!tmdbKeyOf(settingsObj); }
  // What config.js provides, without exposing any secret (for the Settings screen).
  function configInfo() {
    return { tmdb: !!CFG.tmdbKey, omdb: !!CFG.omdbKey, region: CFG.region, sync: repoConfigured() ? 'github-repo' : null, repoReady: !!(CFG.sync.owner && CFG.sync.repo),
      repo: repoConfigured() ? CFG.sync.owner + '/' + CFG.sync.repo : '' };
  }

  // ------------------------------------------------------------------ items
  var items = readJSON('reel.items', {});
  if (!items || typeof items !== 'object' || Array.isArray(items)) items = {};
  var saveTimer = null;
  function saveNow() { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } writeJSON('reel.items', items); }
  function saveSoon() { if (!saveTimer) saveTimer = setTimeout(saveNow, 400); }

  function blankItem(id) {
    return {
      id: id, tmdbId: null, type: 'movie', title: '', year: null, poster: null, backdrop: null, genres: [],
      runtime: null, epRuntime: null, seasons: null, episodes: null, seasonEps: [], overview: '', imdbId: null,
      status: 'watchlist', rating: null, notes: '', watchedOn: '', rewatches: [], startedOn: '', progress: null, favorite: false,
      addedAt: now(), updatedAt: now(), metaAt: 0, detailsAt: 0, deleted: false, match: 'none', q: null,
      seenSeasons: null, streamIds: null, streamSince: 0, nextEp: null,
    };
  }
  // Fill missing fields / fix types on anything coming from storage, sync or a backup file.
  function sanitize(it) {
    var b = blankItem(it.id);
    var o = Object.assign(b, it);
    o.type = o.type === 'tv' ? 'tv' : 'movie';
    if (['watchlist', 'watching', 'watched'].indexOf(o.status) < 0) o.status = 'watchlist';
    o.rating = normRating(o.rating);
    o.notes = typeof o.notes === 'string' ? o.notes : (o.notes == null ? '' : String(o.notes));
    o.watchedOn = isDate(o.watchedOn) ? o.watchedOn : '';
    o.startedOn = isDate(o.startedOn) ? o.startedOn : '';
    o.rewatches = Array.isArray(o.rewatches) ? o.rewatches.filter(isDate) : [];
    o.genres = Array.isArray(o.genres) ? o.genres.filter(function (g) { return typeof g === 'string'; }) : [];
    o.seasonEps = Array.isArray(o.seasonEps) ? o.seasonEps : [];
    o.favorite = !!o.favorite; o.deleted = !!o.deleted;
    o.addedAt = Number(o.addedAt) || now(); o.updatedAt = Number(o.updatedAt) || 0; o.metaAt = Number(o.metaAt) || 0;
    if (['ok', 'review', 'none'].indexOf(o.match) < 0) o.match = o.tmdbId ? 'ok' : 'none';
    if (o.tmdbId != null) o.tmdbId = Number(o.tmdbId) || null;
    o.seenSeasons = Number(o.seenSeasons) > 0 ? Number(o.seenSeasons) : null;
    o.streamIds = Array.isArray(o.streamIds) ? o.streamIds.map(Number).filter(function (n) { return n > 0; }) : null;
    o.streamSince = Number(o.streamSince) || 0;
    if (!o.nextEp || typeof o.nextEp !== 'object' || !isDate(o.nextEp.date)) o.nextEp = null;
    if (o.imdbId && !/^tt\d+$/.test(o.imdbId)) o.imdbId = null;
    // strip heavy/transient fields that must never be stored
    delete o.cast; delete o.providers; delete o.recs; delete o.trailer;
    return o;
  }
  Object.keys(items).forEach(function (id) { if (items[id] && typeof items[id] === 'object') items[id] = sanitize(Object.assign({}, items[id], { id: id })); else delete items[id]; });

  function seedIfNeeded() {
    if (lsGet('reel.seeded')) return;
    var rows = window.SEED || [];
    rows.forEach(function (r, i) {
      var id = 'seed-' + i;
      if (items[id]) return;
      var type = r[1] === 'tv' ? 'tv' : 'movie';
      var addedAt = parseLocal(r[6]) || now();
      var imdb = /^tt\d+$/.test(String(r[9] || '')) ? String(r[9]) : null;
      var it = blankItem(id);
      Object.assign(it, {
        type: type, title: String(r[0] || ''), year: Number(r[2]) || null,
        runtime: type === 'movie' && Number(r[3]) > 0 ? Number(r[3]) : null,
        epRuntime: type === 'tv' && Number(r[10]) > 0 ? Number(r[10]) : null, imdbId: imdb,
        status: r[4] === 'watched' ? 'watched' : r[4] === 'watching' ? 'watching' : 'watchlist',
        rating: normRating(r[5]), watchedOn: isDate(r[7]) ? r[7] : '', notes: r[8] ? String(r[8]) : '',
        addedAt: addedAt, updatedAt: addedAt, metaAt: 0, match: 'none',
        q: { title: String(r[0] || ''), type: r[1] || '', year: Number(r[2]) || null, imdbId: imdb, needsReview: !!r[11] },
      });
      items[id] = it;
    });
    saveNow();
    lsSet('reel.seeded', '1');
  }
  seedIfNeeded();

  function all() { return Object.keys(items).map(function (k) { return items[k]; }); }
  function list() { return all().filter(function (i) { return !i.deleted; }); }
  function get(id) { return items[id]; }
  function findByTmdb(type, tmdbId) {
    tmdbId = Number(tmdbId);
    if (!tmdbId) return undefined;
    for (var k in items) { var i = items[k]; if (!i.deleted && i.tmdbId === tmdbId && i.type === type) return i; }
    return undefined;
  }

  function patch(id, fields) {
    var it = items[id];
    if (!it) return undefined;
    fields = Object.assign({}, fields || {});
    delete fields.id;
    if ('rating' in fields) fields.rating = normRating(fields.rating);
    if (fields.status && fields.status !== it.status) {
      var wo = 'watchedOn' in fields ? fields.watchedOn : it.watchedOn;
      if (fields.status === 'watched' && !wo) fields.watchedOn = today();
      var so = 'startedOn' in fields ? fields.startedOn : it.startedOn;
      if (fields.status === 'watching' && !so) fields.startedOn = today();
      // new-season alerts: remember how many seasons existed when the show was finished / started
      if (it.type === 'tv' && it.seasons && !('seenSeasons' in fields)) {
        if (fields.status === 'watched') fields.seenSeasons = Math.max(it.seasons, it.seenSeasons || 0);
        else if (fields.status === 'watching' && !it.seenSeasons) fields.seenSeasons = it.seasons;
      }
    }
    if (it.type === 'tv' && fields.progress && fields.progress.s > (it.seenSeasons || 0) && !('seenSeasons' in fields)) fields.seenSeasons = fields.progress.s;
    var metaTouched = META_FIELDS.some(function (f) { return f in fields; });
    Object.assign(it, fields);
    items[id] = it = sanitize(it);
    it.updatedAt = Math.max(now(), (it.updatedAt || 0) + 1);
    if (metaTouched) it.metaAt = Math.max(now(), (it.metaAt || 0) + 1);
    saveNow();
    emit('change', { id: id, item: it });
    scheduleSync();
    checkAlerts();
    return it;
  }
  function remove(id) { return patch(id, { deleted: true }); }
  function undelete(id) { return patch(id, { deleted: false }); }

  // Background metadata update: bumps metaAt only (never updatedAt), coalesced save + change event.
  function metaUpdate(id, fields) {
    var it = items[id];
    if (!it) return;
    var changed = false;
    Object.keys(fields).forEach(function (k) {
      if (stable(it[k]) !== stable(fields[k])) { it[k] = fields[k]; changed = true; }
    });
    if (!changed) return;
    it.metaAt = Math.max(now(), (it.metaAt || 0) + 1);
    saveSoon(); emitChangeSoon(); scheduleSync();
  }

  // ------------------------------------------------------------------ genres
  var STD_GENRES = {
    movie: { 28: 'Action', 12: 'Adventure', 16: 'Animation', 35: 'Comedy', 80: 'Crime', 99: 'Documentary', 18: 'Drama', 10751: 'Family',
      14: 'Fantasy', 36: 'History', 27: 'Horror', 10402: 'Music', 9648: 'Mystery', 10749: 'Romance', 878: 'Science Fiction',
      10770: 'TV Movie', 53: 'Thriller', 10752: 'War', 37: 'Western' },
    tv: { 10759: 'Action & Adventure', 16: 'Animation', 35: 'Comedy', 80: 'Crime', 99: 'Documentary', 18: 'Drama', 10751: 'Family',
      10762: 'Kids', 9648: 'Mystery', 10763: 'News', 10764: 'Reality', 10765: 'Sci-Fi & Fantasy', 10766: 'Soap', 10767: 'Talk',
      10768: 'War & Politics', 37: 'Western' },
  };
  var genreCache = readJSON('reel.genres', null);
  function genreNames(type, ids) {
    var m = (genreCache && genreCache[type]) || {}, std = STD_GENRES[type] || {}, other = STD_GENRES[type === 'tv' ? 'movie' : 'tv'];
    var out = [];
    (ids || []).forEach(function (id) { var n = m[id] || std[id] || other[id]; if (n && out.indexOf(n) < 0) out.push(n); });
    return out;
  }
  var genresPromise = null;
  function loadGenres() {
    if (genreCache && genreCache.at && now() - genreCache.at < 30 * DAY) return Promise.resolve(genreCache);
    if (genresPromise) return genresPromise;
    genresPromise = Promise.all(['movie', 'tv'].map(function (t) {
      return tmdb('/genre/' + t + '/list').then(function (j) {
        var m = {}; (j.genres || []).forEach(function (g) { m[g.id] = g.name; }); return m;
      });
    })).then(function (r) {
      genreCache = { movie: r[0], tv: r[1], at: now() };
      writeJSON('reel.genres', genreCache);
      return genreCache;
    }).catch(function (e) { genresPromise = null; warn('genres', e && e.message); return genreCache; });
    return genresPromise;
  }

  // ------------------------------------------------------------------ TMDB
  function tmdbErr(msg, status) { var e = new Error(msg); e.status = status || 0; return e; }
  function tmdb(path, params) {
    var key = tmdbKeyOf(settingsObj);
    if (!key) return Promise.reject(tmdbErr('No TMDB key', 0));
    var isJwt = /^eyJ/.test(key) && key.length > 60;
    var qs = ['language=en-US'];
    if (!isJwt) qs.push('api_key=' + encodeURIComponent(key));
    Object.keys(params || {}).forEach(function (k) {
      var v = params[k];
      if (v !== undefined && v !== null && v !== '') qs.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
    });
    var url = TMDB + path + '?' + qs.join('&');
    var opts = { headers: { Accept: 'application/json' } };
    if (isJwt) opts.headers.Authorization = 'Bearer ' + key;
    var attempt = 0;
    function go() {
      attempt++;
      return fetch(url, opts).then(function (r) {
        if (r.status === 429 && attempt < 6) {
          var ra = parseFloat(r.headers.get('Retry-After'));
          return sleep((ra > 0 ? ra * 1000 : 600 * Math.pow(2, attempt - 1)) + Math.random() * 300).then(go);
        }
        if (r.status >= 500 && attempt < 3) return sleep(500 * attempt).then(go);
        if (!r.ok) {
          return r.json().catch(function () { return {}; }).then(function (j) {
            throw tmdbErr((j && j.status_message) || ('TMDB error ' + r.status), r.status);
          });
        }
        return r.json();
      }, function (netErr) {
        if (attempt < 3) return sleep(700 * attempt).then(go);
        throw tmdbErr('Network error: ' + (netErr && netErr.message), 0);
      });
    }
    return go();
  }
  function img(path, size) {
    if (!path) return '';
    if (/^https?:/.test(path)) return path;
    return IMG + (size || 'w342') + path;
  }
  function normResult(r, typeHint) {
    var type = r.media_type || typeHint;
    if (type !== 'movie' && type !== 'tv') return null;
    return {
      key: type + '-' + r.id, tmdbId: r.id, type: type, title: r.title || r.name || r.original_title || r.original_name || '',
      year: yearOf(r.release_date || r.first_air_date), poster: r.poster_path || null, backdrop: r.backdrop_path || null,
      overview: r.overview || '', popularity: r.popularity || 0, voteAverage: r.vote_average || 0, genreIds: r.genre_ids || [],
      _orig: r.original_title || r.original_name || '',
    };
  }
  function cleanResult(x) { if (x) delete x._orig; return x; }

  function search(query) {
    query = String(query || '').trim();
    if (!query) return Promise.resolve([]);
    if (!hasTmdb()) { var e0 = []; e0.error = 'Add a TMDB key in Settings to search'; return Promise.resolve(e0); }
    return tmdb('/search/multi', { query: query, include_adult: 'false', page: 1 }).then(function (j) {
      return (j.results || []).map(function (r) { return cleanResult(normResult(r)); }).filter(Boolean);
    }).catch(function (e) { warn('search', e.message); var a = []; a.error = e.message; return a; });
  }
  var trendingCache = null;
  function trending() {
    if (trendingCache && now() - trendingCache.at < 3600e3) return Promise.resolve(trendingCache.list.slice());
    if (!hasTmdb()) return Promise.resolve([]);
    return tmdb('/trending/all/week').then(function (j) {
      var l = (j.results || []).map(function (r) { return cleanResult(normResult(r)); }).filter(Boolean);
      trendingCache = { at: now(), list: l };
      return l.slice();
    }).catch(function (e) { warn('trending', e.message); return []; });
  }

  // ------------------------------------------------------------------ matching
  function titleKey(s) {
    s = String(s || '').toLowerCase().replace(/²/g, '2').replace(/³/g, '3').replace(/&/g, ' and ');
    try { s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) { /* old engines */ }
    s = s.replace(/[^a-z0-9]+/g, ' ').trim().replace(/^the /, '');
    return s.replace(/ /g, '');
  }
  function scoreCand(c, q) {
    var qk = titleKey(q.title);
    var exact = titleKey(c.title) === qk || (c._orig && titleKey(c._orig) === qk);
    var s = exact ? 100 : (titleKey(c.title).indexOf(qk) >= 0 || qk.indexOf(titleKey(c.title)) >= 0 ? 30 : 0);
    var diff = q.year && c.year ? Math.abs(c.year - q.year) : null;
    if (diff !== null) s += diff === 0 ? 50 : diff === 1 ? 35 : diff <= 3 ? 10 : -Math.min(40, diff * 2);
    if (q.type && c.type === q.type) s += 15;
    s += Math.min(20, Math.log(1 + (c.popularity || 0)) / Math.LN10 * 7);
    return { s: s, exact: exact, diff: diff };
  }
  function searchType(type, query, year) {
    var p = { query: query, include_adult: 'false' };
    if (type === 'movie' && year) p.year = year;
    if (type === 'tv' && year) p.first_air_date_year = year;
    return tmdb('/search/' + type, p).then(function (j) {
      return (j.results || []).map(function (r) { return normResult(r, type === 'multi' ? null : type); }).filter(Boolean);
    });
  }
  function findMatch(q) {
    var type = q.type === 'tv' || q.type === 'movie' ? q.type : '';
    var cands = [], seen = {};
    function add(list) { list.forEach(function (c) { if (!seen[c.key]) { seen[c.key] = 1; cands.push(c); } }); }
    function best() {
      var b = null;
      cands.forEach(function (c) { var sc = scoreCand(c, q); if (!b || sc.s > b.sc.s) b = { c: c, sc: sc }; });
      return b;
    }
    var alt = String(q.title).replace(/²/g, ' 2').replace(/³/g, ' 3').replace(/[–—]/g, '-');
    var steps = [];
    if (type) {
      if (q.year) steps.push(function () { return searchType(type, q.title, q.year); });
      steps.push(function () { return searchType(type, q.title); });
      if (alt !== q.title) steps.push(function () { return searchType(type, alt); });
    }
    steps.push(function () { return searchType('multi', q.title); });
    var i = 0;
    function nextStep() {
      if (i >= steps.length) return Promise.resolve(best());
      return steps[i++]().then(function (l) {
        add(l);
        var b = best();
        // good enough: exact title + year within 1 (or no year hint) on the requested type
        if (b && b.sc.exact && (b.sc.diff === null || b.sc.diff <= 1) && (!type || b.c.type === type)) return b;
        // with a type, only fall back to /search/multi if the typed searches found nothing at all
        if (type && i === steps.length - 1 && cands.length) return b;
        return nextStep();
      });
    }
    return nextStep();
  }
  function metaFromResult(r) {
    return {
      tmdbId: r.tmdbId, type: r.type, title: r.title, year: r.year, poster: r.poster || null, backdrop: r.backdrop || null,
      genres: genreNames(r.type, r.genreIds), overview: r.overview || '',
    };
  }
  // IMDb id first: /find/{imdbId} -> {c, sc} in findMatch's shape, or null (then fall back to title search).
  function findByImdb(imdbId, type) {
    if (!imdbId || !/^tt\d+$/.test(imdbId)) return Promise.resolve(null);
    return tmdb('/find/' + imdbId, { external_source: 'imdb_id' }).then(function (j) {
      var mv = (j.movie_results || []).map(function (r) { return normResult(r, 'movie'); }).filter(Boolean);
      var tv = (j.tv_results || []).map(function (r) { return normResult(r, 'tv'); }).filter(Boolean);
      var l = type === 'tv' ? tv.concat(mv) : type === 'movie' ? mv.concat(tv) : mv.concat(tv);
      return l.length ? { c: l[0], sc: { exact: true, diff: null, s: 999 }, byImdb: true } : null;
    }, function (e) { if (e && e.status === 401) throw e; warn('find', imdbId, e && e.message); return null; });
  }
  function matchItem(id) {
    var it = items[id];
    if (!it) return Promise.resolve();
    var q = it.q || { title: it.title, type: it.type, year: it.year };
    var imdb = q.imdbId || it.imdbId;
    return findByImdb(imdb, q.type).then(function (hit) { return hit || findMatch(q); }).then(function (b) {
      var cur = items[id];
      if (!cur || cur.match !== 'none' || cur.tmdbId) return; // user rematched meanwhile
      if (!b) { importFailed[id] = now(); saveImportMeta(); return; }
      var m = metaFromResult(b.c);
      m.match = b.sc.exact && (b.sc.diff === null || b.sc.diff <= 1) && (!q.type || b.c.type === q.type) ? 'ok' : 'review';
      if (q.needsReview) m.match = 'review';
      if (b.byImdb) m.imdbId = imdb;
      if (m.type !== cur.type) { m.runtime = null; m.epRuntime = null; } // otherwise keep the seed row's runtime until details arrive
      metaUpdate(id, m);
    });
  }

  // ------------------------------------------------------------------ import (seed matching)
  var importMeta = readJSON('reel.import', {});
  var importFailed = importMeta.failed || {};
  var importState_ = { done: 0, total: 0, running: false, error: '' };
  var importPromise = null;
  function saveImportMeta() { writeJSON('reel.import', { total: importMeta.total || 0, failed: importFailed }); }
  function pendingMatch() {
    return all().filter(function (i) { return !i.deleted && i.match === 'none' && !i.tmdbId && !importFailed[i.id]; });
  }
  function importState() {
    var s = Object.assign({}, importState_);
    var l = list();
    s.matched = l.filter(function (i) { return i.match === 'ok'; }).length;
    s.review = l.filter(function (i) { return i.match === 'review'; }).length;
    s.unmatched = l.filter(function (i) { return i.match === 'none'; }).length;
    return s;
  }
  function runImport(opts) {
    opts = opts || {};
    if (importPromise) return importPromise;
    if (!hasTmdb()) return Promise.resolve(importState());
    if (opts.force) { importFailed = {}; saveImportMeta(); }
    var todo = pendingMatch();
    if (!todo.length) { importMeta.total = 0; saveImportMeta(); enrichAll(); return Promise.resolve(importState()); }
    // resume: keep the original total so progress reads e.g. "120 / 241" across reloads
    var total = Math.max(importMeta.total || 0, todo.length);
    importMeta.total = total; saveImportMeta();
    importState_ = { done: total - todo.length, total: total, running: true, error: '' };
    emit('import', importState());
    var queue = todo.map(function (i) { return i.id; });
    var fatal = null;
    function worker() {
      if (fatal || !queue.length) return Promise.resolve();
      var id = queue.shift();
      return matchItem(id).catch(function (e) {
        if (e && e.status === 401) fatal = e; else warn('match failed', id, e && e.message);
      }).then(function () {
        importState_.done = Math.min(total, importState_.done + 1);
        emit('import', importState());
        return worker();
      });
    }
    importPromise = loadGenres().then(function () {
      return Promise.all([worker(), worker(), worker(), worker()]);
    }).then(function () {
      saveNow();
      importState_.running = false;
      if (fatal) importState_.error = 'TMDB key rejected';
      else { importMeta.total = 0; importState_.done = importState_.total; }
      saveImportMeta();
      importPromise = null;
      emit('import', importState());
      emit('change', { batch: true, import: true });
      if (!fatal) enrichAll();
      return importState();
    }, function (e) {
      importPromise = null; importState_.running = false; importState_.error = e && e.message;
      emit('import', importState()); return importState();
    });
    return importPromise;
  }

  // ------------------------------------------------------------------ details enrichment (runtime/seasons/imdb)
  function seasonData(j) {
    var s = (j.seasons || []).filter(function (x) { return x.season_number > 0; })
      .sort(function (a, b) { return a.season_number - b.season_number; });
    return s.map(function (x) { return x.episode_count || 0; });
  }
  function epRuntimeOf(j) {
    var e = (j.episode_run_time || []).filter(function (n) { return n > 0; });
    if (e.length) return e[0];
    var le = j.last_episode_to_air && j.last_episode_to_air.runtime;
    var ne = j.next_episode_to_air && j.next_episode_to_air.runtime;
    return le || ne || null;
  }
  function nextEpOf(j) {
    var n = j.next_episode_to_air;
    return n && isDate(n.air_date) ? { date: n.air_date, s: n.season_number || 0, e: n.episode_number || 0, name: n.name || '' } : null;
  }
  // provider ids you can watch without paying per title (subscription, free, with ads) in the region
  function streamIdsOf(wp, region) {
    var r = wp && wp.results && wp.results[region];
    var ids = [];
    if (r) ['flatrate', 'free', 'ads'].forEach(function (k) {
      (r[k] || []).forEach(function (p) {
        if (p.provider_id && ids.indexOf(p.provider_id) < 0) ids.push(p.provider_id);
        rememberProvider(p);
      });
    });
    return ids.sort(function (a, b) { return a - b; });
  }
  function metaFromDetails(type, j) {
    var m = {
      title: j.title || j.name || undefined, year: yearOf(j.release_date || j.first_air_date) || undefined,
      poster: j.poster_path || undefined, backdrop: j.backdrop_path || undefined,
      genres: (j.genres || []).map(function (g) { return g.name; }), overview: j.overview || undefined,
      imdbId: j.imdb_id || (j.external_ids && j.external_ids.imdb_id) || null, detailsAt: now(),
    };
    if (type === 'movie') m.runtime = j.runtime || null;
    else {
      m.epRuntime = epRuntimeOf(j); m.seasons = j.number_of_seasons || null; m.episodes = j.number_of_episodes || null;
      m.seasonEps = seasonData(j);
      m.nextEp = nextEpOf(j);
    }
    if (j['watch/providers']) m.streamIds = streamIdsOf(j['watch/providers'], settingsObj.region || 'US');
    Object.keys(m).forEach(function (k) { if (m[k] === undefined) delete m[k]; });
    if (!m.genres.length) delete m.genres;
    return m;
  }
  // Apply freshly fetched TMDB details to a library item, with the alert bookkeeping.
  function applyMeta(id, m) {
    var cur = items[id];
    if (!cur) return;
    if (cur.type === 'movie' && !m.runtime && cur.runtime) delete m.runtime;
    if (cur.type === 'tv' && !m.epRuntime && cur.epRuntime) delete m.epRuntime;
    // seenSeasons: the season count known when the show was imported / marked watched or watching
    if (cur.type === 'tv' && m.seasons && cur.seenSeasons == null && cur.status !== 'watchlist') m.seenSeasons = m.seasons;
    if (m.streamIds) {
      var was = cur.streamIds;
      if (m.streamIds.length && was && !was.length) m.streamSince = now();   // became streamable since we last looked
      else if (!m.streamIds.length) m.streamSince = 0;
    }
    metaUpdate(id, m);
  }
  function applyDetailsToItem(type, tmdbId, j) {
    var it = findByTmdb(type, tmdbId);
    if (!it) return;
    applyMeta(it.id, metaFromDetails(type, j));
  }
  var enrichRun = limiter(2), enrichQueued = {};
  function needsEnrich(i) { return !i.deleted && i.tmdbId && !i.detailsAt; }
  // Items whose TMDB data can produce alerts: shows you watch(ed) and anything on the watchlist.
  function alertWatched(i) { return !i.deleted && i.tmdbId && (i.status === 'watchlist' || (i.type === 'tv' && i.status !== 'watchlist')); }
  function needsRefresh(i) { return alertWatched(i) && i.detailsAt && now() - i.detailsAt > DAY; }
  // force: refresh even when details were already loaded (background alert refresh). Resolves when done.
  function enrichOne(id, force) {
    var q = enrichQueued[id];
    if (q && (q.force || !force)) return q.p;
    if (q) return q.p.then(function () { return enrichOne(id, true); }); // a plain enrich is queued; refresh after it
    var entry = enrichQueued[id] = { force: !!force, p: null };
    entry.p = enrichRun(function () {
      var it = items[id];
      if (!it || !hasTmdb() || !(force ? (!it.deleted && it.tmdbId) : needsEnrich(it))) return;
      var type = it.type, tid = it.tmdbId;
      return tmdb('/' + type + '/' + tid, { append_to_response: 'external_ids,watch/providers' }).then(function (j) {
        var cur = items[id];
        if (cur && cur.tmdbId === tid && cur.type === type) {
          var m = metaFromDetails(type, j);
          delete m.title; delete m.overview;
          applyMeta(id, m);
        }
      }).catch(function (e) {
        warn('details', id, e && e.message);
        if (e && e.status === 404) metaUpdate(id, { detailsAt: now() });
      });
    }).then(function () { if (enrichQueued[id] === entry) delete enrichQueued[id]; });
    return entry.p;
  }
  function enrichAll() {
    if (!hasTmdb() || importPromise) return;
    all().filter(needsEnrich).forEach(function (i) { enrichOne(i.id); });
    refreshAlerts();
  }
  // Background refresh for alerts: TV you watch(ed) + watchlist, at most once per 24h per item (concurrency 2).
  function refreshAlerts(opts) {
    opts = opts || {};
    if (!hasTmdb() || importPromise) return Promise.resolve(alerts());
    var due = all().filter(opts.force ? function (i) { return alertWatched(i) && i.detailsAt; } : needsRefresh);
    return Promise.all(due.map(function (i) { return enrichOne(i.id, true); })).then(function () {
      saveNow(); checkAlerts(); return alerts();
    });
  }

  // ------------------------------------------------------------------ add / rematch
  function add(result, status) {
    if (!result || !result.tmdbId) return undefined;
    var type = result.type === 'tv' ? 'tv' : 'movie';
    status = status || 'watchlist';
    var ex = findByTmdb(type, result.tmdbId);
    if (ex) { if (status && ex.status !== status) patch(ex.id, { status: status }); return items[ex.id]; }
    var id = type + '-' + result.tmdbId;
    var tomb = items[id];
    var it = blankItem(id);
    Object.assign(it, metaFromResult(Object.assign({}, result, { type: type })), { match: 'ok', status: status });
    if (status === 'watched') it.watchedOn = today();
    if (status === 'watching') it.startedOn = today();
    var t = now();
    it.addedAt = t;
    it.updatedAt = Math.max(t, tomb ? (tomb.updatedAt || 0) + 1 : 0);
    it.metaAt = Math.max(t, tomb ? (tomb.metaAt || 0) + 1 : 0);
    items[id] = sanitize(it);
    saveNow();
    emit('change', { id: id, item: items[id] });
    scheduleSync();
    enrichOne(id);
    return items[id];
  }
  function rematch(id, result) {
    var it = items[id];
    if (!it || !result || !result.tmdbId) return undefined;
    var m = metaFromResult(result);
    Object.assign(m, { match: 'ok', runtime: null, epRuntime: null, seasons: null, episodes: null, seasonEps: [], imdbId: null, detailsAt: 0,
      seenSeasons: null, streamIds: null, streamSince: 0, nextEp: null });
    delete importFailed[id]; saveImportMeta();
    var r = patch(id, m);
    enrichOne(id);
    return r;
  }

  // ------------------------------------------------------------------ details
  var detailsCache = new Map();
  function pickTrailer(videos) {
    var v = ((videos && videos.results) || []).filter(function (x) { return x.site === 'YouTube' && x.key; });
    function rank(x) {
      var r = x.type === 'Trailer' ? 0 : x.type === 'Teaser' ? 2 : 9;
      if (!x.official) r += 1;
      if (x.iso_639_1 && x.iso_639_1 !== 'en') r += 0.5;
      return r;
    }
    v = v.filter(function (x) { return x.type === 'Trailer' || x.type === 'Teaser'; })
      .sort(function (a, b) { return rank(a) - rank(b) || (b.size || 0) - (a.size || 0); });
    return v.length ? { key: v[0].key, name: v[0].name || 'Trailer', site: 'YouTube' } : null;
  }
  function providersOf(wp, region) {
    var r = wp && wp.results && (wp.results[region] || null);
    if (!r) return null;
    function mapL(l) {
      return (l || []).slice().sort(function (a, b) { return (a.display_priority || 0) - (b.display_priority || 0); })
        .map(function (p) { rememberProvider(p); return { id: p.provider_id || null, name: p.provider_name, logo: p.logo_path || null }; });
    }
    var out = { link: r.link || '', flatrate: mapL(r.flatrate), free: mapL(r.free), ads: mapL(r.ads), rent: mapL(r.rent), buy: mapL(r.buy) };
    return out;
  }
  function certOf(type, j, region) {
    var regs = [region, 'US'];
    if (type === 'movie') {
      var res = (j.release_dates && j.release_dates.results) || [];
      for (var i = 0; i < regs.length; i++) {
        var r = res.filter(function (x) { return x.iso_3166_1 === regs[i]; })[0];
        if (!r) continue;
        var ds = (r.release_dates || []).filter(function (d) { return d.certification; })
          .sort(function (a, b) { return (a.type === 3 ? 0 : a.type) - (b.type === 3 ? 0 : b.type); });
        if (ds.length) return ds[0].certification;
      }
    } else {
      var cr = (j.content_ratings && j.content_ratings.results) || [];
      for (var k = 0; k < regs.length; k++) {
        var c = cr.filter(function (x) { return x.iso_3166_1 === regs[k] && x.rating; })[0];
        if (c) return c.rating;
      }
    }
    return null;
  }
  // Key crew for the detail page: creators, directors, writers (merged per person), top 6.
  var WRITER_JOBS = ['Screenplay', 'Writer', 'Story', 'Teleplay', 'Novel', 'Author', 'Original Story', 'Characters'];
  function crewOf(j) {
    var out = [], byId = {};
    function addP(c, job) {
      if (!c || !c.name) return;
      var k = c.id || c.name, ex = byId[k];
      if (ex) { if (ex.jobs.indexOf(job) < 0) ex.jobs.push(job); return; }
      ex = byId[k] = { id: c.id || null, name: c.name, profile: c.profile_path || null, jobs: [job] };
      out.push(ex);
    }
    (j.created_by || []).forEach(function (c) { addP(c, 'Creator'); });
    var crew = (j.credits && j.credits.crew) || [];
    crew.filter(function (c) { return c.job === 'Director'; }).forEach(function (c) { addP(c, 'Director'); });
    crew.filter(function (c) { return WRITER_JOBS.indexOf(c.job) >= 0; }).forEach(function (c) { addP(c, c.job === 'Screenplay' || c.job === 'Teleplay' ? 'Writer' : c.job); });
    return out.slice(0, 6).map(function (p) { return { id: p.id, name: p.name, job: p.jobs.join(', '), profile: p.profile }; });
  }
  function details(type, tmdbId) {
    type = type === 'tv' ? 'tv' : 'movie';
    tmdbId = Number(tmdbId);
    var region = settingsObj.region || 'US';
    var ck = type + '-' + tmdbId + '-' + region;
    if (detailsCache.has(ck)) return detailsCache.get(ck);
    var append = 'credits,recommendations,similar,videos,external_ids,watch/providers,' + (type === 'movie' ? 'release_dates' : 'content_ratings');
    var p = tmdb('/' + type + '/' + tmdbId, { append_to_response: append }).then(function (j) {
      var meta = metaFromDetails(type, j);
      var crew = (j.credits && j.credits.crew) || [];
      var recs = ((j.recommendations && j.recommendations.results) || []).map(function (r) { return cleanResult(normResult(r, type)); }).filter(Boolean);
      if (!recs.length) recs = ((j.similar && j.similar.results) || []).map(function (r) { return cleanResult(normResult(r, type)); }).filter(Boolean);
      var d = {
        type: type, tmdbId: tmdbId, title: j.title || j.name || '', year: yearOf(j.release_date || j.first_air_date),
        tagline: j.tagline || '', overview: j.overview || '', genres: (j.genres || []).map(function (g) { return g.name; }),
        runtime: type === 'movie' ? (j.runtime || null) : null,
        epRuntime: type === 'tv' ? meta.epRuntime : null,
        seasons: type === 'tv' ? (j.number_of_seasons || null) : null,
        episodes: type === 'tv' ? (j.number_of_episodes || null) : null,
        seasonEps: type === 'tv' ? meta.seasonEps : [],
        status: j.status || '',
        network: type === 'tv' ? ((j.networks && j.networks[0] && j.networks[0].name) || '') : '',
        director: crew.filter(function (c) { return c.job === 'Director'; }).map(function (c) { return c.name; }),
        creators: (j.created_by || []).map(function (c) { return c.name; }),
        certification: certOf(type, j, region),
        voteAverage: j.vote_average || 0, voteCount: j.vote_count || 0,
        imdbId: meta.imdbId || null, poster: j.poster_path || null, backdrop: j.backdrop_path || null,
        releaseDate: j.release_date || j.first_air_date || '', lastAirDate: j.last_air_date || '',
        nextEpisode: j.next_episode_to_air ? { date: j.next_episode_to_air.air_date || '', s: j.next_episode_to_air.season_number, e: j.next_episode_to_air.episode_number, name: j.next_episode_to_air.name || '' } : null,
        cast: ((j.credits && j.credits.cast) || []).slice(0, 12).map(function (c) { return { id: c.id || null, name: c.name, character: c.character || '', profile: c.profile_path || null }; }),
        crew: crewOf(j),
        trailer: pickTrailer(j.videos),
        providers: providersOf(j['watch/providers'], region),
        recs: recs.slice(0, 20),
      };
      try { applyDetailsToItem(type, tmdbId, j); } catch (e) { warn('apply details', e); }
      return d;
    });
    p.catch(function () { detailsCache.delete(ck); });
    detailsCache.set(ck, p);
    return p;
  }

  // ------------------------------------------------------------------ OMDb scores
  var scoresMem = {};
  function scores(imdbId) {
    var key = omdbKeyOf(settingsObj);
    if (!imdbId || !key || !/^tt\d+$/.test(imdbId)) return Promise.resolve(null);
    var cache = readJSON('reel.scores', {});
    var c = cache[imdbId];
    if (c && now() - c.t < (c.v ? 7 * DAY : DAY)) return Promise.resolve(c.v ? Object.assign({}, c.v) : null);
    if (scoresMem[imdbId]) return scoresMem[imdbId];
    var url = 'https://www.omdbapi.com/?i=' + encodeURIComponent(imdbId) + '&apikey=' + encodeURIComponent(key);
    var na = function (v) { return v && v !== 'N/A' ? String(v) : null; };
    var p = fetch(url).then(function (r) { if (!r.ok) throw new Error('OMDb ' + r.status); return r.json(); }).then(function (j) {
      var v = null;
      if (j && j.Response !== 'False') {
        var R = {};
        (j.Ratings || []).forEach(function (x) { R[x.Source] = na(x.Value); });
        var imdb = na(j.imdbRating) || (R['Internet Movie Database'] ? R['Internet Movie Database'].split('/')[0] : null);
        var mc = R.Metacritic ? R.Metacritic.split('/')[0] : na(j.Metascore);
        v = { imdb: imdb, imdbVotes: na(j.imdbVotes), rt: R['Rotten Tomatoes'] || null, mc: mc || null };
        if (!v.imdb && !v.rt && !v.mc) v = null;
      }
      var cc = readJSON('reel.scores', {});
      // prune old entries to keep the cache small
      Object.keys(cc).forEach(function (k) { if (now() - cc[k].t > 7 * DAY) delete cc[k]; });
      cc[imdbId] = { t: now(), v: v };
      writeJSON('reel.scores', cc);
      delete scoresMem[imdbId];
      return v ? Object.assign({}, v) : null;
    }).catch(function (e) { delete scoresMem[imdbId]; warn('scores', e && e.message); return null; });
    scoresMem[imdbId] = p;
    return p;
  }

  // ------------------------------------------------------------------ watch providers (my services)
  var provNames = null;
  function rememberProvider(p) {
    if (!p || !p.provider_id || !p.provider_name) return;
    if (!provNames) provNames = readJSON('reel.provnames', {});
    if (provNames[p.provider_id] === p.provider_name) return;
    provNames[p.provider_id] = p.provider_name;
    writeJSON('reel.provnames', provNames);
  }
  function providerName(id) { if (!provNames) provNames = readJSON('reel.provnames', {}); return provNames[id] || ''; }
  var provListMem = null;
  function providerList() {
    var region = settingsObj.region || 'US';
    if (provListMem && provListMem.region === region) return provListMem.p;
    var c = readJSON('reel.provlist', null);
    if (c && c.region === region && now() - c.at < 7 * DAY && Array.isArray(c.list) && c.list.length) {
      provListMem = { region: region, p: Promise.resolve(c.list) };
      return provListMem.p.then(function (l) { return l.slice(); });
    }
    if (!hasTmdb()) return Promise.resolve([]);
    var p = Promise.all(['movie', 'tv'].map(function (t) {
      return tmdb('/watch/providers/' + t, { watch_region: region }).then(function (j) { return j.results || []; }, function (e) { warn('providers', t, e && e.message); return []; });
    })).then(function (r) {
      var best = {};
      r[0].concat(r[1]).forEach(function (x) {
        if (!x.provider_id) return;
        var dp = x.display_priorities && x.display_priorities[region] != null ? x.display_priorities[region] : (x.display_priority != null ? x.display_priority : 999);
        rememberProvider(x);
        var b = best[x.provider_id];
        if (!b || dp < b.dp) best[x.provider_id] = { id: x.provider_id, name: x.provider_name || '', logo: x.logo_path || null, dp: dp };
      });
      var list = Object.keys(best).map(function (k) { return best[k]; })
        .sort(function (a, b) { return a.dp - b.dp || a.name.localeCompare(b.name); })
        .map(function (x) { return { id: x.id, name: x.name, logo: x.logo }; });
      if (list.length) writeJSON('reel.provlist', { region: region, at: now(), list: list });
      else provListMem = null; // don't cache a failure
      return list;
    });
    provListMem = { region: region, p: p };
    return p.then(function (l) { return l.slice(); });
  }

  // ------------------------------------------------------------------ alerts (new season / episode / now streaming)
  var dismissed = null, lastAlertSig = null;
  function dismissedMap() { if (!dismissed) dismissed = readJSON('reel.dismissed', {}); return dismissed; }
  var WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function dayLabel(date) {
    var d = Math.round((parseLocal(date) - parseLocal(today())) / DAY);
    return d <= 0 ? 'today' : d === 1 ? 'tomorrow' : WD[new Date(parseLocal(date)).getDay()];
  }
  function computeAlerts() {
    var out = [], dm = dismissedMap(), mine = settingsObj.myServices || [];
    var t0 = parseLocal(today());
    list().forEach(function (i) {
      if (!i.tmdbId) return;
      if (i.type === 'tv' && (i.status === 'watched' || i.status === 'watching')) {
        var ne = i.nextEp, neT = ne ? parseLocal(ne.date) : 0;
        var premierePending = ne && ne.e === 1 && ne.s > (i.seenSeasons || 0) && neT >= t0;
        if (i.seenSeasons && i.seasons > i.seenSeasons && !premierePending) {
          var n = i.seasons - i.seenSeasons;
          out.push({ id: 'season:' + i.id + ':' + i.seasons, kind: 'season', itemId: i.id, season: i.seasons,
            text: n > 1 ? i.title + ': ' + n + ' new seasons' : i.title + ': Season ' + i.seasons + ' is out', at: i.metaAt || i.detailsAt || 0 });
        }
        if (ne && neT >= t0 && neT - t0 <= 14 * DAY) {
          var when = dayLabel(ne.date), cap = when.charAt(0).toUpperCase() + when.slice(1);
          out.push({ id: 'episode:' + i.id + ':' + ne.s + 'x' + ne.e, kind: 'episode', itemId: i.id, date: ne.date, s: ne.s, e: ne.e,
            text: ne.e === 1 ? i.title + ': Season ' + ne.s + ' premieres ' + when : i.title + ': New episode ' + cap, at: neT });
        }
      } else if (i.type === 'movie' && i.status === 'watchlist' && i.streamIds && i.streamIds.length) {
        var onMine = i.streamIds.filter(function (p) { return mine.indexOf(p) >= 0; });
        if (!onMine.length && !i.streamSince) return;
        var ids = onMine.length ? onMine : i.streamIds;
        var names = ids.map(providerName).filter(Boolean);
        out.push({ id: 'streaming:' + i.id + ':' + ids.join('.'), kind: 'streaming', itemId: i.id, providers: ids,
          text: names.length ? i.title + ' is streaming on ' + names.slice(0, 2).join(' & ') : i.title + ' is now streaming', at: i.streamSince || i.detailsAt || 0 });
      }
    });
    return out.filter(function (a) { return !dm[a.id]; }).sort(function (a, b) { return b.at - a.at; });
  }
  function alerts() { return computeAlerts(); }
  function checkAlerts() {
    var l = computeAlerts(), sig = l.map(function (a) { return a.id + '|' + a.text; }).join('\n');
    if (lastAlertSig === null) { lastAlertSig = sig; if (!l.length) return; }
    else if (sig === lastAlertSig) return;
    lastAlertSig = sig;
    emit('alerts', l);
  }
  function dismissAlert(id) {
    var dm = dismissedMap();
    dm[id] = now();
    // forget dismissals older than a year so the map stays small
    Object.keys(dm).forEach(function (k) { if (now() - dm[k] > 365 * DAY) delete dm[k]; });
    writeJSON('reel.dismissed', dm);
    checkAlerts();
  }

  // ------------------------------------------------------------------ people
  var personCache = new Map();
  function person(id) {
    id = Number(id);
    if (!id) return Promise.reject(new Error('No person id'));
    if (personCache.has(id)) return personCache.get(id);
    var p = tmdb('/person/' + id, { append_to_response: 'combined_credits,external_ids' }).then(function (j) {
      var byKey = {}, out = [];
      function addC(r, isCast) {
        var n = normResult(r);
        if (!n) return;
        cleanResult(n);
        // talk / news shows (appearances as "Self") are noise in a filmography
        if (isCast && n.type === 'tv' && (n.genreIds.indexOf(10767) >= 0 || n.genreIds.indexOf(10763) >= 0)) return;
        var c = byKey[n.key];
        if (!c) {
          c = byKey[n.key] = Object.assign(n, { character: '', job: '', role: '', date: r.release_date || r.first_air_date || '', departments: [], episodes: 0 });
          out.push(c);
        }
        if (isCast) {
          if (r.character && c.character.split(' / ').indexOf(r.character) < 0) c.character = c.character ? c.character + ' / ' + r.character : r.character;
          if (c.departments.indexOf('Acting') < 0) c.departments.push('Acting');
        } else {
          if (r.job && c.job.split(', ').indexOf(r.job) < 0) c.job = c.job ? c.job + ', ' + r.job : r.job;
          var dpt = r.department || 'Crew';
          if (c.departments.indexOf(dpt) < 0) c.departments.push(dpt);
        }
        c.episodes = Math.max(c.episodes, r.episode_count || 0);
      }
      var cc = j.combined_credits || {};
      (cc.cast || []).forEach(function (r) { addC(r, true); });
      (cc.crew || []).forEach(function (r) { addC(r, false); });
      out.forEach(function (c) { c.role = [c.character ? 'as ' + c.character : '', c.job].filter(Boolean).join(' · '); });
      out.sort(function (a, b) { return (b.popularity || 0) - (a.popularity || 0); });
      return {
        id: j.id || id, name: j.name || '', profile: j.profile_path || null, bio: j.biography || '',
        born: j.birthday || '', died: j.deathday || '', place: j.place_of_birth || '', knownFor: j.known_for_department || '',
        imdbId: j.imdb_id || (j.external_ids && j.external_ids.imdb_id) || null, credits: out,
      };
    });
    p.catch(function () { personCache.delete(id); });
    personCache.set(id, p);
    return p;
  }

  // ------------------------------------------------------------------ merge (sync + backup import)
  function mergeItem(L, R, preferRemoteOnTie) {
    var rU = Number(R.updatedAt) || 0, lU = Number(L.updatedAt) || 0;
    var rM = Number(R.metaAt) || 0, lM = Number(L.metaAt) || 0;
    var userW = (rU > lU || (preferRemoteOnTie && rU === lU)) ? R : L;
    var metaW = (rM > lM || (preferRemoteOnTie && rM === lM) || (!L.tmdbId && R.tmdbId && rM >= lM)) ? R : L;
    var out = Object.assign({}, L, userW);
    META_FIELDS.forEach(function (f) { if (f in metaW) out[f] = clone(metaW[f]); });
    USER_FIELDS.forEach(function (f) { if (f in userW) out[f] = clone(userW[f]); });
    out.id = L.id;
    out.updatedAt = Math.max(lU, rU);
    out.metaAt = Math.max(lM, rM);
    return sanitize(out);
  }
  // Merge a remote map into local items. Returns number of local items changed.
  function mergeMap(remote, preferRemoteOnTie) {
    var changed = 0;
    Object.keys(remote || {}).forEach(function (id) {
      var R = remote[id];
      if (!R || typeof R !== 'object') return;
      R = Object.assign({}, R, { id: id });
      var L = items[id];
      var next = L ? mergeItem(L, R, preferRemoteOnTie) : sanitize(R);
      if (!L || stable(L) !== stable(next)) { items[id] = next; changed++; }
    });
    return changed;
  }

  // ------------------------------------------------------------------ sync (GitHub: secret gist or private repo)
  // Provider: a gist token the user connected manually wins; else the private repo from config.js; else off.
  function syncProvider() {
    if (settingsObj.ghToken) return 'gist';
    if (repoConfigured()) return 'github-repo';
    return null;
  }
  var syncInfo = readJSON('reel.sync', {});
  var syncState_ = { status: syncProvider() ? 'idle' : 'off', last: syncInfo.last || 0, error: '' };
  function syncState() {
    var p = syncProvider();
    return Object.assign({}, syncState_, { status: p ? syncState_.status : 'off', provider: p, auto: p === 'github-repo' });
  }
  function setSyncState(p) {
    Object.assign(syncState_, p);
    if (!syncProvider()) syncState_.status = 'off';
    writeJSON('reel.sync', { last: syncState_.last });
    emit('sync', syncState());
  }
  function ghErr(msg, status) { var e = new Error(msg); e.status = status || 0; return e; }
  // opts: {token, accept, raw (resolve with text)}
  function gh(method, path, body, token, opts) {
    opts = opts || {};
    token = token || settingsObj.ghToken;
    var req = { method: method, headers: { Authorization: 'Bearer ' + token, Accept: opts.accept || 'application/vnd.github+json' }, cache: 'no-store' };
    if (body !== undefined) { req.headers['Content-Type'] = 'application/json'; req.body = JSON.stringify(body); }
    return fetch(GH + path, req).then(function (r) {
      if (r.status === 401) throw ghErr('Token rejected', 401);
      if (!r.ok) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          throw ghErr((j && j.message) || ('GitHub error ' + r.status), r.status);
        });
      }
      if (r.status === 204) return null;
      return opts.raw ? r.text() : r.json();
    }, function (e) { throw ghErr('Offline — will retry', 0); });
  }
  function payload() {
    // settings carry only the user's own overrides (never config.js values)
    return {
      version: 1, app: 'reel', updatedAt: now(),
      settings: { tmdbKey: settingsObj.tmdbKey || '', omdbKey: settingsObj.omdbKey || '', region: settingsObj.region || 'US', at: settingsObj.keysAt || 0 },
      items: items,
    };
  }
  // Merge a remote library document into local state (items by per-item clocks + tombstones, synced keys).
  // Returns {changed, differs (local now has something remote lacks), after (post-write hook)}.
  function applyRemote(remote) {
    remote = remote && typeof remote === 'object' ? remote : {};
    var rItems = remote.items && typeof remote.items === 'object' ? remote.items : {};
    var changed = mergeMap(rItems, false);
    // settings: adopt remote keys when local is empty, or when remote changed them more recently
    var rs = remote.settings || {}, sp = { __fromSync: true }, adopt = (Number(rs.at) || 0) > (settingsObj.keysAt || 0);
    ['tmdbKey', 'omdbKey'].forEach(function (k) {
      if (rs[k] && (!settingsObj[k] || (adopt && rs[k] !== settingsObj[k]))) sp[k] = rs[k];
    });
    if (rs.region && adopt && rs.region !== settingsObj.region) sp.region = rs.region;
    if (Object.keys(sp).length > 1) { if (adopt) sp.keysAt = Number(rs.at) || 0; setSettings(sp); }
    if (changed) { saveNow(); emit('change', { batch: true, sync: true }); }
    var mine = payload();
    var rsCmp = { tmdbKey: rs.tmdbKey || '', omdbKey: rs.omdbKey || '', region: rs.region || 'US', at: Number(rs.at) || 0 };
    var differs = stable(mine.items) !== stable(rItems) || stable(mine.settings) !== stable(rsCmp);
    return { changed: changed, differs: differs, after: function () { if (changed && hasTmdb()) { runImport(); enrichAll(); } } };
  }

  // ---- gist backend
  function findGist(token) {
    var page = 1;
    function step() {
      return gh('GET', '/gists?per_page=100&page=' + page, undefined, token).then(function (arr) {
        arr = arr || [];
        for (var i = 0; i < arr.length; i++) if (arr[i].files && arr[i].files[GIST_FILE]) return arr[i].id;
        if (arr.length < 100 || page >= 5) return null;
        page++; return step();
      });
    }
    return step();
  }
  function readGistFile(g) {
    var f = g && g.files && g.files[GIST_FILE];
    if (!f) return Promise.resolve(null);
    var getText = (f.truncated || typeof f.content !== 'string') && f.raw_url
      ? fetch(f.raw_url, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw ghErr('Could not read gist', r.status); return r.text(); })
      : Promise.resolve(f.content || '');
    return getText.then(function (t) { try { return JSON.parse(t); } catch (e) { return null; } });
  }
  function gistVersion(g) { return (g && g.history && g.history[0] && g.history[0].version) || (g && g.updated_at) || ''; }
  function doGistSync(retried, attempt) {
    var ensureId = settingsObj.gistId ? Promise.resolve(settingsObj.gistId) : findGist().then(function (id) {
      if (id) { setSettings({ gistId: id }); return id; }
      return gh('POST', '/gists', { description: 'Reel — movie & TV library sync', public: false, files: (function () { var f = {}; f[GIST_FILE] = { content: JSON.stringify(payload()) }; return f; })() })
        .then(function (g) { setSettings({ gistId: g.id }); return g.id; });
    });
    return ensureId.then(function (id) {
      return gh('GET', '/gists/' + id).catch(function (e) {
        if (e.status === 404 && !retried) { setSettings({ gistId: '' }); return null; }
        throw e;
      });
    }).then(function (g) {
      if (g === null) return doGistSync(true, attempt);
      return readGistFile(g).then(function (remote) {
        var res = applyRemote(remote);
        if (!res.differs) { res.after(); return; }
        // Narrow the lost-update window: if another device wrote since our GET, merge again before writing.
        return gh('GET', '/gists/' + g.id).then(function (g2) {
          if (gistVersion(g2) !== gistVersion(g) && (attempt || 0) < 3) return doGistSync(retried, (attempt || 0) + 1);
          var files = {}; files[GIST_FILE] = { content: JSON.stringify(payload()) };
          return gh('PATCH', '/gists/' + g.id, { files: files }).then(res.after);
        });
      });
    });
  }

  // ---- private repo backend (GitHub Contents API, configured in config.js)
  function b64EncodeUtf8(str) {
    var bytes = new TextEncoder().encode(str), bin = '', CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return btoa(bin);
  }
  function b64DecodeUtf8(b64) {
    var bin = atob(String(b64 || '').replace(/\s+/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }
  function repoPath() {
    var c = CFG.sync;
    return '/repos/' + encodeURIComponent(c.owner) + '/' + encodeURIComponent(c.repo) + '/contents/' +
      c.path.split('/').map(encodeURIComponent).join('/');
  }
  function parseDoc(t) { if (!t) return null; try { return JSON.parse(t); } catch (e) { warn('sync file is not valid JSON'); return null; } }
  // -> {sha, data} or null when the file doesn't exist yet
  function repoRead() {
    var c = CFG.sync, url = repoPath() + '?ref=' + encodeURIComponent(c.branch);
    return gh('GET', url, undefined, c.token).then(function (j) {
      if (!j || Array.isArray(j) || !j.sha) throw ghErr('Sync path is not a file', 422);
      // Files over 1 MB come back without inline content: fetch the raw bytes instead.
      if (j.encoding === 'base64' && typeof j.content === 'string' && (j.content || !j.size)) {
        return { sha: j.sha, data: parseDoc(b64DecodeUtf8(j.content)) };
      }
      return gh('GET', url, undefined, c.token, { accept: 'application/vnd.github.raw+json', raw: true }).then(function (t) {
        return { sha: j.sha, data: parseDoc(t) };
      });
    }, function (e) {
      if (e.status === 404) return null;
      throw e;
    });
  }
  function doRepoSync(attempt) {
    attempt = attempt || 0;
    var c = CFG.sync;
    return repoRead().then(function (rem) {
      var res = applyRemote(rem && rem.data);
      if (rem && rem.data && !res.differs) { res.after(); return; }
      var body = { message: 'Reel sync', content: b64EncodeUtf8(JSON.stringify(payload())), branch: c.branch };
      if (rem) body.sha = rem.sha;
      return gh('PUT', repoPath(), body, c.token).then(res.after, function (e) {
        // 409: someone wrote since our read (stale sha); 422: file appeared meanwhile (sha missing/invalid).
        if ((e.status === 409 || e.status === 422) && attempt < 3) {
          return sleep(150 + Math.random() * 350 * (attempt + 1)).then(function () { return doRepoSync(attempt + 1); });
        }
        if (e.status === 404) throw ghErr('Sync repo or branch not found', 404);
        throw e;
      });
    });
  }

  // ---- shared driver
  var syncPromise = null, syncAgain = false, syncTimer = null;
  function scheduleSync() {
    if (!syncProvider()) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { syncTimer = null; sync(); }, 2500);
  }
  function sync() {
    if (!syncProvider()) { setSyncState({ status: 'off' }); return Promise.resolve(syncState()); }
    if (syncPromise) { syncAgain = true; return syncPromise; }
    setSyncState({ status: 'busy' });
    var run = syncProvider() === 'gist' ? doGistSync() : doRepoSync();
    syncPromise = run.then(function () {
      setSyncState({ status: 'idle', last: now(), error: '' });
    }, function (e) {
      warn('sync', e && e.message);
      setSyncState({ status: 'error', error: e && e.status === 401 ? 'Token rejected' : (e && e.message) || 'Sync failed' });
    }).then(function () {
      syncPromise = null;
      if (syncAgain) { syncAgain = false; return sync(); }
      return syncState();
    });
    return syncPromise;
  }
  function ghConnect(token) {
    token = String(token || '').trim();
    if (!token) return Promise.reject(new Error('Paste a GitHub token first'));
    setSyncState({ status: 'busy', error: '' });
    return findGist(token).then(function (id) {
      setSettings({ ghToken: token, gistId: id || '' });
      return sync();
    }, function (e) {
      var msg = e.status === 401 ? 'Token rejected' : e.status === 403 || e.status === 404 ? 'Token needs the “gist” scope' : e.message;
      setSyncState({ status: syncProvider() ? 'error' : 'off', error: msg });
      syncState_.error = msg;
      emit('sync', Object.assign(syncState(), { status: 'error', error: msg }));
      throw new Error(msg);
    }).then(function (st) {
      if (st && st.status === 'error') throw new Error(st.error || 'Sync failed');
      return st;
    });
  }
  function ghDisconnect() {
    setSettings({ ghToken: '', gistId: '' });
    setSyncState({ status: syncProvider() ? 'idle' : 'off', error: '' }); // falls back to the built-in repo sync if configured
  }

  // ------------------------------------------------------------------ backup
  // Backup file: user overrides only — never the GitHub token, gist id or any config.js secret.
  function exportJSON() {
    var s = { tmdbKey: settingsObj.tmdbKey || '', omdbKey: settingsObj.omdbKey || '', region: settingsObj.region || 'US' };
    return JSON.stringify({ app: 'reel', version: 1, exportedAt: new Date().toISOString(), settings: s, items: items }, null, 1);
  }
  function importJSON(text) {
    var data;
    try { data = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { throw new Error('That file is not valid JSON'); }
    if (!data || typeof data !== 'object') throw new Error('Not a Reel backup');
    var src = Array.isArray(data) ? data : (data.items && typeof data.items === 'object') ? data.items : data;
    var arr = Array.isArray(src) ? src : Object.keys(src).map(function (k) {
      var v = src[k]; return v && typeof v === 'object' ? Object.assign({ id: k }, v, { id: v.id || k }) : null;
    });
    var map = {}, count = 0;
    arr.forEach(function (x) {
      if (!x || typeof x !== 'object' || !(x.title || (x.q && x.q.title) || x.tmdbId)) return;
      var type = x.type === 'tv' ? 'tv' : 'movie';
      var id = x.id || (x.tmdbId ? type + '-' + x.tmdbId : 'imp-' + strHash(type + ':' + (x.title || '') + ':' + (x.year || '')));
      map[id] = Object.assign({}, x, { id: id });
      count++;
    });
    if (!count) throw new Error('No titles found in that file');
    var t = now();
    Object.keys(map).forEach(function (id) {
      var R = map[id], L = items[id];
      if (!L) { items[id] = sanitize(Object.assign({ updatedAt: t }, R)); return; }
      var next = mergeItem(L, R, true);
      var userDiff = USER_FIELDS.some(function (f) { return stable(L[f]) !== stable(next[f]); });
      if (userDiff) next.updatedAt = Math.max(t, (L.updatedAt || 0) + 1); // explicit import: make it win on other devices too
      items[id] = next;
    });
    var s = data.settings || {};
    var sp = {};
    if (s.tmdbKey && !settingsObj.tmdbKey) sp.tmdbKey = s.tmdbKey;
    if (s.omdbKey && !settingsObj.omdbKey) sp.omdbKey = s.omdbKey;
    lsSet('reel.seeded', '1');
    saveNow();
    if (Object.keys(sp).length) setSettings(sp);
    emit('change', { batch: true, importJSON: true });
    scheduleSync();
    if (hasTmdb()) setTimeout(function () { runImport(); }, 0);
    return count;
  }

  // ------------------------------------------------------------------ lifecycle
  // Seed rows whose match was later confirmed: clear the "please check" flag without touching user fields.
  function clearConfirmedReviews() {
    try {
      var rows = window.SEED || [];
      Object.keys(items).forEach(function (id) {
        var it = items[id], m = /^seed-(\d+)$/.exec(id);
        if (!m || !it || it.match !== 'review') return;
        var row = rows[+m[1]];
        if (row && row[9] && row[11] === false && it.imdbId === row[9]) {
          it.match = 'ok';
          if (it.q) it.q.needsReview = false;
          it.metaAt = now();
        }
      });
      saveSoon();
    } catch (e) { /* ignore */ }
  }
  function boot() {
    clearConfirmedReviews();
    var started = false;
    function startImport() { if (started) return; started = true; if (hasTmdb()) runImport(); }
    if (syncProvider()) {
      // pull first so a second device doesn't re-match titles the other one already matched
      var t = setTimeout(startImport, 8000);
      sync().then(function () { clearTimeout(t); startImport(); });
    } else startImport();
  }
  setTimeout(boot, 0);
  setTimeout(checkAlerts, 50);
  setInterval(function () { try { if (document.visibilityState === 'visible') refreshAlerts(); } catch (e) { /* ignore */ } }, 3600e3);
  // Periodic pull while the app is open and visible (heals any write another device raced over).
  setInterval(function () {
    try { if (syncProvider() && document.visibilityState === 'visible' && !syncPromise && now() - (syncState_.last || 0) > 55e3) sync(); } catch (e) { /* ignore */ }
  }, 60e3);
  try {
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') { if (syncProvider()) sync(); refreshAlerts(); }
      else saveNow();
    });
    window.addEventListener('pagehide', saveNow);
    window.addEventListener('online', function () { if (syncProvider()) sync(); });
    window.addEventListener('storage', function (e) { // another tab changed the library
      if (e.key === 'reel.items' && e.newValue) {
        try { var m = JSON.parse(e.newValue); if (mergeMap(m, false)) emitChangeSoon(); } catch (x) { /* ignore */ }
      }
    });
  } catch (e) { /* non-browser */ }

  window.Data = {
    items: list, get: get, all: all,
    patch: patch, remove: remove, undelete: undelete,
    findByTmdb: findByTmdb, add: add, rematch: rematch,
    on: on,
    settings: settings, setSettings: setSettings, hasTmdb: hasTmdb, configInfo: configInfo,
    img: img, search: search, trending: trending, details: details, scores: scores,
    runImport: runImport, importState: importState,
    ghConnect: ghConnect, ghDisconnect: ghDisconnect, sync: sync, syncState: syncState,
    exportJSON: exportJSON, importJSON: importJSON,
    alerts: alerts, dismissAlert: dismissAlert, refreshAlerts: refreshAlerts, providerList: providerList, providerName: providerName, person: person,
    today: today, genreNames: genreNames, _titleKey: titleKey, setDeviceSyncToken: setDeviceSyncToken,
  };
})();
