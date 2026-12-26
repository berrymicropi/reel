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
 * Items carry two clocks: updatedAt (user fields: status/rating/notes/dates…) and metaAt (TMDB metadata), plus one
 * clock per group of user fields in `uAt` (see GROUPS). Sync/import merge each group independently, so a background
 * refresh, or a note written on one device, can never overwrite a rating made on another.
 */
(function () {
  'use strict';

  var TMDB = 'https://api.themoviedb.org/3';
  var IMG = 'https://image.tmdb.org/t/p/';
  var GH = 'https://api.github.com';
  var GIST_FILE = 'reel-library.json';
  var DAY = 864e5;

  // User fields, grouped: each group syncs as a unit with its own clock (item.uAt[group]).
  var GROUPS = {
    watch: ['status', 'watchedOn', 'startedOn', 'startedAt', 'progress', 'seenSeasons', 'epLog', 'fin', 'base', 'mark', 'leftOn', 'stopped'],
    rewatch: ['rewatches', 'rwAt'],
    rating: ['rating'], notes: ['notes'], fav: ['favorite'], life: ['deleted', 'addedAt'],
  };
  var GROUP_KEYS = Object.keys(GROUPS);
  var GROUP_OF = {};
  GROUP_KEYS.forEach(function (g) { GROUPS[g].forEach(function (f) { GROUP_OF[f] = g; }); });
  var USER_FIELDS = Object.keys(GROUP_OF);
  var META_FIELDS = ['tmdbId', 'type', 'title', 'year', 'poster', 'backdrop', 'genres', 'runtime', 'epRuntime', 'seasons', 'episodes',
    'seasonEps', 'overview', 'imdbId', 'match', 'q', 'detailsAt', 'streamIds', 'streamSince', 'nextEp', 'lastEp', 'ended', 'airedSeasons', 'releaseDate', 'rtFor'];
  // Everything an Undo must put back after a status / progress / date change.
  var UNDO_FIELDS = GROUPS.watch.concat(['rewatches']);

  // ------------------------------------------------------------------ storage (never throws)
  var mem = {};
  function lsGet(k) {
    { try { var v = localStorage.getItem(k); if (v !== null) return v; } catch (e) { /* fall through */ } }
    return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null;
  }
  // Something the person must know about their saved data ('full' = this device can't save, 'corrupt' = library was unreadable).
  var storageProblem_ = '';
  function setStorageProblem(p) { if (storageProblem_ === p) return; storageProblem_ = p; setTimeout(function () { emit('storage', p); }, 0); }
  function lsSet(k, v) {
    mem[k] = v;
    try { localStorage.setItem(k, v); if (k === 'reel.items' && storageProblem_ === 'full') setStorageProblem(''); return true; } catch (e) { /* full or unavailable */ }
    // Make room by dropping caches that can be downloaded again, then retry once.
    try { ['reel.scores', 'reel.provlist', 'reel.genres'].forEach(function (c) { if (c !== k) localStorage.removeItem(c); }); localStorage.setItem(k, v); return true; } catch (e2) { /* still full */ }
    if (k === 'reel.items') setStorageProblem('full'); // the memory copy (and sync) still has everything
    return false;
  }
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
  // A real calendar date. Years before 1900 only ever come from half-typed dates ("0002-01-15").
  function isDate(s) {
    var m = typeof s === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m || +m[1] < 1900 || +m[1] > 2200) return false;
    var d = new Date(+m[1], +m[2] - 1, +m[3]);
    return d.getMonth() === +m[2] - 1 && d.getDate() === +m[3];
  }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function posInt(v) { var n = Math.floor(Number(v)); return isFinite(n) && n > 0 ? n : null; }
  function imgPath(p) { return typeof p === 'string' && /^(\/[\w.\-]+|https:\/\/[^\s"'<>()\\]+)$/.test(p) ? p : null; }
  function epAt(p) { if (!p || typeof p !== 'object') return null; var s = posInt(p.s), e = posInt(p.e) || 0; return s && (e || s > 1) ? { s: s, e: e } : null; }
  // fetch() that gives up: a request that never answers must not block sync or a title page for good.
  function fetchT(url, opts, ms) {
    if (typeof AbortController === 'undefined') return fetch(url, opts);
    var c = new AbortController(), t = setTimeout(function () { c.abort(); }, ms || 20000);
    return fetch(url, Object.assign({}, opts || {}, { signal: c.signal })).then(function (r) {
      // keep the timer running until the body has been read as well
      ['json', 'text'].forEach(function (k) { var f = r[k].bind(r); r[k] = function () { return f().finally(function () { clearTimeout(t); }); }; });
      return r;
    }, function (e) { clearTimeout(t); throw e; });
  }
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
  var linkProblem = false;
  function takeSetupLink() {
    try {
      var hm = /^#connect=([^&]*)/.exec(location.hash || '');
      var qm = /[?&]connect=([^&]*)/.exec(location.search || '');
      if (!hm && !qm) return '';
      var raw = hm ? hm[1] : qm[1];
      try { raw = decodeURIComponent(raw); } catch (e) { /* keep as is */ }
      raw = raw.replace(/[^A-Za-z0-9_\-=].*$/, ''); // copied with a trailing full stop, quote…
      var t = decodeTok(raw);
      if (!t) linkProblem = true;
      // The Home Screen app starts at the same saved link every time. Use each link once, so a newer token isn't replaced by an old one.
      var mark = strHash(raw), have = '', cut = false;
      try {
        have = localStorage.getItem('reel.syncToken') || '';
        cut = !!t && t !== have && have.indexOf(t) === 0; // the same link with its end missing: the good token stays
        var used = (localStorage.getItem('reel.linkUsed') || '').split(',').filter(Boolean);
        if (cut || (!hm && have && used.indexOf(mark) >= 0)) t = '';
        else if (t) localStorage.setItem('reel.linkUsed', used.filter(function (x) { return x !== mark; }).concat(mark).slice(-10).join(','));
      } catch (e) { /* ignore */ }
      var keep = !!(t || have) && !linkProblem && isIOS() && !isStandalone();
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
      else if (linkProblem) emit('linkproblem');
    });
  } catch (e) { /* non-browser */ }
  function setDeviceSyncToken(t) {
    t = cfgStr(t);
    try { if (t) localStorage.setItem('reel.syncToken', t); else localStorage.removeItem('reel.syncToken'); } catch (e) { /* ignore */ }
    CFG.sync.token = t;
    if (repoConfigured()) setTimeout(function () { sync(); }, 0);
    return repoConfigured();
  }
  // Check a pasted token against the storage before keeping it. Resolves, or rejects with a readable message.
  function connectToken(t) {
    t = cfgStr(t);
    if (!/^(github_pat_|ghp_)[A-Za-z0-9_]+$/.test(t)) return Promise.reject(new Error('That doesn’t look like a sync token. It starts with github_pat_'));
    var c = CFG.sync;
    return gh('GET', '/repos/' + encodeURIComponent(c.owner) + '/' + encodeURIComponent(c.repo), undefined, t).then(function () {
      setDeviceSyncToken(t);
      return sync();
    }, function (e) {
      throw new Error(e.status === 401 ? 'That token was rejected' : e.status === 403 || e.status === 404 ? 'That token can’t open your library' : e.message);
    });
  }
  function repoConfigured() { var c = CFG.sync; return c.provider === 'github-repo' && !!(c.token && c.owner && c.repo); }

  // ------------------------------------------------------------------ settings
  var DEFAULT_SETTINGS = { tmdbKey: '', omdbKey: '', region: CFG.region, ghToken: '', gistId: '', ui: {}, keysAt: 0, myServices: [], svcAt: 0 };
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
    var svcChanged = stable(prev.myServices) !== stable(next.myServices);
    if (keysChanged && !partial.__fromSync) next.keysAt = now();
    if (svcChanged && !partial.__fromSync) next.svcAt = now();
    delete next.__fromSync;
    settingsObj = next;
    writeJSON('reel.settings', settingsObj);
    if (prev.region !== next.region) {
      detailsCache.clear(); provListMem = null;
      // streaming info is per country: look every title up again instead of waiting for the daily refresh
      setTimeout(function () { refreshAlerts({ force: true }); }, 0);
    }
    if (stable(prev.myServices) !== stable(next.myServices) || prev.region !== next.region) setTimeout(checkAlerts, 0);
    if (tmdbKeyOf(prev) !== tmdbKeyOf(next) && tmdbKeyOf(next)) {
      importFailed = {}; saveImportMeta();
      setTimeout(function () { runImport(); }, 0);
    }
    if (omdbKeyOf(prev) !== omdbKeyOf(next)) scoresMem = {};
    if ((keysChanged || svcChanged) && !partial.__fromSync) scheduleSync();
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
  var items = (function () {
    var raw = lsGet('reel.items');
    if (!raw) return {};
    try { var v = JSON.parse(raw); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch (e) { /* unreadable */ }
    // Never overwrite an unreadable library without keeping a copy of it.
    try { localStorage.setItem('reel.items.bad', raw); } catch (e2) { /* ignore */ }
    setStorageProblem('corrupt');
    return {};
  })();
  var saveTimer = null;
  function saveNow() { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } writeJSON('reel.items', items); }
  function saveSoon() { if (!saveTimer) saveTimer = setTimeout(saveNow, 400); }

  function blankItem(id) {
    return {
      id: id, tmdbId: null, type: 'movie', title: '', year: null, poster: null, backdrop: null, genres: [],
      runtime: null, epRuntime: null, rtFor: null, seasons: null, episodes: null, seasonEps: [], overview: '', imdbId: null,
      status: 'watchlist', rating: null, notes: '', watchedOn: '', rewatches: [], startedOn: '', progress: null, favorite: false,
      addedAt: now(), updatedAt: now(), metaAt: 0, detailsAt: 0, deleted: false, match: 'none', q: null,
      seenSeasons: null, streamIds: null, streamSince: 0, nextEp: null,
      startedAt: 0, epLog: {}, fin: {}, base: null, mark: null, leftOn: '', stopped: false, rwAt: {}, uAt: null,
      lastEp: null, ended: false, airedSeasons: null, releaseDate: '',
    };
  }
  function numMap(m, keyRe, zero) {
    var out = {};
    if (m && typeof m === 'object') Object.keys(m).forEach(function (k) { var n = Number(m[k]); if (keyRe.test(k) && isFinite(n) && (n || zero)) out[k] = n; });
    return out;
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
    o.leftOn = isDate(o.leftOn) ? o.leftOn : '';
    o.releaseDate = isDate(o.releaseDate) ? o.releaseDate : '';
    o.rewatches = Array.isArray(o.rewatches) ? o.rewatches.filter(isDate) : [];
    o.title = String(o.title == null ? '' : o.title); o.overview = typeof o.overview === 'string' ? o.overview : '';
    o.poster = imgPath(o.poster); o.backdrop = imgPath(o.backdrop);
    ['year', 'runtime', 'epRuntime', 'seasons', 'episodes'].forEach(function (k) { o[k] = posInt(o[k]); });
    o.rtFor = typeof o.rtFor === 'number' ? o.rtFor : null; // seasons out when epRuntime was measured
    o.airedSeasons = o.airedSeasons === 0 ? 0 : posInt(o.airedSeasons); // 0 = nothing out yet, null = not known
    o.progress = epAt(o.progress);
    o.startedAt = Number(o.startedAt) || 0; o.stopped = !!o.stopped; o.ended = !!o.ended;
    o.epLog = numMap(o.epLog, /^(\d{4}-\d{2}|\?)$/); o.rwAt = numMap(o.rwAt, /^\d{4}-\d{2}-\d{2}$/);
    o.fin = numMap(o.fin, /^(\d{4}-\d{2}-\d{2}|\?)$/, true); o.base = o.base === 0 ? 0 : posInt(o.base);
    o.mark = o.mark && typeof o.mark === 'object' && isDate(o.mark.d) ? { d: o.mark.d, w: isDate(o.mark.w) ? o.mark.w : '', p: epAt(o.mark.p), b: posInt(o.mark.b) || 0, n: posInt(o.mark.n) || 0 } : null;
    if (!o.deleted) delete o.undone;
    o.uAt = o.uAt && typeof o.uAt === 'object' ? numMap(o.uAt, /^[a-z]+$/) : null;
    o.genres = Array.isArray(o.genres) ? o.genres.filter(function (g) { return typeof g === 'string'; }) : [];
    o.seasonEps = Array.isArray(o.seasonEps) ? o.seasonEps.map(function (n) { return posInt(n) || 0; }) : [];
    o.favorite = !!o.favorite; o.deleted = !!o.deleted;
    o.addedAt = Number(o.addedAt) || now(); o.updatedAt = Number(o.updatedAt) || 0; o.metaAt = Number(o.metaAt) || 0;
    if (['ok', 'review', 'none'].indexOf(o.match) < 0) o.match = o.tmdbId ? 'ok' : 'none';
    if (o.tmdbId != null) o.tmdbId = Number(o.tmdbId) || null;
    o.seenSeasons = Number(o.seenSeasons) > 0 ? Number(o.seenSeasons) : null;
    o.streamIds = Array.isArray(o.streamIds) ? o.streamIds.map(Number).filter(function (n) { return n > 0; }) : null;
    o.streamSince = Number(o.streamSince) || 0;
    ['nextEp', 'lastEp'].forEach(function (k) {
      var n = o[k];
      o[k] = n && typeof n === 'object' && isDate(n.date) ? { date: n.date, s: posInt(n.s) || 0, e: posInt(n.e) || 0, name: String(n.name || '') } : null;
    });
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
  function get(id) { return id != null && has(items, id) ? items[id] : undefined; }
  function findByTmdb(type, tmdbId) {
    tmdbId = Number(tmdbId);
    if (!tmdbId) return undefined;
    for (var k in items) { var i = items[k]; if (!i.deleted && i.tmdbId === tmdbId && i.type === type) return i; }
    return undefined;
  }

  // ------------------------------------------------------------------ TV: what has aired, what is left
  // Episodes watched when you are at `p`, given episode counts per season. null when the season sizes aren't known.
  function epsUpTo(p, se) {
    if (!p) return 0;
    if (!se || !se.length) return null;
    var n = 0;
    for (var i = 0; i < p.s - 1; i++) n += se[i] || 0;
    return n + Math.min(p.e || 0, se[p.s - 1] || p.e || 0);
  }
  function after(a, b) { return a.s > b.s || (a.s === b.s && a.e > b.e); }
  // Last aired episode {s, e}, or null when nothing is known / nothing has aired.
  function lastAired(it) {
    var se = it.seasonEps || [], t = today(), ne = it.nextEp && it.nextEp.s > 0 ? it.nextEp : null, la = it.lastEp && it.lastEp.s > 0 ? it.lastEp : null;
    if (!se.length) return null;
    if (ne && ne.date <= t && (!la || after(ne, la))) la = ne;                       // aired since the last refresh
    else if (!la && ne) la = ne.e > 1 ? { s: ne.s, e: ne.e - 1 } : { s: ne.s - 1, e: se[ne.s - 2] || 0 };
    if (!la) { var n = it.airedSeasons != null ? it.airedSeasons : se.filter(Boolean).length; la = { s: n, e: se[n - 1] || 0 }; }
    var s = Math.min(la.s, se.length);
    return s > 0 ? { s: s, e: la.s > s ? se[s - 1] : Math.min(la.e, se[s - 1] || la.e) } : null;
  }
  // {known, total, aired, done, left, next, upcoming, caughtUp, canFinish, seasonsOut}
  //  next: the next episode you can watch now ({s,e}) or null; upcoming: the next one with a future air date; canFinish: every aired season is complete.
  function tv(it) {
    if (typeof it === 'string') it = get(it);
    if (!it || it.type !== 'tv') return null;
    var se = it.seasonEps || [], la = lastAired(it), p = it.progress, t = today();
    var up = it.nextEp && it.nextEp.s > 0 && it.nextEp.date > t ? it.nextEp : null;
    var out = { known: !!se.length, total: se.reduce(function (a, b) { return a + b; }, 0), aired: 0, done: 0, left: null, next: null, upcoming: up,
      caughtUp: false, canFinish: false, seasonsOut: la ? la.s : (se.length ? 0 : it.seasons || 0) };
    if (!se.length && it.detailsAt && it.airedSeasons === 0) { out.known = out.caughtUp = true; out.left = 0; return out; } // announced, nothing out yet
    if (!se.length) { out.done = p ? p.e : 0; out.next = p ? { s: p.s, e: p.e + 1 } : { s: 1, e: 1 }; return out; }
    out.aired = la ? epsUpTo(la, se) : 0;
    out.done = epsUpTo(p, se);
    out.left = Math.max(0, out.aired - out.done);
    if (out.left) {
      var s = p ? p.s : 1, e = p ? p.e + 1 : 1;
      while (s < se.length && e > (se[s - 1] || 0)) { s++; e = 1; }
      out.next = { s: s, e: e };
    } else {
      out.caughtUp = true;
      out.canFinish = out.done > 0 && (it.ended || (!!la && la.e >= (se[la.s - 1] || 0)));
    }
    return out;
  }
  function seasonsOut(it) { var i = tv(it); return (i && i.seasonsOut) || (it.lastEp || it.airedSeasons != null || it.nextEp ? 0 : it.seasons || 0); }
  // Episodes seen by someone who is done with the show: everything aired in the seasons that existed when they finished it.
  function watchedEps(it) { var p = endPos(it); return p ? epsUpTo(p, it.seasonEps) : it.episodes || 0; }
  function endPos(it) {
    var se = it.seasonEps || [], la = lastAired(it);
    if (!se.length) return null;
    var n = it.seenSeasons ? Math.min(it.seenSeasons, se.length) : se.length;
    var upTo = { s: n, e: se[n - 1] || 0 };
    return la && after(upTo, la) ? la : upTo;
  }
  /* What was watched when, so Stats never moves a show's hours to another year afterwards. Four parts, added together:
       epLog {'2026-12': 14, '?': 3}  episodes ticked off one by one, by month
       base  12                       episodes set in one go ("this is where I am"), counted in the year the show was started
       fin   {'2026-12-26': 5}        for each date the show was finished ('?' = no date): the episodes only that date accounts for.
                                      A finish without an entry (older data, a rewatch from another device) stands for the whole show; -1 = the size wasn't known yet
     mark = the last "Watched" tap (what it replaced), so tapping another list the same day takes it back completely. */
  function finEps(it, key) { return it.fin[key] >= 0 ? it.fin[key] : watchedEps(it); }
  function baseOf(it) {
    if (it.base !== null) return it.base;
    // tracked by an older version: only the position is known
    return it.status === 'watching' && it.progress ? Math.max(0, (epsUpTo(it.progress, it.seasonEps) || it.progress.e) - (watchDates(it).length ? watchedEps(it) : 0)) : 0;
  }
  // {'2026': 31, '?': 7}
  function epsByYear(it) {
    var out = {};
    function add(k, n) { k = k ? k.slice(0, 4) : '?'; if (n > 0) out[k] = (out[k] || 0) + n; }
    if (it.type !== 'tv') return out;
    Object.keys(it.epLog).forEach(function (k) { add(k, it.epLog[k]); });
    add(it.startedOn, baseOf(it));
    watchDates(it).forEach(function (d) { add(d, finEps(it, d)); });
    if ('?' in it.fin || (it.status === 'watched' && !it.watchedOn)) add('?', finEps(it, '?'));
    return out;
  }
  function logAdd(log, key, n) {
    log = Object.assign({}, log || {});
    if (n > 0) { log[key] = (log[key] || 0) + n; return log; }
    var keys = Object.keys(log).sort(function (a, b) { return a === '?' ? 1 : b === '?' ? -1 : a < b ? 1 : -1; }); // taking episodes back: newest months first
    for (var i = 0; i < keys.length && n < 0; i++) { var d = Math.min(log[keys[i]], -n); log[keys[i]] -= d; n += d; if (!log[keys[i]]) delete log[keys[i]]; }
    return log;
  }
  function uniqDates(a) { return (a || []).filter(function (d, i, l) { return isDate(d) && l.indexOf(d) === i; }).sort(); }
  function watchDates(it) { return uniqDates([it.watchedOn].concat(it.rewatches || [])); }
  // Dates, seasons and episode history that follow from a change of status, progress or dates.
  function follow(it, fields) {
    var t = today(), isTv = it.type === 'tv', to = fields.status && fields.status !== it.status ? fields.status : '', given = 'progress' in fields;
    var known = isTv && it.seasonEps.length > 0, newRun = fields.newRun, h = null;
    delete fields.newRun;
    if (!to && !given && !newRun && !('watchedOn' in fields) && !('rewatches' in fields)) return; // a rating or a note: nothing to do with watching
    if (isTv) {
      h = { epLog: it.epLog, fin: Object.assign({}, it.fin), base: baseOf(it) };
      if (known) watchDates(it).concat('?' in h.fin || (it.status === 'watched' && !it.watchedOn) ? '?' : []).forEach(function (k) { if (!(h.fin[k] >= 0)) h.fin[k] = watchedEps(it); });
      else if (it.status === 'watched' && !it.watchedOn && !('?' in h.fin)) h.fin['?'] = -1;
    }
    if (known && it.base === null && it.status === 'watched' && !to && !given) fields.progress = endPos(it);
    // the episodes set in one go belong to the run that ends here
    function endRun() { if (h.base) h.epLog = logAdd(h.epLog, it.startedOn ? it.startedOn.slice(0, 7) : '?', h.base); h.base = 0; }
    function setPos(p) { if (!given) fields.progress = p; }

    if (to) {
      if (!('stopped' in fields)) fields.stopped = false;
      var mk = it.mark, takeBack = it.status === 'watched' && !newRun && mk && mk.d === t && (it.watchedOn === t || !it.watchedOn) && !('watchedOn' in fields);
      if (takeBack) { // marked watched today and moved on today: it was a wrong tap
        var key = it.watchedOn || '?';
        fields.rewatches = uniqDates(it.rewatches); fields.watchedOn = fields.rewatches.pop() || ''; fields.mark = null;
        if (isTv) {
          h.fin[key] = Math.max(0, h.fin[key] - mk.n);
          if (!h.fin[key]) delete h.fin[key];
          h.base = mk.b; setPos(mk.p);
        }
      } else if (it.status === 'watched') fields.leftOn = t;

      if (to === 'watched') {
        // seasons that are out now count as seen
        var out = isTv ? seasonsOut(it) : 0;
        if (out && !('seenSeasons' in fields)) fields.seenSeasons = Math.max(out, it.seenSeasons || 0);
        var end = known ? endPos(Object.assign({}, it, { seenSeasons: fields.seenSeasons || it.seenSeasons })) : null;
        if (it.leftOn !== t || (!it.watchedOn && !(h && '?' in h.fin)) || 'watchedOn' in fields) { // back to Watched the day it was moved away: nothing new was seen
          var day = 'watchedOn' in fields ? fields.watchedOn : t, n = 0;
          if (it.watchedOn && it.watchedOn !== day && !('rewatches' in fields)) fields.rewatches = it.rewatches.concat(it.watchedOn).filter(function (d) { return d !== day; });
          fields.watchedOn = day;
          if (isTv) {
            n = known ? Math.max(0, epsUpTo(end, it.seasonEps) - epsUpTo(it.progress, it.seasonEps)) : it.progress ? 0 : -1;
            h.fin[day || '?'] = Math.max(0, h.fin[day || '?'] || 0) + n;
          }
          fields.mark = { d: t, w: it.watchedOn, p: it.progress, b: h ? h.base : 0, n: Math.max(0, n) };
        }
        if (end) setPos(end);
      }

      if (to === 'watching') {
        if (!('startedOn' in fields) && !it.startedOn) fields.startedOn = t;
        fields.startedAt = now();
        if (isTv && !('seenSeasons' in fields) && !it.seenSeasons && seasonsOut(it)) fields.seenSeasons = seasonsOut(it);
        // Picking a finished show back up
        if (known && !takeBack && !given && (watchDates(it).length || '?' in h.fin)) {
          var seen = endPos(it), p = it.progress, all = epsUpTo(seen, it.seasonEps);
          if (it.status === 'watched' && (!p || it.base === null)) p = seen; // finished without a place noted, or with one an older version left behind
          if (epsUpTo(p, it.seasonEps) >= all) {
            if (tv(Object.assign({}, it, { progress: p })).left || !it.ended) setPos(p); // more to come: go on after what was seen
            else { endRun(); setPos(null); if (it.startedOn && !('startedOn' in fields)) fields.startedOn = t; } // it's over, so this is a rewatch
          }
        }
      }
    }

    if (newRun && isTv) endRun();
    else if (isTv && given) {
      var np = epAt(fields.progress);
      if (!('stopped' in fields)) fields.stopped = false;
      fields.leftOn = '';
      if (known && np && np.e && np.s > (it.seenSeasons || 0) && !('seenSeasons' in fields)) fields.seenSeasons = np.s;
      var a = epsUpTo(it.progress, it.seasonEps), b = epsUpTo(np, it.seasonEps);
      var k = a === null || b === null ? (np && it.progress && np.s === it.progress.s ? np.e - it.progress.e : np && !it.progress ? np.e : np ? 1 : 0) : b - a;
      if (k < 0) { var fromBase = Math.min(h.base, -k); h.base -= fromBase; h.epLog = logAdd(h.epLog, '', k + fromBase); }
      else if (k === 1 || (it.progress && k <= 30)) h.epLog = logAdd(h.epLog, t.slice(0, 7), k);
      // a big jump means "this is where I am", not "I watched all of this today"
      else if (!it.progress || !it.startedOn || it.startedOn.slice(0, 4) === t.slice(0, 4)) h.base += k;
      else h.epLog = logAdd(h.epLog, t.slice(0, 7), k);
    }

    // a watch date was changed, added or removed: its episodes go with it
    if (isTv && !to && ('watchedOn' in fields || 'rewatches' in fields)) {
      var was = watchDates(it), is = uniqDates(['watchedOn' in fields ? fields.watchedOn : it.watchedOn].concat('rewatches' in fields ? fields.rewatches : it.rewatches));
      var gone = was.filter(function (d) { return is.indexOf(d) < 0; }), added = is.filter(function (d) { return was.indexOf(d) < 0; });
      if (!gone.length && added.length && '?' in h.fin && it.status === 'watched' && !it.watchedOn) gone = ['?'];
      gone.forEach(function (d, i) {
        var v = h.fin[d], dest = added[i] || (!is.length && it.status === 'watched' ? '?' : '');
        delete h.fin[d];
        if (dest) { if (v !== undefined) h.fin[dest] = dest === '?' && h.fin['?'] > 0 && v > 0 ? h.fin['?'] + v : v; }
        else if (known && v > 0 && v < watchedEps(it)) h.epLog = logAdd(h.epLog, '?', v); // part of the only viewing: still seen, just not then
      });
      added.slice(gone.length).forEach(function (d) { if (known) h.fin[d] = watchedEps(it); });
    }
    if (isTv && !('epLog' in fields)) Object.assign(fields, h);
  }
  function clocks(it) {
    var u = Number(it.updatedAt) || 0, m = it.uAt, out = {}, max = 0;
    if (m) GROUP_KEYS.forEach(function (g) { out[g] = Number(m[g]) || 0; max = Math.max(max, out[g]); });
    // no group clocks, or edited since by an older version of the app: every group is as new as the item
    if (!m || u > max) GROUP_KEYS.forEach(function (g) { out[g] = u; });
    return out;
  }
  // opts.exact: store the fields as given (Undo), without the dates and history that normally follow from them.
  function patch(id, fields, opts) {
    var it = get(id);
    if (!it) return undefined;
    fields = Object.assign({}, fields || {});
    delete fields.id; delete fields.uAt;
    if ('rating' in fields) fields.rating = normRating(fields.rating);
    if (!(opts && opts.exact)) follow(it, fields);
    delete fields.newRun;
    var t = Math.max(now(), (it.updatedAt || 0) + 1);
    if ('rewatches' in fields || 'watchedOn' in fields) {
      if ('rewatches' in fields) fields.rewatches = uniqDates(fields.rewatches);
      var was = watchDates(it), is = watchDates(Object.assign({}, it, fields)), rw = Object.assign({}, it.rwAt);
      is.forEach(function (d) { if (was.indexOf(d) < 0) rw[d] = t; });
      was.forEach(function (d) { if (is.indexOf(d) < 0) rw[d] = -t; });
      fields.rwAt = rw;
    }
    var metaTouched = META_FIELDS.some(function (f) { return f in fields; });
    var c = clocks(it);
    Object.keys(fields).forEach(function (f) { if (GROUP_OF[f]) c[GROUP_OF[f]] = t; });
    it = sanitize(Object.assign({}, it, fields, { uAt: c }));
    items[id] = it;
    it.updatedAt = t;
    if (metaTouched) it.metaAt = Math.max(now(), (it.metaAt || 0) + 1);
    saveNow();
    emit('change', { id: id, item: it });
    scheduleSync();
    checkAlerts();
    return it;
  }
  // Undo: snapshot(id) before a change, restore(id, snap) to put status, dates, rewatches and progress back exactly.
  // Watch a show again from the first episode. What was watched before stays on record.
  function startOver(id) {
    var it = get(id);
    return it && it.type === 'tv' ? patch(id, { status: 'watching', progress: null, startedOn: today(), stopped: false, newRun: true }) : undefined;
  }
  function snapshot(id, whole) {
    var it = get(id), o = {};
    if (!it) return null;
    if (whole) return clone(it);
    UNDO_FIELDS.forEach(function (f) { o[f] = clone(it[f]); });
    return o;
  }
  function restore(id, snap) {
    if (!snap) return undefined;
    var o = clone(snap);
    ['id', 'updatedAt', 'metaAt', 'uAt', 'rwAt'].forEach(function (k) { delete o[k]; });
    return patch(id, o, { exact: true });
  }
  function remove(id) { return patch(id, { deleted: true }); }
  function undelete(id) { return patch(id, { deleted: false }); }

  // Background metadata update: bumps metaAt only (never updatedAt), coalesced save + change event.
  function metaUpdate(id, fields) {
    var it = items[id];
    if (!it) return;
    var changed = false, visible = false;
    Object.keys(fields).forEach(function (k) {
      if (stable(it[k]) !== stable(fields[k])) { it[k] = fields[k]; changed = true; if (k !== 'detailsAt') visible = true; }
    });
    if (!changed) return;
    it.metaAt = Math.max(now(), (it.metaAt || 0) + 1);
    saveSoon();
    if (visible) { emitChangeSoon(); scheduleSync(); } // "checked again, nothing new" needs no redraw and no upload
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
      return fetchT(url, opts).then(function (r) {
        if (r.status === 429 && attempt < 6) {
          var ra = Math.min(15, parseFloat(r.headers.get('Retry-After')));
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
        throw tmdbErr('Couldn’t reach the movie database. Check your connection.', 0);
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
      year: yearOf(r.release_date || r.first_air_date), releaseDate: r.release_date || r.first_air_date || '', poster: r.poster_path || null, backdrop: r.backdrop_path || null,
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
      return (j.results || []).map(function (r) { return r && r.media_type === 'person' ? personResult(r) : cleanResult(normResult(r)); }).filter(Boolean);
    }).catch(function (e) { warn('search', e.message); var a = []; a.error = e.message; return a; });
  }
  // People in search results: {key:'person-1', type:'person', tmdbId, title: name, poster: photo, knownFor, titles:[…]}
  function personResult(r) {
    if (!r.id || !r.name) return null;
    return { key: 'person-' + r.id, type: 'person', tmdbId: r.id, title: r.name, year: null, poster: r.profile_path || null, backdrop: null, overview: '',
      popularity: r.popularity || 0, knownFor: r.known_for_department || '',
      titles: (r.known_for || []).map(function (k) { return k.title || k.name; }).filter(Boolean).slice(0, 3) };
  }
  var trendingCache = null;
  function trending() {
    if (trendingCache && now() - trendingCache.at < 3600e3) return Promise.resolve(trendingCache.list.slice());
    if (!hasTmdb()) return Promise.resolve([]);
    return tmdb('/trending/all/week').then(function (j) {
      var l = (j.results || []).map(function (r) { return cleanResult(normResult(r)); }).filter(Boolean);
      trendingCache = { at: now(), list: l };
      return l.slice();
    }).catch(function (e) { warn('trending', e.message); var a = []; a.error = e.message; return a; });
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
      genres: genreNames(r.type, r.genreIds), overview: r.overview || '', releaseDate: r.type === 'movie' && isDate(r.releaseDate) ? r.releaseDate : '',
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
    }, function (e) { if (e && (e.status === 401 || !e.status)) throw e; warn('find', imdbId, e && e.message); return null; });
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
  var importAgain = false;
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
    var fatal = null, failed = 0;
    function worker() {
      if (fatal || !queue.length) return Promise.resolve();
      var id = queue.shift();
      return matchItem(id).catch(function (e) {
        if (e && e.status === 401) fatal = e; else { failed++; warn('match failed', id, e && e.message); }
        return false;
      }).then(function (ok) {
        if (ok !== false) importState_.done = Math.min(total, importState_.done + 1);
        emit('import', importState());
        return worker();
      });
    }
    importPromise = loadGenres().then(function () {
      return Promise.all([worker(), worker(), worker(), worker()]);
    }).then(function () {
      saveNow();
      importState_.running = false;
      if (fatal) importState_.error = 'The movie database rejected the key.';
      else if (failed) importState_.error = 'Couldn’t reach the movie database. ' + failed + (failed === 1 ? ' title still needs its' : ' titles still need their') + ' poster and details.';
      else { importMeta.total = 0; importState_.done = importState_.total; }
      saveImportMeta();
      importPromise = null;
      emit('import', importState());
      emit('change', { batch: true, import: true });
      if (failed && importAgain) setTimeout(runImport, 0); // the connection came back halfway
      importAgain = false;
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
    // one episode's length: good enough when nothing is known, but a long finale must not replace a typical length
    var le = j.last_episode_to_air && j.last_episode_to_air.runtime;
    var ne = j.next_episode_to_air && j.next_episode_to_air.runtime;
    return le || ne || null;
  }
  // Seasons that are really out: TMDB lists announced seasons too (no episodes or no date yet).
  function airedSeasonsOf(j) {
    var le = j.last_episode_to_air, t = today();
    if (le && le.season_number > 0) return le.season_number;
    return (j.seasons || []).filter(function (x) { return x.season_number > 0 && x.episode_count > 0 && (x.air_date || j.first_air_date || '9') <= t; }).length;
  }
  function lastEpOf(j) {
    var n = j.last_episode_to_air;
    return n && isDate(n.air_date) && n.season_number > 0 ? { date: n.air_date, s: n.season_number, e: n.episode_number || 0, name: '' } : null;
  }
  // The date it reaches cinemas (or streaming) in this country; TMDB's main date is often a festival premiere.
  function releaseOf(j) {
    var l = ((j.release_dates && j.release_dates.results) || []).filter(function (x) { return x.iso_3166_1 === (settingsObj.region || 'US'); })[0];
    var d = ((l && l.release_dates) || []).filter(function (x) { return x.type >= 2 && x.type <= 6 && isDate(String(x.release_date).slice(0, 10)); })
      .map(function (x) { return String(x.release_date).slice(0, 10); }).sort();
    return d[0] || (isDate(j.release_date) ? j.release_date : '');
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
    if (type === 'movie') { m.runtime = j.runtime || null; m.releaseDate = releaseOf(j); }
    else {
      m.epRuntime = epRuntimeOf(j); m.seasons = j.number_of_seasons || null; m.episodes = j.number_of_episodes || null;
      m.guessedRuntime = !(j.episode_run_time || []).some(function (n) { return n > 0; });
      m.seasonEps = seasonData(j);
      m.nextEp = nextEpOf(j); m.lastEp = lastEpOf(j); m.airedSeasons = airedSeasonsOf(j);
      m.ended = /^(ended|canceled|cancelled)$/i.test(j.status || '');
    }
    if (j['watch/providers']) m.streamIds = streamIdsOf(j['watch/providers'], settingsObj.region || 'US');
    Object.keys(m).forEach(function (k) { if (m[k] === undefined) delete m[k]; });
    if (!m.genres.length) delete m.genres;
    return m;
  }
  // Apply freshly fetched TMDB details to a library item, with the alert bookkeeping.
  // TMDB rarely gives a typical episode length any more, only the latest episode's, often a long finale.
  // So take the average of the real lengths (first 8 seasons), once per show and again when a season is added.
  var SEASONS = [1, 2, 3, 4, 5, 6, 7, 8].map(function (n) { return ',season/' + n; }).join('');
  function measure(j, m) {
    var sum = 0, n = 0, t = today();
    for (var s = 1; s <= 8; s++) ((j['season/' + s] || {}).episodes || []).forEach(function (e) { if (e.runtime > 0 && (!e.air_date || e.air_date <= t)) { sum += e.runtime; n++; } });
    if (n) { m.epRuntime = Math.round(sum / n); m.guessedRuntime = false; }
    m.rtFor = m.airedSeasons || 0;
  }
  function applyMeta(id, m) {
    var cur = items[id];
    if (!cur) return;
    if (cur.type === 'movie' && !m.runtime && cur.runtime) delete m.runtime;
    if (cur.type === 'tv' && cur.epRuntime && (!m.epRuntime || m.guessedRuntime || (cur.rtFor !== null && !('rtFor' in m)))) delete m.epRuntime;
    delete m.guessedRuntime;
    // seenSeasons: the season count known when the show was imported / marked watched or watching
    if (cur.type === 'tv' && m.airedSeasons && cur.status !== 'watchlist') {
      if (cur.seenSeasons == null) m.seenSeasons = m.airedSeasons;
      // saved by an older version that also counted announced seasons
      else if (cur.airedSeasons == null && cur.seenSeasons > m.airedSeasons && !(cur.progress && cur.progress.s > m.airedSeasons)) m.seenSeasons = m.airedSeasons;
    }
    if (m.streamIds) {
      var was = cur.streamIds;
      if (m.streamIds.length && was && !was.length) m.streamSince = now();   // became streamable since we last looked
      else if (!m.streamIds.length) m.streamSince = 0;
    }
    metaUpdate(id, m);
    // Marked watched before the season sizes were known (straight from search): note what that covered, now that they are.
    cur = items[id];
    if (cur.type === 'tv' && cur.status === 'watched' && cur.mark && cur.seasonEps.length) {
      var k = cur.watchedOn || '?';
      if (cur.fin[k] === -1) {
        var f = Object.assign({}, cur.fin); f[k] = watchedEps(cur);
        // not something the user did: just past that tap, so any later change on another device still wins
        var c = clocks(cur);
        c.watch++;
        Object.assign(cur, { fin: f, mark: Object.assign({}, cur.mark, { n: f[k] }), progress: cur.progress || endPos(cur), uAt: c, updatedAt: Math.max(cur.updatedAt, c.watch) });
        saveNow(); emitChangeSoon(); scheduleSync();
      }
    }
  }
  function applyDetailsToItem(type, tmdbId, j) {
    var it = findByTmdb(type, tmdbId);
    if (!it) return;
    applyMeta(it.id, metaFromDetails(type, j));
  }
  var enrichRun = limiter(2), enrichQueued = {};
  function needsEnrich(i) { return !i.deleted && i.tmdbId && (!i.detailsAt || (i.type === 'tv' && i.rtFor === null)); }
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
      var type = it.type, tid = it.tmdbId, ask = type === 'tv' && (it.rtFor === null || it.rtFor !== it.airedSeasons);
      return tmdb('/' + type + '/' + tid, { append_to_response: 'external_ids,watch/providers' + (type === 'movie' ? ',release_dates' : ask ? SEASONS : '') }).then(function (j) {
        var cur = items[id];
        if (cur && cur.tmdbId === tid && cur.type === type) {
          var m = metaFromDetails(type, j);
          delete m.title; delete m.overview;
          if (ask) measure(j, m);
          detailsCache.delete(ckOf(type, tid)); // the title page must not show older facts than the library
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
  // A title that was removed earlier (its rating and notes are still in the tombstone).
  function findRemoved(type, tmdbId) {
    tmdbId = Number(tmdbId);
    return all().filter(function (i) { return i.deleted && i.type === type && i.tmdbId === tmdbId; }).sort(function (a, b) { return b.updatedAt - a.updatedAt; })[0];
  }
  function add(result, status) {
    if (!result || !result.tmdbId || result.type === 'person') return undefined;
    var type = result.type === 'tv' ? 'tv' : 'movie';
    status = status || 'watchlist';
    var ex = findByTmdb(type, result.tmdbId);
    if (ex) { if (status && ex.status !== status) patch(ex.id, { status: status }); return items[ex.id]; }
    var gone = findRemoved(type, result.tmdbId);
    if (gone) {
      // back on the list with its old rating, notes and dates; "watched" now is a new watch, as for any title
      patch(gone.id, { deleted: false, addedAt: now() });
      if (gone.status === status && status === 'watched') patch(gone.id, { status: 'watchlist' }, { exact: true });
      patch(gone.id, { status: status }); enrichOne(gone.id, true); return items[gone.id]; }
    var id = type + '-' + result.tmdbId, base = id, n = 2;
    while (has(items, id)) id = base + '-' + n++; // that id belongs to an entry that was matched to another title since
    var it = blankItem(id), t = now();
    Object.assign(it, metaFromResult(Object.assign({}, result, { type: type })), { match: 'ok', status: status });
    if (status === 'watched') { it.watchedOn = today(); it.mark = { d: today(), w: '', p: null, b: 0, n: 0 }; if (type === 'tv') it.fin[today()] = -1; }
    it.base = 0;
    if (status === 'watching') { it.startedOn = today(); it.startedAt = t; }
    it.addedAt = it.updatedAt = it.metaAt = t;
    // only the status is new information: a rating or note another device already has must win over these blanks
    it.uAt = { watch: t, life: t };
    items[id] = sanitize(it);
    saveNow();
    emit('change', { id: id, item: items[id] });
    scheduleSync();
    enrichOne(id);
    return items[id];
  }
  // Returns the updated item, or undefined when that title is already in the library as another entry.
  function rematch(id, result) {
    var it = get(id);
    if (!it || !result || !result.tmdbId || result.type === 'person') return undefined;
    var dup = findByTmdb(result.type, result.tmdbId);
    if (dup && dup.id !== id) return undefined;
    var same = it.tmdbId === result.tmdbId && it.type === result.type;
    var m = metaFromResult(result);
    Object.assign(m, { match: 'ok', runtime: null, epRuntime: null, seasons: null, episodes: null, seasonEps: [], imdbId: null, detailsAt: 0,
      seenSeasons: null, streamIds: null, streamSince: 0, nextEp: null, lastEp: null, ended: false, airedSeasons: null, rtFor: null });
    if (!same) { m.progress = null; m.epLog = {}; m.fin = {}; m.base = 0; m.mark = null; }
    m.matchAt = Math.max(now(), (it.matchAt || 0) + 1);
    delete importFailed[id]; saveImportMeta();
    var r = patch(id, m, { exact: true });
    enrichOne(id);
    return r;
  }

  // ------------------------------------------------------------------ details
  var detailsCache = new Map(); // key -> {p, at}; refetched after a few hours, since an installed app can stay open for days
  var DETAILS_TTL = 6 * 3600e3;
  function ckOf(type, tmdbId) { return type + '-' + tmdbId + '-' + (settingsObj.region || 'US'); }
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
    var ck = ckOf(type, tmdbId), hit = detailsCache.get(ck);
    if (hit && now() - hit.at < DETAILS_TTL) return hit.p;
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
        epRuntime: type === 'tv' && !meta.guessedRuntime ? meta.epRuntime : null,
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
        releaseDate: (type === 'movie' ? releaseOf(j) : j.first_air_date) || '', lastAirDate: j.last_air_date || '',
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
    if (hit) p = p.catch(function (e) { if (e && e.status) throw e; return hit.p; }); // offline: older facts beat an error
    var entry = { p: p, at: now() };
    p.catch(function () { if (detailsCache.get(ck) === entry) detailsCache.delete(ck); });
    detailsCache.set(ck, entry);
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
    var p = fetchT(url).then(function (r) { if (!r.ok) throw new Error('OMDb ' + r.status); return r.json(); }).then(function (j) {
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
      Object.keys(cc).forEach(function (k) { if (now() - cc[k].t > 90 * DAY) delete cc[k]; });
      cc[imdbId] = { t: now(), v: v };
      writeJSON('reel.scores', cc);
      delete scoresMem[imdbId];
      return v ? Object.assign({}, v) : null;
    }).catch(function (e) { delete scoresMem[imdbId]; warn('scores', e && e.message); return c && c.v ? Object.assign({}, c.v) : null; }); // limit reached or offline: last known scores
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
      return tmdb('/watch/providers/' + t, { watch_region: region }).then(function (j) { return j.results || []; }, function (e) { warn('providers', t, e && e.message); return null; });
    })).then(function (r) {
      if (!r[0] && !r[1]) { provListMem = null; throw new Error('Couldn’t load the services'); }
      r = [r[0] || [], r[1] || []];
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
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function daysAway(date) { return Math.round((parseLocal(date) - parseLocal(today())) / DAY); }
  function dayLabel(date) {
    var d = Math.round((parseLocal(date) - parseLocal(today())) / DAY);
    var wd = WD[new Date(parseLocal(date)).getDay()];
    return d <= 0 ? 'today' : d === 1 ? 'tomorrow' : d < 7 ? wd : wd + ', ' + MON[+date.slice(5, 7) - 1] + ' ' + (+date.slice(8, 10));
  }
  // Kinds: season, episode (shows you follow), release and streaming (watchlist). Soonest / most recent first.
  function computeAlerts() {
    var out = [], dm = dismissedMap(), mine = settingsObj.myServices || [];
    list().forEach(function (i) {
      if (!i.tmdbId || i.stopped) return;
      var ne = i.nextEp && i.nextEp.s > 0 ? i.nextEp : null, away = ne ? daysAway(ne.date) : -1;
      if (i.type === 'tv' && i.status !== 'watchlist') {
        var have = seasonsOut(i), n = i.seenSeasons ? have - i.seenSeasons : 0;
        // a season that premieres today is announced once, by the premiere line below
        if (n > 0 && !(ne && ne.e === 1 && ne.s === have && away === 0 && n === 1)) {
          out.push({ id: 'season:' + i.id + ':' + have, kind: 'season', itemId: i.id, season: have,
            text: n > 1 ? i.title + ': ' + n + ' new seasons' : i.title + ': Season ' + have + ' is out', at: i.metaAt || i.detailsAt || 0, days: 0 });
        }
      }
      if (i.type === 'tv' && ne && away >= 0 && away <= 14 && (i.status !== 'watchlist' || ne.e === 1)) {
        var when = dayLabel(ne.date);
        out.push({ id: 'episode:' + i.id + ':' + ne.s + 'x' + ne.e, kind: 'episode', itemId: i.id, date: ne.date, s: ne.s, e: ne.e,
          text: ne.e === 1 ? i.title + ': ' + (ne.s === 1 ? 'Premieres ' : 'Season ' + ne.s + ' premieres ') + when : i.title + ': New episode ' + when, at: parseLocal(ne.date), days: away });
      }
      if (i.status !== 'watchlist') return;
      if (i.type === 'movie' && i.releaseDate) {
        var d = daysAway(i.releaseDate);
        // only if it was saved before it came out: older films need no announcement
        if (d <= 14 && d >= -21 && parseLocal(i.releaseDate) > i.addedAt - DAY) {
          out.push({ id: 'release:' + i.id + (d > 0 ? ':soon' : ''), kind: 'release', itemId: i.id, date: i.releaseDate,
            text: i.title + ': ' + (d > 0 ? 'Comes out ' + dayLabel(i.releaseDate) : 'Out now'), at: parseLocal(i.releaseDate), days: Math.max(0, d) });
        }
      }
      if (i.streamIds && i.streamIds.length) {
        var onMine = i.streamIds.filter(function (p) { return mine.indexOf(p) >= 0; });
        if (!i.streamSince && (i.type === 'tv' || !onMine.length)) return;
        var ids = onMine.length ? onMine : i.streamIds;
        var names = ids.map(providerName).filter(Boolean);
        out.push({ id: 'streaming:' + i.id + ':' + ids.join('.'), kind: 'streaming', itemId: i.id, providers: ids,
          text: names.length ? i.title + ' is streaming on ' + names.slice(0, 2).join(' & ') : i.title + ' is now streaming', at: i.streamSince || i.detailsAt || 0, days: 0 });
      }
    });
    return out.filter(function (a) { return !dm[a.id]; }).sort(function (a, b) { return a.days - b.days || b.at - a.at; });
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
    scheduleSync();
  }

  // ------------------------------------------------------------------ people
  var personCache = new Map();
  function person(id) {
    id = Number(id);
    if (!id) return Promise.reject(new Error('No person id'));
    var hit = personCache.get(id);
    if (hit && now() - hit.at < DAY) return hit.p;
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
    personCache.set(id, { p: p, at: now() });
    return p;
  }

  // ------------------------------------------------------------------ merge (sync + backup import)
  function pickF(it, fields) { var o = {}; fields.forEach(function (f) { if (it[f] !== undefined) o[f] = it[f]; }); return o; }
  // Same clock on both sides but different content: every device must choose the same one, or they'd rewrite the file forever.
  function tieWinner(L, R, fields, preferRemote) {
    if (preferRemote) return R;
    return stable(pickF(L, fields)) >= stable(pickF(R, fields)) ? L : R;
  }
  function mergeItem(L, R, preferRemoteOnTie) {
    L = sanitize(Object.assign({}, L)); R = sanitize(Object.assign({}, R));
    // last edited by the older app: its list of dates is right, its marks are stale
    [L, R].forEach(function (x) {
      if (!x.uAt || x.updatedAt <= Math.max.apply(null, [0].concat(Object.keys(x.uAt).map(function (k) { return x.uAt[k]; })))) return;
      var now_ = watchDates(x);
      Object.keys(x.rwAt).forEach(function (d) { var v = x.rwAt[d], on = now_.indexOf(d) >= 0; if (on && v < 0) x.rwAt[d] = x.updatedAt; else if (!on && v > 0) x.rwAt[d] = -x.updatedAt; });
    });
    var cl = clocks(L), cr = clocks(R), c = {}, out = {}, side = {};
    var rM = R.metaAt, lM = L.metaAt;
    // fields this version doesn't know (written by a newer one) are carried along
    Object.keys(Object.assign({}, L, R)).forEach(function (k) {
      if (!(k in L)) out[k] = clone(R[k]);
      else if (!(k in R) || stable(L[k]) === stable(R[k])) out[k] = clone(L[k]);
      else out[k] = clone((R.updatedAt > L.updatedAt ? R : L.updatedAt > R.updatedAt ? L : tieWinner(L, R, [k], preferRemoteOnTie))[k]);
    });
    GROUP_KEYS.forEach(function (g) {
      var W = cr[g] > cl[g] ? R : cl[g] > cr[g] ? L : tieWinner(L, R, GROUPS[g], preferRemoteOnTie);
      side[g] = W; c[g] = Math.max(cl[g], cr[g]);
      GROUPS[g].forEach(function (f) { out[f] = clone(W[f]); });
    });
    var O = side.watch === L ? R : L, bump = 0;
    function rwKeep(x) { var o = {}; o[x.watchedOn] = c.watch; return o; }
    // seenSeasons may be filled in by a background refresh, which has no clock of its own
    if (cl.watch === cr.watch) out.seenSeasons = (rM > lM ? R.seenSeasons || L.seenSeasons : lM > rM ? L.seenSeasons || R.seenSeasons : Math.max(L.seenSeasons || 0, R.seenSeasons || 0)) || null;
    else if (!out.seenSeasons) out.seenSeasons = O.seenSeasons;
    // A title added here as new while another device already had it (this one hadn't synced yet): keep that history.
    var W2 = side.watch;
    if (W2.uAt && W2.uAt.watch === W2.addedAt && !O.deleted && clocks(O).life < W2.addedAt && O.status !== 'watchlist') {
      if (W2.status === 'watchlist') GROUPS.watch.forEach(function (f) { out[f] = clone(O[f]); });
      else if (W2.status === 'watched' && O.watchedOn && O.watchedOn < W2.watchedOn && O.type === 'movie') (side.watch === L ? R : L).rwAt = Object.assign(rwKeep(O), O.rwAt);
      out.addedAt = O.addedAt; c.watch++; c.life++; bump = 1;
    }
    // rewatches: each date on its own, so one logged on each device both survive
    var rw = {}, dates = {}, src = side.rewatch;
    [L, R].forEach(function (x) { watchDates(x).concat(Object.keys(x.rwAt)).forEach(function (d) { dates[d] = 1; }); });
    out.rewatches = uniqDates(out.rewatches.concat(Object.keys(dates)).filter(function (d) {
      var a = L.rwAt[d] || 0, b = R.rwAt[d] || 0, v = Math.abs(b) > Math.abs(a) ? b : a;
      if (v) { rw[d] = v; return v > 0; }
      return src.rewatches.indexOf(d) >= 0 || !dates[d];
    })).filter(function (d) { return d !== out.watchedOn; });
    if (out.watchedOn && rw[out.watchedOn] < 0) out.watchedOn = out.rewatches.pop() || ''; // taken off on the other device
    if (out.watchedOn && out.rewatches.length && out.rewatches[out.rewatches.length - 1] > out.watchedOn) {
      out.rewatches = uniqDates(out.rewatches.concat(out.watchedOn)); out.watchedOn = out.rewatches.pop();
    }
    out.rwAt = rw;
    // each date brings its episodes along
    var fin = {};
    watchDates(out).concat('?').forEach(function (d) { var a = out.fin[d], b = O.fin[d], v = a === undefined || (a < 0 && b >= 0) ? b : a; if (v !== undefined && (d !== '?' || a !== undefined)) fin[d] = v; });
    out.fin = fin;
    // edited after it was deleted on the other device: the edit wins
    if (out.deleted && GROUP_KEYS.some(function (g) { return g !== 'life' && c[g] > c.life; })) out.deleted = false;
    var mL = L.matchAt || 0, mR = R.matchAt || 0;
    var metaW = mR > mL ? R : mL > mR ? L : rM > lM || (!L.tmdbId && R.tmdbId && rM >= lM) ? R : lM > rM || (!R.tmdbId && L.tmdbId) ? L : tieWinner(L, R, META_FIELDS, preferRemoteOnTie);
    META_FIELDS.forEach(function (f) { out[f] = clone(metaW[f]); });
    out.id = L.id; if (mL || mR) out.matchAt = Math.max(mL, mR);
    out.updatedAt = Math.max(L.updatedAt, R.updatedAt, bump ? Math.max(c.watch, c.life) : 0);
    out.uAt = L.uAt || R.uAt ? c : null;
    out.metaAt = Math.max(lM, rM);
    return sanitize(out);
  }
  // Merge a remote map into local items. Returns number of local items changed.
  function mergeMap(remote, preferRemoteOnTie) {
    var changed = 0;
    Object.keys(remote || {}).forEach(function (id) {
      var R = remote[id];
      if (!R || typeof R !== 'object' || id === '__proto__') return;
      R = Object.assign({}, R, { id: id });
      var L = get(id);
      var next = L ? mergeItem(L, R, preferRemoteOnTie) : sanitize(R);
      if (!L || stable(L) !== stable(next)) { items[id] = next; changed++; }
    });
    return changed + foldDuplicates();
  }
  // The same title under two ids (added on two devices, or restored from a backup): fold into one, keeping everything.
  // Both devices compute the same result, so this settles instead of bouncing back and forth.
  function foldDuplicates() {
    var by = {}, n = 0;
    list().forEach(function (i) { if (i.tmdbId && i.match === 'ok') (by[i.type + '-' + i.tmdbId] = by[i.type + '-' + i.tmdbId] || []).push(i); });
    Object.keys(by).forEach(function (k) {
      var l = by[k].sort(function (a, b) { return (/^seed-/.test(b.id) - /^seed-/.test(a.id)) || (a.id < b.id ? -1 : 1); });
      for (var x = 1; x < l.length; x++) {
        if (/^seed-/.test(l[x].id)) continue; // two rows of the original import: more likely a wrong match than a duplicate
        var K = items[l[0].id], D = l[x], t = Math.max(K.updatedAt, D.updatedAt) + 1;
        var m = mergeItem(K, Object.assign({}, D, { id: K.id }));
        if (m.status === 'watchlist' && (K.status !== 'watchlist' || D.status !== 'watchlist')) GROUPS.watch.forEach(function (f) { m[f] = clone((K.status !== 'watchlist' ? K : D)[f]); });
        if (!m.rating) m.rating = K.rating || D.rating;
        if (K.notes && D.notes && K.notes !== D.notes) m.notes = K.notes + '\n\n' + D.notes; else m.notes = K.notes || D.notes;
        m.favorite = K.favorite || D.favorite;
        if (K.status === 'watched' && D.status === 'watched' && K.watchedOn && D.watchedOn && K.watchedOn !== D.watchedOn) {
          m.watchedOn = K.watchedOn > D.watchedOn ? K.watchedOn : D.watchedOn;
          if (K.type === 'movie') { m.rewatches = m.rewatches.concat(K.watchedOn, D.watchedOn); }
        }
        m.rewatches = uniqDates(m.rewatches.concat(K.rewatches, D.rewatches)).filter(function (d) { return d !== m.watchedOn; });
        m.addedAt = Math.min(K.addedAt, D.addedAt); m.deleted = false; m.rwAt = {};
        m.updatedAt = t; m.uAt = {}; GROUP_KEYS.forEach(function (g) { m.uAt[g] = t; });
        items[K.id] = sanitize(m);
        var cd = clocks(D); cd.life = t;
        items[D.id] = sanitize(Object.assign({}, D, { deleted: true, updatedAt: t, uAt: cd }));
        n++;
      }
    });
    return n;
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
    return fetchT(GH + path, req, 30000).then(function (r) {
      if (r.status === 401) throw ghErr('Token rejected', 401);
      if (!r.ok) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          var busy = r.status === 429 || (r.status === 403 && /rate limit/i.test((j && j.message) || ''));
          var m = busy ? 'GitHub is busy, will try again soon' : r.status === 409 ? 'Another device was saving at the same moment. Try again in a minute' : r.status === 403 ? 'The sync token can’t open your library'
            : r.status >= 500 ? 'GitHub is having problems, will try again soon' : (j && j.message) || ('GitHub error ' + r.status);
          throw ghErr(m, busy ? 429 : r.status);
        });
      }
      if (r.status === 204) return null;
      return opts.raw ? r.text() : r.json();
    }, function (e) { throw ghErr('Offline, will try again', 0); });
  }
  function payload() {
    // settings carry only the user's own overrides (never config.js values)
    return {
      version: 1, app: 'reel', updatedAt: now(),
      settings: { tmdbKey: settingsObj.tmdbKey || '', omdbKey: settingsObj.omdbKey || '', region: settingsObj.region || 'US', at: settingsObj.keysAt || 0,
        myServices: settingsObj.myServices || [], svcAt: settingsObj.svcAt || 0 },
      dismissed: dismissedMap(),
      items: items,
    };
  }
  function norm(it) { return stable(Object.assign({}, it, { uAt: clocks(it) })); }
  function sameIds(a, b) { return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(function (k) { return has(b, k) && b[k] && typeof b[k] === 'object'; }); }
  // Merge a remote library document into local state (items by per-item clocks + tombstones, synced keys).
  // Returns {changed, differs (local now has something remote lacks), after (post-write hook)}.
  function applyRemote(remote) {
    remote = remote && typeof remote === 'object' ? remote : {};
    var rItems = remote.items && typeof remote.items === 'object' ? remote.items : {};
    var changed = mergeMap(rItems, false);
    // settings: adopt remote keys when local is empty, or when remote changed them more recently
    var rs = remote.settings || {}, sp = { __fromSync: true }, adopt = (Number(rs.at) || 0) > (settingsObj.keysAt || 0);
    ['tmdbKey', 'omdbKey'].forEach(function (k) {
      var v = cfgStr(rs[k]);
      if (adopt ? v !== settingsObj[k] : (v && !settingsObj[k] && !settingsObj.keysAt)) sp[k] = v;
    });
    var rSvc = Number(rs.svcAt) || 0, lSvc = settingsObj.svcAt || 0;
    if (rSvc > lSvc || (rSvc === lSvc && stable(normServices(rs.myServices)) > stable(settingsObj.myServices) && normServices(rs.myServices).length >= settingsObj.myServices.length) || (rSvc === lSvc && normServices(rs.myServices).length > settingsObj.myServices.length)) { sp.myServices = rs.myServices; sp.svcAt = Number(rs.svcAt); }
    // alerts dismissed on another device
    var dm = dismissedMap(), rd = remote.dismissed && typeof remote.dismissed === 'object' ? remote.dismissed : {}, dn = 0;
    Object.keys(rd).forEach(function (k) { var t = Number(rd[k]) || 0; if (t > (Number(dm[k]) || 0) && now() - t < 365 * DAY) { dm[k] = t; dn++; } });
    if (dn) { writeJSON('reel.dismissed', dm); setTimeout(checkAlerts, 0); }
    if (rs.region && adopt && rs.region !== settingsObj.region) sp.region = rs.region;
    if (Object.keys(sp).length > 1) { if (adopt) sp.keysAt = Number(rs.at) || 0; setSettings(sp); }
    if (changed) { saveNow(); emit('change', { batch: true, sync: true }); }
    var mine = payload();
    var rsCmp = { tmdbKey: rs.tmdbKey || '', omdbKey: rs.omdbKey || '', region: rs.region || 'US', at: Number(rs.at) || 0, myServices: rs.myServices || [], svcAt: Number(rs.svcAt) || 0 };
    var dmNew = Object.keys(dm).some(function (k) { return dm[k] > (Number(rd[k]) || 0); });
    var differs = sameIds(items, rItems) === false || Object.keys(items).some(function (id) { return norm(items[id]) !== norm(sanitize(Object.assign({}, rItems[id], { id: id }))); }) || stable(mine.settings) !== stable(rsCmp) || dmNew;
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
    return getText.then(parseDoc);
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
  // An unreadable file is never overwritten on its own: it may hold ratings this device doesn't have.
  var forceWrite = false;
  function parseDoc(t) {
    if (!t || !String(t).trim()) return null;
    try { return JSON.parse(t); } catch (e) {
      warn('sync file is not valid JSON');
      if (forceWrite) return null;
      throw ghErr('The synced copy is damaged. Your library is safe on this device.', 422);
    }
  }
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
  // opts.force: replace a damaged remote file with this device's library.
  function sync(opts) {
    if (opts && opts.force) forceWrite = true;
    if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
    if (!syncProvider()) { setSyncState({ status: 'off' }); return Promise.resolve(syncState()); }
    if (syncPromise) { syncAgain = true; return syncPromise; }
    setSyncState({ status: 'busy' });
    var run = syncProvider() === 'gist' ? doGistSync() : doRepoSync();
    syncPromise = run.then(function () {
      forceWrite = false;
      setSyncState({ status: 'idle', last: now(), error: '', code: 0 });
    }, function (e) {
      forceWrite = false;
      warn('sync', e && e.message);
      setSyncState({ status: 'error', error: e && e.status === 401 ? 'Token rejected' : e && e.status === undefined ? 'The connection was cut off, will try again' : (e && e.message) || 'Sync failed', code: (e && e.status) || 0 });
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
    return findGist(token).then(function (id) {
      setSettings({ ghToken: token, gistId: id || '' });
      return sync();
    }, function (e) {
      var msg = e.status === 401 ? 'Token rejected' : e.status === 403 || e.status === 404 ? 'Token needs the “gist” scope' : e.message;
      throw new Error(msg); // whatever was syncing before still is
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
    var s = { tmdbKey: settingsObj.tmdbKey || '', omdbKey: settingsObj.omdbKey || '', region: settingsObj.region || 'US', myServices: settingsObj.myServices || [] };
    return JSON.stringify({ app: 'reel', version: 1, exportedAt: new Date().toISOString(), settings: s, items: items }, null, 1);
  }
  // -> {map: {id: raw item}, count, settings, exportedAt}; throws a readable message for anything that isn't a library
  function parseBackup(text) {
    var data;
    try { data = typeof text === 'string' ? JSON.parse(text.replace(/^\uFEFF/, '')) : text; } catch (e) { throw new Error('That file is not valid JSON'); }
    if (!data || typeof data !== 'object') throw new Error('Not a Reel backup');
    var src = Array.isArray(data) ? data : (data.items && typeof data.items === 'object') ? data.items : data;
    var arr = Array.isArray(src) ? src : Object.keys(src).map(function (k) {
      var v = src[k]; return v && typeof v === 'object' ? Object.assign({ id: k }, v, { id: v.id || k }) : null;
    });
    var map = {}, count = 0;
    arr.forEach(function (x) {
      if (!x || typeof x !== 'object' || !(x.title || (x.q && x.q.title) || x.tmdbId)) return;
      var type = x.type === 'tv' ? 'tv' : 'movie';
      var id = String(x.id || (x.tmdbId ? type + '-' + x.tmdbId : 'imp-' + strHash(type + ':' + (x.title || '') + ':' + (x.year || ''))));
      if (id === '__proto__') return;
      map[id] = Object.assign({}, x, { id: id });
      count++;
    });
    if (!count) throw new Error('No titles found in that file');
    return { map: map, count: count, settings: data.settings && typeof data.settings === 'object' ? data.settings : {}, exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : '' };
  }
  // What a restore would do: {total, missing (not here), removed (you deleted them since), changed (different here), exportedAt}
  function previewBackup(text) {
    var b = parseBackup(text), p = { total: 0, missing: 0, removed: 0, changed: 0, exportedAt: b.exportedAt };
    Object.keys(b.map).forEach(function (id) {
      var R = sanitize(Object.assign({}, b.map[id])), L = get(id) || findByTmdb(R.type, R.tmdbId);
      if (R.deleted) return;
      p.total++;
      if (!L || (L.deleted && L.undone)) p.missing++;
      else if (L.deleted) p.removed++;
      else if (['status', 'rating', 'notes', 'watchedOn', 'rewatches', 'startedOn', 'progress', 'favorite', 'stopped', 'type', 'tmdbId'].some(function (f) { return stable(L[f]) !== stable(R[f]); })) p.changed++;
    });
    return p;
  }
  // mode 'merge' (default): add what's missing, newer edits win. mode 'replace': titles in the backup go back to how they were in it.
  function importJSON(text, mode) {
    var b = parseBackup(text), map = b.map, t = now(), replace = mode === 'replace', before = clone(items);
    Object.keys(map).forEach(function (id) {
      var R = map[id], L = get(id);
      if (replace) {
        R = sanitize(Object.assign({}, R));
        if (R.deleted) return;
        var twin = !L || L.deleted ? findByTmdb(R.type, R.tmdbId) : null;
        L = twin || L;
        var next = L ? Object.assign({}, L) : R;
        USER_FIELDS.forEach(function (f) { next[f] = clone(R[f]); });
        var other = L && (R.tmdbId !== L.tmdbId || R.type !== L.type);
        if (L && R.tmdbId && (other || R.metaAt >= L.metaAt)) META_FIELDS.forEach(function (f) { next[f] = clone(R[f]); });
        if (other) { next.matchAt = next.metaAt = t; }
        next.deleted = false; next.uAt = {}; next.rwAt = {};
        next.updatedAt = Math.max(t, ((L && L.updatedAt) || 0) + 1);
        // dates that are here but not in the backup must not come back from another device
        (L ? watchDates(L) : []).forEach(function (d) { if (watchDates(next).indexOf(d) < 0) next.rwAt[d] = -next.updatedAt; });
        watchDates(next).forEach(function (d) { next.rwAt[d] = next.updatedAt; });
        GROUP_KEYS.forEach(function (g) { next.uAt[g] = next.updatedAt; });
        items[next.id] = sanitize(next);
        return;
      }
      if (R.deleted) return; // filling in what's missing never removes anything
      if (!L || (L.deleted && L.undone)) {
        items[id] = sanitize(Object.assign({ updatedAt: t }, R, L ? { updatedAt: Math.max(t, L.updatedAt + 1), uAt: null } : {})); return;
      }
      var m = mergeItem(L, R, true);
      var touched = GROUP_KEYS.filter(function (g) { return GROUPS[g].some(function (f) { return stable(L[f]) !== stable(m[f]); }); });
      if (touched.length) { // explicit import: make it win on other devices too
        m.updatedAt = Math.max(t, (L.updatedAt || 0) + 1);
        m.uAt = clocks(m.uAt ? Object.assign({}, m, { updatedAt: 0 }) : L);
        touched.forEach(function (g) { m.uAt[g] = m.updatedAt; });
      }
      items[id] = m;
    });
    foldDuplicates();
    var s = b.settings, sp = {};
    if (s.tmdbKey && !settingsObj.tmdbKey) sp.tmdbKey = String(s.tmdbKey);
    if (s.omdbKey && !settingsObj.omdbKey) sp.omdbKey = String(s.omdbKey);
    if (/^[A-Z]{2}$/.test(s.region || '') && !settingsObj.keysAt) sp.region = s.region;
    if (Array.isArray(s.myServices) && s.myServices.length && !settingsObj.myServices.length) sp.myServices = s.myServices;
    lsSet('reel.seeded', '1');
    if (storageProblem_ === 'corrupt') setStorageProblem('');
    saveNow();
    if (Object.keys(sp).length) setSettings(sp);
    emit('change', { batch: true, importJSON: true });
    scheduleSync();
    if (hasTmdb()) setTimeout(function () { runImport(); }, 0);
    return Object.keys(items).filter(function (id) { return !before[id] || stable(before[id]) !== stable(items[id]); }).length;
  }
  // For the Undo after a restore.
  function libraryCopy() { return clone(items); }
  // Takes the restore back: before/after = the library around it. Whatever changed since (sync, edits) is left alone.
  function putLibrary(before, after) {
    var t = now();
    Object.keys(after).forEach(function (id) {
      var was = has(before, id) ? before[id] : null, cur = get(id);
      if (!cur || (was && stable(was) === stable(after[id]))) return;
      var same = cur.updatedAt === after[id].updatedAt;
      if (!same) return;
      var o = Object.assign({}, was || cur);
      o.updatedAt = Math.max(t, (cur.updatedAt || 0) + 1);
      if (!was) { o.deleted = true; o.undone = true; }
      if (was && was.tmdbId !== cur.tmdbId) o.matchAt = o.metaAt = o.updatedAt;
      o.uAt = {}; GROUP_KEYS.forEach(function (g) { o.uAt[g] = o.updatedAt; });
      o.rwAt = {}; watchDates(cur).forEach(function (d) { if (watchDates(o).indexOf(d) < 0) o.rwAt[d] = -o.updatedAt; });
      watchDates(o).forEach(function (d) { o.rwAt[d] = o.updatedAt; });
      items[id] = sanitize(o);
    });
    saveNow(); emit('change', { batch: true }); scheduleSync();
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
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {}); } catch (e) { /* ignore */ }
  setTimeout(checkAlerts, 50);
  setInterval(function () { try { if (document.visibilityState === 'visible') refreshAlerts(); } catch (e) { /* ignore */ } }, 3600e3);
  // Periodic pull while the app is open and visible (heals any write another device raced over).
  setInterval(function () {
    try { if (syncProvider() && document.visibilityState === 'visible' && !syncPromise && now() - (syncState_.last || 0) > 55e3) sync(); } catch (e) { /* ignore */ }
  }, 60e3);
  try {
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') { if (syncProvider()) sync(); if (importState_.error) runImport(); else refreshAlerts(); checkAlerts(); }
      else { saveNow(); if (syncTimer) sync(); } // leaving the app: send what's waiting now, there may be no "later"
    });
    window.addEventListener('pagehide', saveNow);
    window.addEventListener('online', function () { if (syncProvider()) sync(); if (importPromise) importAgain = true; else if (importState_.error) runImport(); else refreshAlerts(); });
    window.addEventListener('storage', function (e) { // another tab changed the library
      if (e.key === 'reel.items' && e.newValue) {
        try { var m = JSON.parse(e.newValue); if (mergeMap(m, false)) emitChangeSoon(); } catch (x) { /* ignore */ }
      }
      if (e.key === 'reel.settings' && e.newValue) {
        try {
          var s = JSON.parse(e.newValue), was = stable(settingsObj);
          settingsObj = Object.assign({}, DEFAULT_SETTINGS, s); settingsObj.myServices = normServices(settingsObj.myServices);
          if (stable(settingsObj) !== was) emit('change', { batch: true });
        } catch (x2) { /* ignore */ }
      }
      if (e.key === 'reel.dismissed') { dismissed = null; checkAlerts(); }
    });
  } catch (e) { /* non-browser */ }

  window.Data = {
    items: list, get: get, all: all,
    patch: patch, remove: remove, undelete: undelete, snapshot: snapshot, restore: restore, startOver: startOver,
    findByTmdb: findByTmdb, findRemoved: findRemoved, add: add, rematch: rematch, tv: tv, watchedEps: watchedEps, epsByYear: epsByYear, watchDates: watchDates,
    on: on,
    settings: settings, setSettings: setSettings, hasTmdb: hasTmdb, configInfo: configInfo,
    img: img, search: search, trending: trending, details: details, scores: scores,
    runImport: runImport, importState: importState,
    ghConnect: ghConnect, ghDisconnect: ghDisconnect, sync: sync, syncState: syncState,
    exportJSON: exportJSON, importJSON: importJSON, previewBackup: previewBackup, libraryCopy: libraryCopy, putLibrary: putLibrary,
    storageProblem: function () { return storageProblem_; }, setupLinkProblem: function () { return linkProblem; }, connectToken: connectToken,
    alerts: alerts, dismissAlert: dismissAlert, refreshAlerts: refreshAlerts, providerList: providerList, providerName: providerName, person: person,
    today: today, genreNames: genreNames, _titleKey: titleKey, setDeviceSyncToken: setDeviceSyncToken,
  };
})();
