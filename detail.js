/* Reel — detail view (window.Detail). See CONTRACT.md. */
(function () {
  'use strict';
  // An installed copy can mix this file with an older ui-kit.js while it updates.
  if (!UI.leaveSheet) UI.leaveSheet = UI.closeSheet;
  if (!UI.fmtRuntime) UI.fmtRuntime = function (m) { return m ? Math.floor(m / 60) + 'h ' + m % 60 + 'm' : ''; };

  var STAR_PATH = 'M12 2.6l2.93 5.94 6.55.95-4.74 4.62 1.12 6.53L12 17.56l-5.86 3.08 1.12-6.53-4.74-4.62 6.55-.95z';
  var ICON = {
    watchlist: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z"/></svg>',
    watching: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v16l13-8z"/></svg>',
    watched: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 12 5 5L20 6"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
    heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 7.9 3.6 4.5 7 4.5c2 0 3.6 1.1 5 3 1.4-1.9 3-3 5-3 3.4 0 5.6 3.4 4.3 6.8-1.8 4.6-9.3 9.2-9.3 9.2z"/></svg>',
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>',
    ext: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
    next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5v14l9-7zM17 5v14"/></svg>',
    search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
    info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8h.01M11 12h1v5h1"/></svg>'
  };
  var STATUS_LABEL = { watchlist: 'Watchlist', watching: 'Watching', watched: 'Watched' };
  var PROV_ROWS = [['flatrate', 'Stream'], ['free', 'Free'], ['ads', 'Ads'], ['rent', 'Rent'], ['buy', 'Buy']];

  // ---------- state ----------
  var S = null;          // current view state
  var hist = [];         // back stack of refs (id string or result object)
  var panel = null;
  var listening = false;
  var notesTimer = null;
  var dragging = false;

  // ---------- helpers ----------
  function esc(s) { return (window.UI && UI.esc) ? UI.esc(s == null ? '' : String(s)) : String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function img(p, size) { return (p && window.Data && Data.img) ? Data.img(p, size) : ''; }
  function today() {
    if (window.UI && UI.today) return UI.today();
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function fmtDate(s) {
    if (!s) return '';
    if (window.UI && UI.fmtDate) return UI.fmtDate(s);
    var p = s.split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function toast(msg, opts) { if (window.UI && UI.toast) UI.toast(msg, opts || {}); }
  function hasTmdb() { return !!(window.Data && (typeof Data.hasTmdb !== 'function' || Data.hasTmdb())); }
  function fmtRuntime(m) { return UI.fmtRuntime(m); }
  function $id(id) { return document.getElementById(id); }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function q(sel) { return panel ? panel.querySelector(sel) : null; }
  function alive() { return !!(panel && panel.isConnected && S); }

  function item() { return S && S.id ? (Data.get(S.id) || null) : null; }
  function live() { var it = item(); return it && !it.deleted ? it : null; }
  // merged field: details > item > result
  function f(name) {
    var d = S.details, it = item(), r = S.result;
    var v = d && d[name];
    if (v != null && !(Array.isArray(v) && !v.length) && v !== '') return v;
    v = it && it[name];
    if (v != null && !(Array.isArray(v) && !v.length) && v !== '') return v;
    return r ? r[name] : undefined;
  }
  function baseObj() { return live() || S.result || {}; }
  function typeOf() { return f('type') || 'movie'; }
  function tmdbOf() { return f('tmdbId'); }

  // A removed library entry as a "not in your library" page.
  function asResult(it) {
    return { key: it.type + '-' + it.tmdbId, tmdbId: it.tmdbId, type: it.type, title: it.title, year: it.year, poster: it.poster, backdrop: it.backdrop, overview: it.overview, releaseDate: it.releaseDate };
  }

  // ---------- open / navigation ----------
  function resolve(ref) {
    if (ref && typeof ref === 'object') {
      var ex = ref.tmdbId != null && Data.findByTmdb ? Data.findByTmdb(ref.type, ref.tmdbId) : null;
      if (ex && !ex.deleted) return { id: ex.id, result: null };
      return { id: null, result: ref };
    }
    var it = Data.get(ref);
    if (it && !it.deleted) return { id: it.id, result: null };
    if (it && it.tmdbId != null) { // removed since (an undone add, say): its page still works
      var other = Data.findByTmdb(it.type, it.tmdbId);
      return other ? { id: other.id, result: null } : { id: null, result: asResult(it) };
    }
    return null;
  }

  // ---------- shared sheet host + history (Detail <-> Person) ----------
  // hist entries: {kind:'detail', ref, scrollTop} | {kind:'person', id, scrollTop}
  function panelAlive() { return !!(panel && panel.isConnected); }
  // Returns the sheet panel for a view. reuse=true keeps the current panel (in-sheet navigation).
  function host(className, reuse, onBack) {
    var label = className === 'person' ? 'Person' : 'Title details';
    if (!(reuse && panelAlive())) {
      hist = [];
      panel = null;
      var p = UI.openSheet('<div class="dwrap"></div>', { className: className, onClose: onClose, onBack: onBack, label: label });
      panel = p || null;
      hist = [];
    } else {
      panel.className = 'panel ' + className;
      panel.innerHTML = '<div class="dwrap"></div>';
    }
    $id('sheet').setAttribute('aria-label', label);
    return panel;
  }
  // where we are on this page, for Back
  function here() { return { kind: 'detail', ref: refOf(), scrollTop: panel ? panel.scrollTop : 0, rows: rowScroll() }; }
  function rowScroll() { var c = q('.cast'), x = q('.recs'); return [c ? c.scrollLeft : 0, x ? x.scrollLeft : 0]; }
  function scrollRows(v) { var c = q('.cast'), x = q('.recs'); if (v && c && v[0]) c.scrollLeft = v[0]; if (v && x && v[1]) x.scrollLeft = v[1]; }
  function pushHist(entry) { hist.push(entry); }
  function leaveDetail() {
    if (!S) return;
    flushDates(); flushNotes();
    hist.push(here());
    S = null;
  }

  function open(ref, opts) {
    opts = opts || {};
    if (!window.Data) return;
    var r = resolve(ref);
    if (!r) { toast('That title is no longer in your library'); return; }
    flushDates(); flushNotes();
    var reuse = !!opts.nav && panelAlive();
    S = null;
    if (!host('detail', reuse, opts.onBack)) return;
    S = {
      id: r.id, result: r.result, details: null, dState: 'idle',
      scores: null, sState: 'idle', scoresFor: null, token: {}, matchOpen: false, trailerOn: false, scrollTop: 0, progOpen: false, wantScroll: opts.scrollTop || 0, wantRows: opts.rows, notesBase: '', rwDraft: '', day: today()
    };
    if (window.Person && Person._detach) Person._detach();
    listen();
    render();
    panel.scrollTop = opts.scrollTop || 0;
    loadDetails();
    if (!reuse) { panel.setAttribute('tabindex', '-1'); try { panel.focus({ preventScroll: true }); } catch (e) { } }
    else { var bb = q('[data-act="back"]') || q('[data-act="close"]'); if (bb && opts.focusBack) { try { bb.focus({ preventScroll: true }); } catch (e2) { } } }
  }

  function refOf() { return S.id || S.result; }

  function goRec(result) {
    hist.push(here());
    open(result, { nav: true });
  }
  function goPerson(id) {
    if (id == null || !window.Person || typeof Person.open !== 'function') return;
    leaveDetail();
    Person.open(id, { nav: true });
  }
  function goBack() {
    var h = hist.pop();
    if (!h) return;
    if (h.kind === 'person') {
      if (window.Person && Person.open) { S = null; Person.open(h.id, { nav: true, scrollTop: h.scrollTop, view: h.view }); }
      else goBack();
      return;
    }
    var r = resolve(h.ref);
    if (!r && typeof h.ref === 'string') return goBack();
    open(h.ref, { nav: true, scrollTop: h.scrollTop, rows: h.rows });
  }

  function onClose() {
    flushDates(); flushNotes();
    hist = [];
    S = null;
    panel = null;
    if (window.Person && Person._detach) Person._detach();
  }
  function close() { UI.leaveSheet(); }

  // ---------- data loading ----------
  var FRESH = 6 * 3600e3;
  // quiet: refresh what's already on screen without showing the loading placeholders
  function loadDetails(quiet) {
    var type = typeOf(), id = tmdbOf(), tok = S.token;
    if (id == null || !hasTmdb() || typeof Data.details !== 'function') {
      S.dState = 'none';
      paintAsync();
      loadScores();
      return;
    }
    if (!quiet) { S.dState = 'loading'; paintAsync(); loadScores(); }
    Promise.resolve().then(function () { return Data.details(type, id); }).then(function (d) {
      if (!S || S.token !== tok) return;
      if (quiet && !d) return;
      S.details = d || null;
      S.dState = d ? 'ok' : 'error';
      S.loadedAt = Date.now();
      paintHead();
      if (!(quiet && S.trailerOn)) paintAsync();
      paintFooter();
      if (S.wantScroll && panel) { panel.scrollTop = S.wantScroll; }
      if (S.wantRows) scrollRows(S.wantRows);
      S.wantScroll = 0; S.wantRows = null;
      loadScores();
    }, function () {
      if (!S || S.token !== tok || quiet) return;
      S.dState = navigator.onLine === false ? 'offline' : 'error';
      paintAsync();
      loadScores();
      paintScores();
    });
  }
  function retry() { S.token = {}; S.scoresFor = null; S.scores = null; S.sState = 'idle'; loadDetails(); }

  function loadScores() {
    var imdb = f('imdbId'), tok = S.token;
    if (!imdb || typeof Data.scores !== 'function') {
      if (S.dState !== 'loading') { S.sState = 'none'; paintScores(); }
      return;
    }
    if (S.scoresFor === imdb) return;
    S.scoresFor = imdb; S.sState = 'loading'; paintScores();
    Promise.resolve().then(function () { return Data.scores(imdb); }).then(function (sc) {
      if (!S || S.token !== tok) return;
      S.scores = sc || null; S.sState = 'ok'; paintScores();
    }, function () {
      if (!S || S.token !== tok) return;
      S.scores = null; S.sState = 'ok'; paintScores();
    });
  }

  // ---------- render ----------
  function render() {
    var wrap = q('.dwrap') || panel;
    wrap.innerHTML =
      '<div class="sbar"><button class="close" type="button" aria-label="Close" data-act="close">' + ICON.close + '</button>' +
      (hist.length ? '<button class="close back" type="button" aria-label="Back" data-act="back">' + ICON.back + '</button>' : '') + '</div>' +
      '<div class="hero" id="dHero"><div class="hero-img"></div></div>' +
      '<div class="head" id="dHead"></div>' +
      '<div class="body">' +
        '<div id="dNotice"></div>' +
        '<div id="dStatus"></div>' +
        '<div id="dMine" class="d-mine-grid"></div>' +
        '<div id="dNotes"></div>' +
        '<div id="dAsync"></div>' +
        '<div id="dFooter"></div>' +
      '</div>';
    paintHead();
    paintMine();
    paintNotes(true);
    paintAsync();
    paintFooter(true);
  }

  function paintHead() {
    if (!alive()) return;
    var hero = q('#dHero .hero-img'), head = q('#dHead');
    var bd = f('backdrop'), ps = f('poster');
    var heroEl = q('#dHero');
    if (bd) { hero.style.backgroundImage = 'url("' + img(bd, 'w1280') + '")'; heroEl.classList.remove('noart', 'blurart'); }
    else if (ps) { hero.style.backgroundImage = 'url("' + img(ps, 'w780') + '")'; heroEl.classList.add('blurart'); }
    else { hero.style.backgroundImage = ''; heroEl.classList.add('noart'); }

    var type = typeOf(), facts = [];
    var year = f('year');
    if (year) facts.push(esc(year));
    facts.push(type === 'tv' ? 'TV' : 'Film');
    if (type === 'tv') {
      var se = f('seasons'), ep = f('episodes');
      var bits = [];
      if (se) bits.push(plural(se, 'season'));
      if (ep) bits.push(plural(+ep, 'ep'));
      if (bits.length) facts.push(bits.join(' · '));
    } else {
      var rt = f('runtime');
      if (rt) facts.push(fmtRuntime(rt));
    }
    var g = f('genres');
    if (Array.isArray(g) && g.length) facts.push(esc(g.slice(0, 3).join(', ')));
    var cert = S.details && S.details.certification;
    if (cert) facts.push('<span class="cert">' + esc(cert) + '</span>');

    var it = live();
    var obj = it || S.result || { title: f('title'), type: type };
    var posterHTML = (window.UI && UI.posterHTML) ? UI.posterHTML(Object.assign({}, obj, { poster: ps || obj.poster }), 'w342') : '<div class="poster"></div>';
    var mine = it && it.rating ? '<span class="d-myrating" title="Your rating">★ ' + esc(it.rating) + '</span>' : '';
    var was = q('.d-poster img.ok'), wasSrc = was && was.getAttribute('src');
    head.innerHTML =
      '<div class="d-poster">' + posterHTML + '</div>' +
      '<div class="d-titles">' +
        (it ? '<span class="d-state s-' + esc(it.status) + '">' + esc(STATUS_LABEL[it.status] || '') + (it.favorite ? ' <i class="d-heart" aria-label="Favorite">♥</i>' : '') + '</span>' : '') +
        '<h2>' + esc(f('title') || 'Untitled') + '</h2>' +
        '<div class="facts">' + facts.join(' <span class="dot">·</span> ') + mine + '</div>' +
        nextEpHTML() +
        '<div class="scores" id="dScores"></div>' +
      '</div>';
    var im = q('.d-poster img'); if (im && im.getAttribute('src') === wasSrc) im.classList.add('ok'); // already on screen: don't fade it in again
    paintScores();
  }

  function paintScores() {
    if (!alive()) return;
    var box = q('#dScores');
    if (!box) return;
    var out = [], imdb = f('imdbId'), sc = S.scores, title = f('title') || '';
    var imdbUrl = imdb ? 'https://www.imdb.com/title/' + encodeURIComponent(imdb) + '/' : '';
    var rtUrl = 'https://www.rottentomatoes.com/search?search=' + encodeURIComponent(title);
    if (sc && sc.imdb && sc.imdb !== 'N/A') {
      out.push('<a class="score" href="' + esc(imdbUrl) + '" target="_blank" rel="noopener" title="IMDb rating' + (sc.imdbVotes ? ' · ' + esc(sc.imdbVotes) + ' votes' : '') + '"><b class="imdb">IMDb</b>' + esc(sc.imdb) + (sc.imdbVotes ? ' <small>' + esc(shortVotes(sc.imdbVotes)) + '</small>' : '') + '</a>');
    }
    if (sc && sc.rt && sc.rt !== 'N/A') {
      var pct = parseInt(sc.rt, 10);
      var fresh = !(pct < 60);
      out.push('<a class="score" href="' + esc(rtUrl) + '" target="_blank" rel="noopener" title="Rotten Tomatoes Tomatometer"><b class="tomb ' + (fresh ? 'rt fresh' : 'rta rotten') + '">' + tomato(fresh) + '</b>' + esc(sc.rt) + '</a>');
    }
    if (sc && sc.mc && sc.mc !== 'N/A') {
      out.push('<a class="score" href="' + esc(imdbUrl ? imdbUrl + 'criticreviews' : rtUrl) + '" target="_blank" rel="noopener" title="Metacritic Metascore"><b class="mc">MC</b>' + esc(sc.mc) + '</a>');
    }
    var va = f('voteAverage');
    if (va && +va > 0) {
      var tm = tmdbOf();
      var href = tm != null ? 'https://www.themoviedb.org/' + typeOf() + '/' + encodeURIComponent(tm) : imdbUrl;
      out.push('<a class="score" href="' + esc(href) + '" target="_blank" rel="noopener" title="TMDB user score"><b class="tm">TMDB</b>' + (Math.round(+va * 10) / 10).toFixed(1) + '</a>');
    }
    if (S.sState === 'loading' || (S.dState === 'loading' && !out.length)) {
      out.push('<span class="score sk-score skeleton" aria-hidden="true"></span><span class="score sk-score skeleton" aria-hidden="true"></span>');
    }
    box.innerHTML = out.join('');
    box.hidden = !out.length;
  }
  function nextEpHTML() {
    var when, rel = f('releaseDate');
    if (typeOf() !== 'tv') {
      if (!rel || rel <= today()) return '';
      return '<div class="d-nextep"><i aria-hidden="true"></i>Comes out <span>' + esc(airDate(rel)) + '</span></div>';
    }
    var it = live(), ne = (S.details && S.details.nextEpisode) || (it && it.nextEp);
    if (!ne || (ne.s == null && ne.e == null && !ne.date) || (ne.date && ne.date < today())) return '';
    var code = ne.s === 0 ? 'Special' : (ne.s != null ? 'S' + ne.s : '') + (ne.e != null ? ' E' + ne.e : '');
    when = airDate(ne.date);
    return '<div class="d-nextep" title="' + esc(ne.name ? 'Next episode: ' + ne.name : 'Next episode') + '"><i aria-hidden="true"></i>' + (ne.s === 1 && ne.e === 1 ? 'Premieres' : 'Next episode' + (code ? ': <b>' + esc(code) + '</b>' : '')) + (when ? ' \u00b7 <span>' + esc(when) + '</span>' : '') + '</div>';
  }
  function airDate(s) {
    if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
    var t = today();
    if (s === t) return 'Today';
    var p = s.split('-'), dt = new Date(+p[0], +p[1] - 1, +p[2]);
    var tp = t.split('-'), td = new Date(+tp[0], +tp[1] - 1, +tp[2]);
    var days = Math.round((dt - td) / 86400000);
    if (days === 1) return 'Tomorrow';
    var o = { weekday: 'short', month: 'short', day: 'numeric' };
    if (dt.getFullYear() !== td.getFullYear()) o.year = 'numeric';
    try { return dt.toLocaleDateString('en-US', o); } catch (e) { return s; }
  }

  function shortVotes(v) {
    var n = parseInt(String(v).replace(/[^0-9]/g, ''), 10);
    if (!n) return v;
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
    if (n >= 1e3) return Math.round(n / 1e3) + 'K';
    return String(n);
  }
  function tomato(fresh) {
    return fresh
      ? '<svg viewBox="0 0 24 24" aria-label="Fresh" class="tom"><circle cx="12" cy="13.5" r="7.5"/><path d="M9 5.5c1.5.8 2.4.9 3 .2.6.7 1.5.6 3-.2-.5 1.6-1.6 2.3-3 2.3S9.5 7.1 9 5.5z"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-label="Rotten" class="tom"><path d="M5 12c1-4 4-1 5-4s3 0 4 1 4-1 5 3-2 3-1 5-3 4-6 3-4 2-6 0-3-2-1-8z"/></svg>';
  }

  function itemAlerts() {
    var it = live();
    return it ? Data.alerts().filter(function (a) { return a.itemId === it.id; }) : [];
  }
  var ALERT_LABEL = { streaming: 'Now streaming', episode: 'New episode', season: 'New season', release: 'Release' };
  function paintNotice() {
    var box = q('#dNotice'), it = live();
    if (!box) return;
    var html = '';
    itemAlerts().forEach(function (a) {
      html += '<div class="d-alert k-' + esc(a.kind) + '" role="status"><span class="d-apill">' + (ALERT_LABEL[a.kind] || 'New') + '</span><span class="d-atxt">' + esc(UI.alertText(a, it.title)) + '</span>' +
        '<button type="button" class="d-ax" data-act="dismissAlert" data-k="' + esc(a.id) + '" aria-label="Dismiss">' + ICON.close + '</button></div>';
    });
    if (it && (it.match === 'review' || it.match === 'none')) {
      var guessed = it.tmdbId != null;
      html += '<div class="d-notice">' + ICON.info + '<span>' + (guessed ? 'We guessed this match. Is it the right title?' : 'We haven\u2019t matched this title yet.') + '</span>' +
        (guessed ? '<button type="button" class="link" data-act="matchok">Looks right</button>' : '') +
        '<button type="button" class="link" data-act="match" data-f="nmatch">Change match</button></div>';
    }
    if (box._h !== html) { box.innerHTML = html; box._h = html; }
  }

  function paintStatus() {
    var box = q('#dStatus'), it = live(), st = it ? it.status : '';
    if (!box) return;
    var sh = '<div class="status" role="group" aria-label="Status">' + ['watchlist', 'watching', 'watched'].map(function (k) {
      return '<button type="button" data-status="' + k + '" data-f="st-' + k + '" aria-pressed="' + (st === k) + '">' + ICON[k] + '<span>' + STATUS_LABEL[k] + '</span></button>';
    }).join('') + '</div>' +
      (it ? '' : '<p class="d-hint">Not in your library yet. Pick a list to add it, then rate it and log when you watched.</p>');
    if (box._h !== sh) { box.innerHTML = sh; box._h = sh; }
  }

  function starsHTML(v) {
    var s = '';
    for (var n = 1; n <= 5; n++) {
      var fill = v >= n ? 100 : (v >= n - 0.5 ? 50 : 0);
      s += '<span class="star" data-n="' + n + '">' +
        '<svg class="bg" viewBox="0 0 24 24" aria-hidden="true"><path d="' + STAR_PATH + '"/></svg>' +
        '<svg class="fg" viewBox="0 0 24 24" aria-hidden="true" style="clip-path:inset(0 ' + (100 - fill) + '% 0 0)"><path d="' + STAR_PATH + '"/></svg>' +
        '</span>';
    }
    return s;
  }
  function rateValHTML(v) {
    return v ? esc(v % 1 ? v.toFixed(1) : String(v)) + '<small>/5</small>' : '<small class="d-unrated">Not rated</small>';
  }

  function dateBox(id, label, value, act) {
    return '<h3><label for="' + id + '">' + label + '</label></h3>' +
      '<div class="date-row"><input type="date" id="' + id + '" data-f="' + id + '" min="1900-01-01" max="' + today() + '" value="' + esc(value || '') + '">' +
      '<button type="button" class="btn" data-act="' + act + '" data-f="' + act + '">Today</button></div>';
  }
  function editingDate() { return !!q('input[type=date]:focus-within'); }
  function paintMine() {
    if (!alive()) return;
    if (dateBase && !editingDate()) flushDates(); // a date typed a moment ago, not saved yet
    var focusKey = focusedKey();
    paintNotice();
    paintStatus();
    var box = q('#dMine'), it = live();
    if (!box) return;
    if (!it) { box.innerHTML = box._h = ''; restoreFocus(focusKey); return; }
    if (editingDate()) { S.mineStale = true; return; } // redrawing now would throw away a half-typed date
    S.mineStale = false; S.shownOn = it.watchedOn;
    var v = it.rating || 0;
    var html = '';
    html += '<section class="box d-rate"><div class="d-boxhead"><h3>Your rating</h3>' +
      '<button type="button" class="fav-btn" id="favBtn" data-act="fav" data-f="fav" aria-pressed="' + !!it.favorite + '" aria-label="Favorite">' + ICON.heart + '<span>Favorite</span></button></div>' +
      '<div class="rate-row">' +
        '<div class="stars" role="slider" tabindex="0" data-f="stars" aria-label="Your rating" aria-valuemin="0" aria-valuemax="5" aria-valuenow="' + v + '" aria-valuetext="' + (v ? v + ' out of 5 stars' : 'Not rated') + '">' + starsHTML(v) + '</div>' +
        '<span class="rate-val" aria-hidden="true">' + rateValHTML(v) + '</span>' +
        (v ? '<button type="button" class="clear" data-act="clear" data-f="clear">Clear</button>' : '') +
      '</div></section>';

    // dates
    var watches = (it.status === 'watched' ? it.rewatches || [] : Data.watchDates(it)).slice().sort().reverse();
    var earlier = watches.length ? '<ul class="diary" aria-label="Earlier watches">' + watches.map(function (d) {
      return '<li><span>' + esc(fmtDate(d)) + '</span><button type="button" data-act="rmrewatch" data-date="' + esc(d) + '" aria-label="Remove the watch on ' + esc(fmtDate(d)) + '">Remove</button></li>';
    }).join('') + '</ul>' : '';
    if (it.status === 'watched') {
      html += '<section class="box d-dates">' + dateBox('watchedOn', watches.length ? 'Last watched' : 'Date watched', it.watchedOn, 'today') +
        (it.watchedOn
          ? '<div class="d-rewatch"><div class="d-rwhead"><span class="label">Watched it again?</span>' +
            '<span class="d-rwadd"><input type="date" id="rewatchOn" data-f="rewatchOn" aria-label="Rewatch date" min="1900-01-01" max="' + today() + '" value="' + esc(S.rwDraft || today()) + '"><button type="button" class="btn ghost" data-act="rewatch" data-f="rewatch">+ Log a rewatch</button></span></div>'
          : '<p class="d-sub">No date yet. Add it if you remember.</p>' + (watches.length ? '<div class="d-rewatch">' : '')) +
        (watches.length ? '<div class="d-rwhead d-earlier"><span class="label">Earlier watches <em>' + watches.length + '</em></span></div>' + earlier : '') +
        (it.watchedOn || watches.length ? '</div>' : '') + '</section>';
    } else if (it.status === 'watching') {
      html += '<section class="box d-dates">' + dateBox('startedOn', 'Started watching', it.startedOn, 'todayStart') +
        (watches.length ? '<div class="d-rewatch"><div class="d-rwhead"><span class="label">Earlier watches <em>' + watches.length + '</em></span></div>' + earlier + '</div>' : '') + '</section>';
    }

    // tv progress
    if (it.status === 'watching' && it.type === 'tv') html += progressHTML(it);

    if (box._h !== html) { box.innerHTML = html; box._h = html; } else showRating(v);
    restoreFocus(focusKey);
  }

  function option(v, label, sel) { return '<option value="' + v + '"' + (sel ? ' selected' : '') + '>' + label + '</option>'; }
  function progressHTML(it) {
    var info = Data.tv(it), p = it.progress, se = it.seasonEps || [], open = !!S.progOpen;
    var s = p ? p.s : 1, e = p ? p.e : 0, inS = se[s - 1], nx = info.next, total = info.total || it.episodes || 0;
    var pct = info.known && p ? (info.done >= total ? 100 : Math.min(99, Math.round(info.done / total * 100))) : 0;
    var btn = it.stopped ? '<button type="button" class="d-plus" data-act="resume" data-f="nextep">Resume</button>'
      : nx ? '<button type="button" class="d-plus" data-act="nextep" data-f="nextep" title="Mark S' + nx.s + ' E' + nx.e + ' watched" aria-label="Mark season ' + nx.s + ' episode ' + nx.e + ' watched">+1 ep</button>'
      : info.canFinish ? '<button type="button" class="d-plus fin" data-act="finish" data-f="nextep" aria-label="Finish: mark the show as watched">' + ICON.watched + 'Finish</button>' : '';
    // what's left, or when more is coming
    var note = it.stopped ? 'You stopped watching this one.'
      : info.caughtUp ? (!info.aired ? 'Nothing has come out yet' : info.canFinish && it.ended ? 'That\u2019s all of it' : 'You\u2019re all caught up') +
        (info.upcoming ? '. ' + (info.upcoming.e === 1 ? 'Season ' + info.upcoming.s + ' starts ' : 'S' + info.upcoming.s + ' E' + info.upcoming.e + ' comes out ') + UI.dayText(info.upcoming.date) + '.' : '.')
      : info.known ? 'Up next: S' + nx.s + ' E' + nx.e + ' \u00b7 ' + info.left + ' to watch' : 'Up next: S' + nx.s + ' E' + nx.e;
    var html = '<section class="box d-prog' + (open ? ' open' : '') + '">' +
      '<div class="d-pline">' +
        '<span class="d-plabel">Progress</span>' +
        '<span class="d-epnow">' + (p ? 'S' + p.s + ' \u00b7 E' + p.e : 'Not started') + (p && inS ? ' <small>of ' + inS + '</small>' : '') + '</span>' + btn +
        '<button type="button" class="d-pexp" data-act="progToggle" data-f="progToggle" aria-expanded="' + open + '" aria-label="' + (open ? 'Hide' : 'Show') + ' episode controls"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>' +
      '</div>' +
      (info.known && p ? '<div class="bar d-bar" role="progressbar" aria-label="Series progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '"><i style="width:' + pct + '%"></i></div>' : '') +
      '<p class="d-pnote"><span>' + note + '</span>' + (info.known && p ? '<span>' + info.done + ' of ' + total + ' \u00b7 ' + pct + '%</span>' : '') + '</p>';
    if (open) {
      var seasons = Math.max(se.length, it.seasons || 0, s, 1), eps = inS || Math.max(e + 20, 30), so = '', eo = '', i;
      for (i = 1; i <= seasons; i++) so += option(i, i, i === s);
      var out = info.known ? info.aired - se.slice(0, s - 1).reduce(function (a, b) { return a + b; }, 0) : Infinity;
      for (i = 0; i <= Math.max(eps, e); i++) eo += option(i, i ? i + (i > out ? ' (not out yet)' : '') : 'None yet', i === e);
      html += '<div class="d-pmore"><div class="stepper">' +
          '<label class="d-stepgrp"><span class="label">Season</span><span class="select"><select id="progS" data-f="progS">' + so + '</select></span></label>' +
          '<label class="d-stepgrp"><span class="label">Last episode watched</span><span class="select"><select id="progE" data-f="progE">' + eo + '</select></span></label>' +
        '</div><div class="d-progact">' +
          (p || Object.keys(Data.epsByYear(it)).length ? '<button type="button" class="btn ghost" data-act="startover" data-f="startover">Start over</button>' : '') +
          (it.stopped ? '' : '<button type="button" class="btn ghost" data-act="stop" data-f="stop">Stop watching</button>') +
        '</div></div>';
    }
    return html + '</section>';
  }

  function paintNotes(force) {
    if (!alive()) return;
    var box = q('#dNotes'), it = live();
    if (!box) return;
    if (!it) { box.innerHTML = ''; return; }
    var ta = q('#notes'), text = noteText(it);
    if (ta && !force) {
      // nothing unsaved in the box: show what another device wrote, even while the cursor is in it
      if (ta.value === S.notesBase && text !== S.notesBase) {
        var a = ta.selectionStart, b = ta.selectionEnd;
        ta.value = S.notesBase = text;
        if (document.activeElement === ta) ta.setSelectionRange(a, b);
      }
      return;
    }
    S.notesBase = text;
    box.innerHTML = '<section class="box d-notesbox"><h3><label for="notes">Notes &amp; review</label><span class="saved" id="savedTag" aria-live="polite">Saved</span></h3>' +
      '<textarea id="notes" data-f="notes" placeholder="What did you think? Favorite scenes, who you watched it with\u2026" rows="4">\n' + esc(text) + '</textarea></section>';
  }

  function paintAsync() {
    if (!alive()) return;
    var box = q('#dAsync');
    if (!box) return;
    var d = S.details, st = S.dState, html = '', rows = rowScroll();
    var loading = st === 'loading' || st === 'idle';

    // trailer
    if (d && d.trailer && d.trailer.key) {
      var k = d.trailer.key, ek = encodeURIComponent(k);
      html += '<section class="box trailer" id="dTrailer"><h3>Trailer</h3>' +
        (S.trailerOn
          ? '<div class="tr-frame"><iframe src="https://www.youtube-nocookie.com/embed/' + ek + '?autoplay=1&rel=0&playsinline=1" title="' + esc(d.trailer.name || 'Trailer') + '" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>'
          : '<button type="button" class="tr-row" data-act="trailer" data-f="trailer" aria-label="Play trailer: ' + esc(d.trailer.name || 'Trailer') + '">' +
              '<span class="tr-thumb"><img src="https://i.ytimg.com/vi/' + ek + '/hqdefault.jpg" alt="" loading="lazy" onerror="this.remove()"><span class="tr-play">' + ICON.play + '</span></span>' +
              '<span class="tr-txt"><b>Watch trailer</b><small>' + esc(d.trailer.name || 'Official trailer') + '</small></span></button>') +
        '<a class="tr-yt" href="https://www.youtube.com/watch?v=' + ek + '" target="_blank" rel="noopener">Open on YouTube ' + ICON.ext + '</a>' +
        '</section>';
    }

    // providers
    if (loading) {
      html += '<section class="box"><h3>Where to watch</h3><div class="sk-row"><span class="skeleton sk-prov"></span><span class="skeleton sk-prov"></span><span class="skeleton sk-prov"></span></div></section>';
    } else if (d) {
      var pv = d.providers, rows = '', mineOn = [];
      var mineFn = myServiceMatcher(pv);
      if (pv) PROV_ROWS.forEach(function (r) {
        var list = (pv[r[0]] || []).map(function (p, i) { return { p: p, i: i, mine: mineFn(p) }; });
        if (!list.length) return;
        list.sort(function (a, b) { return (b.mine - a.mine) || (a.i - b.i); });
        rows += '<div class="prov-row"><span class="k">' + r[1] + '</span><span class="pl">' + list.map(function (o) {
          var p = o.p, logo = img(p.logo, 'w92');
          if (o.mine && /flatrate|free|ads/.test(r[0]) && mineOn.indexOf(p.name) < 0) mineOn.push(p.name);
          return '<a class="prov' + (o.mine ? ' mine' : '') + '" href="' + esc(pv.link || '#') + '" target="_blank" rel="noopener" title="' + esc(r[1] + ' on ' + p.name + (o.mine ? ' \u00b7 your service' : '')) + '">' + (logo ? '<img src="' + esc(logo) + '" alt="" loading="lazy" onerror="this.remove()">' : '<i class="pi">' + esc((p.name || '?').charAt(0)) + '</i>') +
            '<span class="pn">' + esc(p.name) + (o.mine ? '<em class="ys">Your service</em>' : '') + '</span></a>';
        }).join('') + '</span></div>';
      });
      var region = (Data.settings && Data.settings().region) || 'US';
      html += '<section class="box"><div class="d-boxhead"><h3>Where to watch <span class="d-region">' + esc(region) + '</span></h3>' +
        (rows ? '<span class="jw">Data from JustWatch</span>' : '') + '</div>' +
        (mineOn.length ? '<p class="d-onmine"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4.5 4.5L19 7"/></svg>Included with ' + esc(listJoin(mineOn)) + '</p>' : '') +
        (rows ? '<div class="providers">' + rows + '</div>' : '<p class="d-sub providers">Not streaming in your region right now.</p>') + '</section>';
    }

    // about
    var ov = f('overview'), tag = d && d.tagline, people = '', type = typeOf();
    if (d) {
      people += crewHTML(d, type);
      if (type === 'tv' && d.network) people += '<div><span>Network</span>' + esc(d.network) + '</div>';
      if (type === 'tv' && d.status) people += '<div><span>Status</span>' + esc(d.status) + '</div>';
      var lib = live(), er = (lib && lib.rtFor !== null && lib.epRuntime) || d.epRuntime;
      if (type === 'tv' && er) people += '<div><span>Episodes</span>~' + esc(fmtRuntime(er)) + ' each</div>';
    }
    if (ov || tag || people || loading) {
      html += '<section class="box d-about"><h3>About</h3>' +
        (tag ? '<p class="tagline">\u201c' + esc(tag) + '\u201d</p>' : '') +
        (ov ? '<p class="overview">' + esc(ov) + '</p>' : (loading ? '<div class="skeleton sk-line"></div><div class="skeleton sk-line"></div><div class="skeleton sk-line short"></div>' : '')) +
        (people ? '<div class="d-people">' + people + '</div>' : '') +
        '</section>';
    }

    // cast
    if (loading) {
      html += '<section class="d-sec"><h3 class="d-h">Cast</h3><div class="cast">' + new Array(6).join('<div><span class="ci skeleton"></span><span class="skeleton sk-name"></span></div>') + '</div></section>';
    } else if (d && d.cast && d.cast.length) {
      var canPerson = !!(window.Person && Person.open);
      html += '<section class="d-sec"><h3 class="d-h">Cast</h3><div class="cast">' + d.cast.slice(0, 20).map(function (c) {
        var pi = img(c.profile, 'w185');
        var face = (pi ? '<img src="' + esc(pi) + '" alt="" loading="lazy" data-ini="' + esc(initials(c.name)) + '">' : '<span class="ci">' + esc(initials(c.name)) + '</span>');
        var txt = '<span class="cn">' + esc(c.name) + '</span>' + (c.character ? '<small>' + esc(c.character) + '</small>' : '');
        if (canPerson && c.id != null) {
          return '<button type="button" class="cast-p" data-act="person" data-pid="' + esc(c.id) + '" aria-label="' + esc(c.name + (c.character ? ' as ' + c.character : '')) + '">' + face + txt + '</button>';
        }
        return '<div>' + face + txt + '</div>';
      }).join('') + '</div></section>';
    }

    // recs
    if (loading) {
      html += '<section class="d-sec"><h3 class="d-h">More like this</h3><div class="recs">' + new Array(6).join('<div class="card"><div class="poster skeleton"></div></div>') + '</div></section>';
    } else if (d && d.recs && d.recs.length) {
      html += '<section class="d-sec"><h3 class="d-h">More like this</h3><div class="recs" id="dRecs">' + d.recs.slice(0, 20).map(function (r) {
        return (window.UI && UI.cardHTML) ? UI.cardHTML(r) : '<button class="card" data-key="' + esc(r.key) + '">' + esc(r.title) + '</button>';
      }).join('') + '</div></section>';
    }

    if (st === 'none') {
      var it = live();
      if (!hasTmdb()) html += '<p class="d-sub d-degrade">' + ICON.info + '<span>Add a free TMDB key in Settings to see where to stream, the trailer, cast and recommendations.</span></p>';
      else if (tmdbOf() == null && !(it && (it.match === 'none' || it.match === 'review'))) html += '<p class="d-sub d-degrade">' + ICON.info + '<span>Not matched to a title yet.</span></p>';
    } else if (st === 'error' || st === 'offline') {
      html += '<p class="d-sub d-degrade">' + ICON.info + '<span>' + (st === 'offline' ? 'You\u2019re offline. Streaming info and recommendations will load when you\u2019re back.' : 'Couldn\u2019t load more details.') + '</span><button type="button" class="link" data-act="retry">Retry</button></p>';
    }

    box.innerHTML = html;
    decorateRecs();
    scrollRows(rows);
  }

  // ---------- my services ----------
  var svcNames = null, svcFetch = null, svcKey = '';
  function normName(n) { return String(n || '').toLowerCase().replace(/[^a-z0-9+]/g, ''); }
  function myServiceMatcher(pv) {
    var st = (Data.settings && Data.settings()) || {};
    var my = Array.isArray(st.myServices) ? st.myServices : [];
    if (!my.length) return function () { return false; };
    var ids = {}, names = {};
    my.forEach(function (v) {
      if (v && typeof v === 'object') { if (v.id != null) ids[String(v.id)] = 1; if (v.name) names[normName(v.name)] = 1; }
      else if (/^\d+$/.test(String(v))) ids[String(v)] = 1;
      else if (v) names[normName(v)] = 1;
    });
    var key = Object.keys(ids).sort().join(',');
    if (key !== svcKey) { svcKey = key; svcNames = null; svcFetch = null; }
    if (svcNames) Object.keys(svcNames).forEach(function (n) { names[n] = 1; });
    // providers without ids: resolve my ids to names via Data.providerList (once)
    var needNames = pv && !svcNames && key && PROV_ROWS.some(function (r) { return (pv[r[0]] || []).some(function (p) { return p.id == null; }); });
    if (needNames && !svcFetch && typeof Data.providerList === 'function') {
      svcFetch = Promise.resolve().then(function () { return Data.providerList(); }).then(function (list) {
        var m = {};
        (list || []).forEach(function (p) { if (p && ids[String(p.id)]) m[normName(p.name)] = 1; });
        svcNames = m;
        if (alive() && S.details && !S.trailerOn) paintAsync();
      }, function () { svcNames = {}; });
    }
    return function (p) {
      if (!p) return false;
      if (p.id != null && ids[String(p.id)]) return true;
      return !!names[normName(p.name)];
    };
  }
  function listJoin(a) { return a.length < 3 ? a.join(' & ') : a.slice(0, -1).join(', ') + ' & ' + a[a.length - 1]; }

  function decorateRecs() {
    var recs = q('#dRecs');
    if (!recs || !S.details) return;
    var list = S.details.recs || [];
    Array.prototype.forEach.call(recs.children, function (card, i) {
      var r = list[i];
      if (!r) return;
      card.setAttribute('data-ri', i);
      if (!card.getAttribute('data-key')) card.setAttribute('data-key', r.key || (r.type + '-' + r.tmdbId));
      var old = card.querySelector('.d-lib');
      if (old) old.remove();
      var ex = Data.findByTmdb ? Data.findByTmdb(r.type, r.tmdbId) : null;
      if (ex && !ex.deleted) {
        var p = card.querySelector('.poster') || card;
        var b = document.createElement('span');
        b.className = 'd-lib s-' + ex.status;
        b.textContent = ex.status === 'watched' ? (ex.rating ? '\u2605 ' + ex.rating : '\u2713 Seen') : (ex.status === 'watching' ? '\u25B6 Watching' : 'Listed');
        p.appendChild(b);
      }
    });
  }

  // "Directed by / Created by / Written by" with tappable names when details.crew carries ids
  function crewHTML(d, type) {
    var canPerson = !!(window.Person && Person.open);
    var crew = Array.isArray(d.crew) ? d.crew : [];
    function did(c, job) { return String(c.job || '').split(/,\s*/).indexOf(job) >= 0; } // one person can hold several jobs
    function names(list) {
      var seen = {};
      return list.filter(function (c) { var k = c.id != null ? 'i' + c.id : 'n' + c.name; if (seen[k]) return false; seen[k] = 1; return true; }).map(function (c) {
        return canPerson && c.id != null
          ? '<span class="d-pw"><button type="button" class="d-pl" data-act="person" data-pid="' + esc(c.id) + '">' + esc(c.name) + '</button></span>'
          : '<span class="d-pw"><b class="d-pn">' + esc(c.name) + '</b></span>';
      }).join('');
    }
    var groups = [];
    var main = type === 'tv'
      ? crew.filter(function (c) { return /creat/i.test(c.job || ''); })
      : crew.filter(function (c) { return did(c, 'Director'); });
    if (!main.length) {
      var legacy = type === 'tv' ? d.creators : d.director;
      if (Array.isArray(legacy) && legacy.length) main = legacy.map(function (n) { return typeof n === 'string' ? { name: n } : n; });
    }
    if (main.length) groups.push([type === 'tv' ? 'Created by' : 'Directed by', main]);
    if (type !== 'tv') {
      var writers = crew.filter(function (c) { return /writ|screenplay|novel|story/i.test(c.job || ''); }).slice(0, 3);
      if (writers.length) groups.push(['Written by', writers]);
    }
    return groups.map(function (g) { return '<div><span>' + g[0] + '</span>' + names(g[1]) + '</div>'; }).join('');
  }

  function initials(n) { return String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w.charAt(0); }).join('').toUpperCase(); }

  function paintFooter(force) {
    if (!alive()) return;
    var box = q('#dFooter'), it = live();
    if (!box || (!force && it && S.matchOpen && q('#dMatch'))) return; // a match search is open: leave what's typed there alone
    var imdb = f('imdbId'), tm = tmdbOf(), links = [];
    if (imdb) links.push('<a href="https://www.imdb.com/title/' + esc(encodeURIComponent(imdb)) + '/" target="_blank" rel="noopener">IMDb</a>');
    if (tm != null) links.push('<a href="https://www.themoviedb.org/' + typeOf() + '/' + esc(encodeURIComponent(tm)) + '" target="_blank" rel="noopener">TMDB</a>');
    links.push('<a href="https://letterboxd.com/search/' + esc(encodeURIComponent(f('title') || '')) + '/" target="_blank" rel="noopener">Letterboxd</a>');
    var html = '';
    if (it) {
      html += '<div class="actions d-actions">' +
        '<button type="button" class="btn ghost" data-act="match" data-f="match" aria-expanded="' + !!S.matchOpen + '">' + ICON.search + 'Change match</button>' +
        '<button type="button" class="btn ghost danger" data-act="remove" data-f="remove">' + ICON.trash + 'Remove from library</button>' +
        '</div>';
      if (S.matchOpen) {
        html += '<section class="box d-match" id="dMatch"><h3><label for="matchInput">Find the right title</label></h3>' +
          '<input class="input" id="matchInput" data-f="matchInput" type="search" autocomplete="off" enterkeyhint="search" placeholder="Search movies & shows" value="' + esc((it.q && it.q.title) || it.title || '') + '">' +
          '<div class="d-mres" id="matchRes" aria-live="polite"></div></section>';
      }
    }
    html += '<div class="d-links">' + links.join('<span>\u00b7</span>') + (it && it.addedAt ? '<span class="d-added">Added ' + esc(fmtDate(localDate(it.addedAt))) + '</span>' : '') + '</div>';
    box.innerHTML = html;
  }
  function localDate(ms) {
    var d = new Date(ms);
    if (isNaN(d)) return '';
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  // ---------- focus preservation across re-renders ----------
  function focusedKey() { var a = document.activeElement; return a && panel && panel.contains(a) ? a.getAttribute('data-f') : null; }
  function restoreFocus(k) {
    if (!k || (document.activeElement && document.activeElement !== document.body && document.activeElement !== panel)) return;
    var el = q('[data-f="' + k + '"]');
    if (el && document.activeElement !== el) { try { el.focus({ preventScroll: true }); } catch (e) { } }
  }

  // ---------- actions ----------
  function undoTo(id, snap) { return { undo: function () { Data.restore(id, snap); } }; }

  function setStatus(st) {
    var it = live();
    if (it && it.status === st) return;
    if (it || S.result) UI.addTitle(it || S.result, st, it || null);
  }

  function setRating(v, silent) {
    var it = live();
    if (!it) return;
    v = v ? Math.max(0.5, Math.min(5, Math.round(v * 2) / 2)) : null;
    if (it.rating === v) { showRating(v || 0); return; }
    Data.patch(it.id, { rating: v });
    if (!silent && !v) toast('Rating cleared', { undo: function () { Data.patch(it.id, { rating: it.rating }); } });
  }

  function showRating(v) {
    var stars = q('.stars');
    if (!stars) return;
    Array.prototype.forEach.call(stars.querySelectorAll('.star'), function (s, i) {
      var n = i + 1, fill = v >= n ? 100 : (v >= n - 0.5 ? 50 : 0);
      s.querySelector('.fg').style.clipPath = 'inset(0 ' + (100 - fill) + '% 0 0)';
    });
    stars.setAttribute('aria-valuenow', v);
    stars.setAttribute('aria-valuetext', v ? v + ' out of 5 stars' : 'Not rated');
    var rv = q('.rate-val');
    if (rv) rv.innerHTML = rateValHTML(v);
  }

  function valueAt(stars, x) {
    var list = stars.querySelectorAll('.star');
    var first = list[0].getBoundingClientRect();
    if (x < first.left) return 0.5;
    for (var i = 0; i < list.length; i++) {
      var r = list[i].getBoundingClientRect();
      var nextLeft = i + 1 < list.length ? list[i + 1].getBoundingClientRect().left : Infinity;
      if (x < nextLeft) return x < r.left + r.width / 2 ? i + 0.5 : i + 1;
    }
    return 5;
  }

  // ---------- dates ----------
  // The newest watch is always "last watched"; the rest are the earlier ones.
  function settle(dates) {
    var all = dates.filter(function (d, i) { return d && dates.indexOf(d) === i; }).sort().reverse();
    return { watchedOn: all[0] || '', rewatches: all.slice(1) };
  }
  var dateTimer = null, dateBase = null; // dateBase: the dates before the field was touched, so half-typed values leave no trace
  function dateInput(id) { return q('#' + id); }
  function touchDate(el) {
    if (el.id === 'rewatchOn') { if (goodDate(el.value)) S.rwDraft = el.value; return; }
    var it = live();
    if (!it) return;
    if (!dateBase || dateBase.f !== el.id) dateBase = { f: el.id, id: it.id, rewatches: [it.watchedOn].concat(it.rewatches || []).filter(function (d) { return d && d !== S.shownOn; }), seen: [it.watchedOn].concat(it.rewatches || []) };
    clearTimeout(dateTimer);
    if (el.matches(':focus-within')) dateTimer = setTimeout(function () { saveDate(el, false); }, 1200);
    else saveDate(el, true);
  }
  function goodDate(v) { return /^\d{4}-\d{2}-\d{2}$/.test(v) && v >= '1900-01-01' && v <= today(); }
  function saveDate(el, done) {
    clearTimeout(dateTimer); dateTimer = null;
    var it = live(), b = dateBase, v = el.value;
    if (done) dateBase = null;
    if (!it || !b || b.id !== it.id || it.status !== (b.f === 'startedOn' ? 'watching' : 'watched')) return;
    var bad = v ? !goodDate(v) : !!(el.validity && el.validity.badInput);
    if (bad || (!v && !done)) { // half typed: wait. Left like that: put the saved date back.
      if (done) {
        el.value = it[b.f] || ''; if (b.f === 'watchedOn') S.shownOn = it.watchedOn;
        if (v > today()) toast('That date is in the future'); else toast('That date isn\u2019t complete, so it wasn\u2019t saved');
      }
      return;
    }
    var fields = {};
    if (b.f === 'startedOn') fields.startedOn = v;
    else {
      // emptying the field takes that watch off the list; the next one down becomes the latest
      var fresh_ = [it.watchedOn].concat(it.rewatches || []).filter(function (d) { return b.seen.indexOf(d) < 0; }); // logged on another device meanwhile
      b.rewatches = b.rewatches.concat(fresh_); b.seen = b.seen.concat(fresh_, v);
      fields = settle([v].concat(b.rewatches)); if (done) S.shownOn = v;
      if (done && v && fields.watchedOn !== v) toast('Saved as an earlier watch. The latest is ' + fmtDate(fields.watchedOn) + '.');
    }
    if (Object.keys(fields).some(function (k) { return JSON.stringify(fields[k]) !== JSON.stringify(it[k] || (k === 'rewatches' ? [] : '')); })) Data.patch(it.id, fields);
  }
  // save a date still being typed (leaving the page, closing the app)
  function flushDates() {
    if (!dateBase || !S) return;
    var el = dateInput(dateBase.f);
    if (el) saveDate(el, true); else dateBase = null;
  }
  function setToday(field) {
    var it = live();
    if (!it) return;
    dateBase = null; clearTimeout(dateTimer);
    if (field === 'startedOn') { Data.patch(it.id, { startedOn: today() }); return; }
    if (it.watchedOn === today()) return;
    var snap = Data.snapshot(it.id), had = (it.rewatches || []).indexOf(today()) >= 0;
    Data.patch(it.id, had ? settle(it.rewatches) : { watchedOn: today() });
    if (snap.watchedOn) toast('Date changed to today', undoTo(it.id, snap));
  }
  function logRewatch() {
    var it = live(), inp = q('#rewatchOn');
    if (!it) return;
    var d = (inp && inp.value) || '';
    if (!goodDate(d)) { toast(d > today() ? 'That date is in the future' : 'Pick a full date first'); return; }
    if (d === it.watchedOn || (it.rewatches || []).indexOf(d) >= 0) { toast('Already logged for ' + fmtDate(d)); return; }
    var snap = Data.snapshot(it.id);
    S.rwDraft = '';
    Data.patch(it.id, settle([it.watchedOn, d].concat(it.rewatches || [])));
    toast('Rewatch logged \u00b7 ' + fmtDate(d), undoTo(it.id, snap));
  }
  function rmRewatch(d) {
    var it = live();
    if (!it || Data.watchDates(it).indexOf(d) < 0) return;
    var snap = Data.snapshot(it.id);
    Data.patch(it.id, settle(Data.watchDates(it).filter(function (x) { return x !== d; })));
    toast('Removed the watch on ' + fmtDate(d), undoTo(it.id, snap));
  }

  // ---------- episodes ----------
  function change(fields, msg) {
    var it = live();
    if (!it) return;
    var snap = Data.snapshot(it.id);
    Data.patch(it.id, fields);
    if (msg) toast(msg, undoTo(it.id, snap));
  }
  function pickEpisode() {
    var it = live(), s = +q('#progS').value, e = +q('#progE').value;
    if (!it) return;
    var was = it.progress || { s: 1, e: 0 };
    if (s !== was.s) e = 0; // another season: start at its beginning, then pick the episode
    if (s === was.s && e === was.e) return;
    change({ progress: s === 1 && !e ? null : { s: s, e: e } }, e ? 'Now at S' + s + ' E' + e : 'Now at the start of season ' + s);
  }
  function markNext() {
    var it = live(), nx = it && Data.tv(it).next;
    if (!nx) return;
    UI.plusAt = Date.now();
    var snap = Data.snapshot(it.id), after = Data.tv(Data.patch(it.id, { progress: nx }));
    toast('S' + nx.s + ' E' + nx.e + ' watched' + (after.caughtUp ? (after.canFinish && it.ended ? '. That was the last one!' : '. You\u2019re caught up.') : ''), undoTo(it.id, snap));
  }
  function startOver() {
    var it = live();
    if (!it) return;
    var snap = Data.snapshot(it.id);
    Data.startOver(it.id);
    toast('Starting over from the first episode', undoTo(it.id, snap));
  }

  // ---------- notes ----------
  function noteText(it) { return String(it.notes || '').replace(/\r\n?/g, '\n'); }
  function scheduleNotes(ms) {
    clearTimeout(notesTimer);
    notesTimer = setTimeout(flushNotes, ms || 600);
  }
  // Both devices wrote something: keep both texts.
  function mergeNotes(base, mine, theirs) {
    if (theirs === base || mine.indexOf(theirs) >= 0) return mine;
    if (theirs.indexOf(mine) >= 0) return theirs;
    if (base && mine.indexOf(base) === 0 && theirs.indexOf(base) === 0) return theirs + '\n' + mine.slice(base.length).trim();
    return theirs.trim() ? theirs + '\n\n' + mine : mine;
  }
  function flushNotes() {
    clearTimeout(notesTimer); notesTimer = null;
    var ta = q('#notes'), it = S && S.id ? Data.get(S.id) : null;
    if (!ta || !it || ta.value === S.notesBase) return;
    var text = mergeNotes(S.notesBase, ta.value, noteText(it));
    if (ta.value !== text) ta.value = text;
    S.notesBase = text;
    if (it.deleted) { // removed on another device while a note was being written here
      Data.patch(it.id, { deleted: false, notes: text });
      toast('This title was removed on another device. It\u2019s back, with your note.');
    } else Data.patch(it.id, { notes: text });
    var tag = q('#savedTag');
    if (tag) { tag.classList.add('on'); clearTimeout(tag._t); tag._t = setTimeout(function () { tag.classList.remove('on'); }, 1600); }
  }

  // match search
  var matchTimer = null, matchSeq = 0;
  function runMatch() {
    var inp = q('#matchInput'), out = q('#matchRes');
    if (!inp || !out) return;
    var term = inp.value.trim(), seq = ++matchSeq;
    if (!term) { out.innerHTML = ''; return; }
    if (!hasTmdb() || typeof Data.search !== 'function') { out.innerHTML = '<p class="d-sub">Add a TMDB key in Settings to search.</p>'; return; }
    out.innerHTML = '<p class="d-sub">Searching\u2026</p>';
    Promise.resolve().then(function () { return Data.search(term); }).then(function (res) {
      if (seq !== matchSeq || !alive()) return;
      if (res && res.error && !res.length) throw new Error(res.error);
      S.matchRes = (res || []).filter(function (r) { return r.type !== 'person'; });
      out.innerHTML = S.matchRes.length ? S.matchRes.slice(0, 12).map(function (r, i) {
        var p = img(r.poster, 'w92');
        return '<button type="button" class="d-mopt" data-act="pick" data-i="' + i + '">' +
          (p ? '<img src="' + esc(p) + '" alt="" loading="lazy">' : '<span class="d-mph"></span>') +
          '<span><b>' + esc(r.title) + '</b><small>' + (r.year ? esc(r.year) + ' \u00b7 ' : '') + (r.type === 'tv' ? 'TV' : 'Movie') + '</small></span></button>';
      }).join('') : '<p class="d-sub">No results.</p>';
    }).catch(function () {
      if (seq !== matchSeq || !alive()) return;
      out.innerHTML = '<p class="d-sub">Search isn\u2019t working right now. Check your connection and try again.</p>';
    });
  }
  function openMatch() {
    S.matchOpen = true;
    paintFooter(true);
    var inp = q('#matchInput');
    if (inp) {
      q('#dMatch').scrollIntoView({ block: 'center', behavior: reduced() ? 'auto' : 'smooth' });
      try { inp.focus({ preventScroll: true }); inp.select(); } catch (e) { }
      runMatch();
    }
  }
  function pickMatch(i) {
    var r = S.matchRes && S.matchRes[i], it = live();
    if (!r || !it) return;
    var dup = Data.findByTmdb(r.type, r.tmdbId), id = it.id;
    if (dup && dup.id !== id) {
      toast('\u201c' + dup.title + '\u201d is already in your library', { action: { label: 'Open it', run: function () { if (alive()) goRec(dup.id); else open(dup.id); } } });
      return;
    }
    if (dup) { Data.patch(id, { match: 'ok' }, { exact: true }); S.matchOpen = false; paintFooter(true); toast('Already matched to ' + r.title); return; }
    flushDates(); flushNotes();
    var snap = Data.snapshot(id, true);
    Data.rematch(id, r);
    fresh();
    toast('Matched to ' + r.title + (r.year ? ' (' + r.year + ')' : ''), { undo: function () {
      Data.restore(id, snap);
      if (alive() && S.id === id) fresh();
    } });
  }
  // the page now shows another title: draw it again from scratch
  function fresh() {
    Object.assign(S, { matchOpen: false, details: null, scores: null, scoresFor: null, sState: 'idle', trailerOn: false, token: {} });
    render();
    panel.scrollTop = 0;
    loadDetails();
  }

  function remove() {
    var it = live();
    if (!it) return;
    var id = it.id, title = it.title;
    flushDates(); flushNotes();
    Data.remove(id);
    close();
    toast('Removed \u201c' + title + '\u201d', { undo: function () { Data.undelete(id); } });
  }

  function reduced() { return window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches; }

  function paintAll() { paintHead(); paintMine(); paintNotes(); paintFooter(); decorateRecs(); }

  // ---------- events ----------
  function listen() {
    if (listening) return;
    listening = true;

    Data.on && Data.on('change', function (ev) {
      if (!alive() || dragging) return;
      if (!S.id && S.result) {
        var ex = Data.findByTmdb && Data.findByTmdb(S.result.type, S.result.tmdbId);
        if (ex && !ex.deleted) { S.id = ex.id; S.result = null; }
      }
      if (S.id) {
        var it = Data.get(S.id);
        if (!it || it.deleted) {
          // removed elsewhere (or undo of an add)
          var ta = q('#notes');
          if (ev && ev.sync && it && it.deleted && ta && ta.value !== S.notesBase) { flushNotes(); return; }
          // fall back to a result view if possible
          if (it && it.tmdbId != null) { S.result = asResult(it); S.id = null; }
          else { UI.closeSheet(); return; }
        }
      }
      paintAll();
      if (S.dState === 'none' && tmdbOf() != null && hasTmdb()) loadDetails();
      else if (!S.scoresFor) loadScores();
    });

    Data.on && Data.on('alerts', function () { if (alive()) paintNotice(); });

    document.addEventListener('keydown', function (e) {
      if (!alive()) return;
      if (e.key === 'Escape') {
        var inp = q('#matchInput');
        if (inp && document.activeElement === inp) { e.preventDefault(); e.stopPropagation(); S.matchOpen = false; paintFooter(true); var b = q('[data-f="match"]'); if (b) b.focus(); return; }
        if (!e.defaultPrevented) { e.preventDefault(); close(); }
      } else if (e.key === 'Enter' && e.target.type === 'date' && panel.contains(e.target)) {
        if (e.target.id === 'rewatchOn') logRewatch(); else flushDates(); e.target.blur();
      } else if (e.key === 'ArrowLeft' && e.altKey && hist.length && !isTyping(e.target)) {
        e.preventDefault(); e.stopImmediatePropagation(); goBack();
      }
    }, true);

    document.addEventListener('click', function (e) {
      if (!alive() || !panel.contains(e.target)) return;
      var t = e.target.closest('[data-act],[data-status],.recs .card');
      if (!t || !panel.contains(t)) return;
      if (t.matches('.recs .card')) {
        var i = +t.getAttribute('data-ri'), r = S.details && S.details.recs && S.details.recs[i];
        if (r) { e.preventDefault(); e.stopImmediatePropagation(); goRec(r); }
        return;
      }
      // Safari keeps the cursor in a date field when a button is tapped: finish that field first
      if (editingDate()) document.activeElement.blur();
      flushDates();
      var st = t.getAttribute('data-status');
      if (st) { setStatus(st); return; }
      var act = t.getAttribute('data-act');
      switch (act) {
        case 'close': close(); break;
        case 'person': goPerson(t.getAttribute('data-pid')); break;
        case 'dismissAlert': Data.dismissAlert(t.getAttribute('data-k')); paintNotice(); break;
        case 'progToggle': S.progOpen = !S.progOpen; paintMine(); break;
        case 'back': goBack(); break;
        case 'fav': var it = live(); if (it) { Data.patch(it.id, { favorite: !it.favorite }); toast(it.favorite ? 'Removed from favorites' : 'Added to favorites \u2665'); } break;
        case 'clear': setRating(null); break;
        case 'today': setToday('watchedOn'); break;
        case 'todayStart': setToday('startedOn'); break;
        case 'rewatch': logRewatch(); break;
        case 'rmrewatch': rmRewatch(t.getAttribute('data-date')); break;
        case 'startover': startOver(); break;
        case 'stop': change({ stopped: true }, 'Stopped. It keeps your place if you pick it up again.'); break;
        case 'resume': change({ stopped: false }, 'Watching again'); break;
        case 'matchok': var mi = live(); if (mi) Data.patch(mi.id, { match: 'ok' }, { exact: true }); break;
        case 'nextep': markNext(); break;
        case 'finish': if (Date.now() - (UI.plusAt || 0) > 600) setStatus('watched'); break; // not the second half of a double tap on +1
        case 'trailer':
          S.trailerOn = true; paintAsync();
          try { panel.focus({ preventScroll: true }); } catch (er) { } // focus inside the player would swallow Escape
          break;
        case 'retry': retry(); break;
        case 'match': if (S.matchOpen && t.getAttribute('data-f') === 'match') { S.matchOpen = false; paintFooter(true); restoreFocus('match'); } else openMatch(); break;
        case 'pick': pickMatch(+t.getAttribute('data-i')); break;
        case 'remove': remove(); break;
      }
    });

    document.addEventListener('input', function (e) {
      if (!alive() || !panel.contains(e.target)) return;
      if (e.target.id === 'notes') { scheduleNotes(); var tag = q('#savedTag'); if (tag) tag.classList.remove('on'); }
      else if (e.target.id === 'matchInput') { clearTimeout(matchTimer); matchTimer = setTimeout(runMatch, 350); }
    });
    document.addEventListener('change', function (e) {
      if (!alive() || !panel.contains(e.target)) return;
      if (e.target.type === 'date') touchDate(e.target);
      else if (e.target.id === 'progS' || e.target.id === 'progE') pickEpisode();
    });
    document.addEventListener('focusout', function (e) {
      if (!alive() || !panel.contains(e.target)) return;
      // A little later: saving redraws the page, and the tap that moved the focus away must still find its button.
      if (e.target.id === 'notes') { if (e.target.value !== S.notesBase) scheduleNotes(250); }
      else if (e.target.type === 'date') {
        clearTimeout(dateTimer);
        var el = e.target;
        dateTimer = setTimeout(function () {
          if (!alive()) return;
          if (!dateBase && el.isConnected && el.validity && el.validity.badInput) { // half typed into an empty field: no change event for that
            el.value = el.defaultValue;
            toast('That date isn\u2019t complete, so it wasn\u2019t saved');
          }
          flushDates(); if (S.mineStale) paintMine();
        }, 250);
      }
    });
    // broken cast photo: show the initials
    document.addEventListener('error', function (e) {
      var im = e.target;
      if (!im || im.tagName !== 'IMG' || !im.dataset.ini) return;
      var sp = document.createElement('span');
      sp.className = 'ci'; sp.textContent = im.dataset.ini;
      im.replaceWith(sp);
    }, true);
    window.addEventListener('online', function () { if (alive() && (S.dState === 'offline' || S.dState === 'error')) retry(); });
    window.addEventListener('pagehide', function () { if (alive()) { flushDates(); flushNotes(); } });
    document.addEventListener('visibilitychange', function () {
      if (!alive()) return;
      if (document.hidden) { flushDates(); flushNotes(); return; }
      if (S.day !== today()) { S.day = today(); paintHead(); paintMine(); }
      if (S.dState === 'ok' && Date.now() - S.loadedAt > FRESH) loadDetails(true);
    });

    // half-star rating: pointer
    document.addEventListener('pointerdown', function (e) {
      if (!alive()) return;
      var stars = e.target.closest && e.target.closest('.stars');
      if (!stars || !panel.contains(stars) || e.button > 0) return;
      e.preventDefault(); // also keeps the keyboard on the page: arrow keys go on scrolling, not rating
      dragging = true;
      stars._pid = e.pointerId;
      try { stars.setPointerCapture(e.pointerId); } catch (er) { }
      stars.classList.add('drag');
      stars._v = valueAt(stars, e.clientX);
      showRating(stars._v);
    });
    document.addEventListener('pointermove', function (e) {
      if (!alive()) return;
      var stars = q('.stars');
      if (!stars) return;
      if (dragging && stars._pid === e.pointerId) {
        stars._v = valueAt(stars, e.clientX);
        showRating(stars._v);
      } else if (!dragging && e.pointerType === 'mouse' && stars.contains(e.target)) {
        stars.classList.add('hover');
        showRating(valueAt(stars, e.clientX));
      }
    });
    function endDrag(e, cancel) {
      if (!dragging) return;
      var stars = q('.stars');
      if (stars && stars._pid !== e.pointerId) return;
      dragging = false;
      if (!stars) return;
      stars.classList.remove('drag');
      try { stars.releasePointerCapture(e.pointerId); } catch (er) { }
      var it = live();
      if (cancel) { showRating(it && it.rating || 0); return; }
      setRating(stars._v, true);
    }
    document.addEventListener('pointerup', function (e) { endDrag(e, false); });
    document.addEventListener('pointercancel', function (e) { endDrag(e, true); });
    document.addEventListener('pointerout', function (e) {
      if (!alive() || dragging || e.pointerType !== 'mouse') return;
      var stars = e.target.closest && e.target.closest('.stars');
      if (stars && !stars.contains(e.relatedTarget)) {
        stars.classList.remove('hover');
        var it = live(); showRating(it && it.rating || 0);
      }
    });

    // half-star rating: keyboard
    document.addEventListener('keydown', function (e) {
      if (!alive() || e.ctrlKey || e.metaKey || e.altKey) return;
      var stars = e.target.closest && e.target.closest('.stars');
      if (!stars || !panel.contains(stars)) return;
      var it = live();
      if (!it) return;
      var v = it.rating || 0, nv = null;
      switch (e.key) {
        case 'ArrowRight': case 'ArrowUp': nv = Math.min(5, v + 0.5); break;
        case 'ArrowLeft': case 'ArrowDown': nv = Math.max(0, v - 0.5); break;
        case 'Home': nv = 0.5; break;
        case 'End': nv = 5; break;
        case 'PageUp': nv = Math.min(5, v + 1); break;
        case 'PageDown': nv = Math.max(0, v - 1); break;
        case 'Delete': case 'Backspace': nv = 0; break;
        default:
          if (/^[0-5]$/.test(e.key)) nv = +e.key;
      }
      if (nv === null) return;
      e.preventDefault();
      e.stopPropagation();
      setRating(nv, true);
    });
  }

  function isTyping(el) { return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable); }

  window.Detail = {
    open: function (idOrResult, opts) { open(idOrResult, opts); },
    // shared sheet history, used by person.js
    host: host,
    pushHistory: pushHist,
    back: goBack,
    depth: function () { return hist.length; },
    openPerson: goPerson
  };
})();
