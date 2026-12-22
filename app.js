/* Reel — app shell: tabs, library views, search, settings. See CONTRACT.md. */
(function () {
  'use strict';
  var esc = UI.esc;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  var TABS = ['watchlist', 'watching', 'watched', 'stats'];
  var TITLES = { watchlist: 'Watchlist', watching: 'Watching', watched: 'Watched', stats: 'Stats' };
  var SORTS = {
    watched: [['watched', 'Date watched'], ['rating', 'Your rating'], ['added', 'Date added'], ['title', 'Title'], ['year', 'Release year'], ['runtime', 'Length']],
    watchlist: [['added', 'Date added'], ['title', 'Title'], ['year', 'Release year'], ['runtime', 'Length'], ['rating', 'Your rating']],
    watching: [['added', 'Recently started'], ['title', 'Title'], ['year', 'Release year']],
  };

  // ---------- UI state (per device) ----------
  var ui = load('reel.ui', {});
  ui.tab = TABS.indexOf(location.hash.slice(1)) >= 0 ? location.hash.slice(1) : (ui.tab || 'watched');
  ui.f = ui.f || {};
  function f(tab) {
    if (!ui.f[tab]) ui.f[tab] = { type: 'all', sort: SORTS[tab] ? SORTS[tab][0][0] : '', dir: 'desc', view: 'grid', q: '', chips: {} };
    return ui.f[tab];
  }
  function load(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v || d; } catch (e) { return d; } }
  function saveUI() { try { var c = JSON.parse(JSON.stringify(ui)); TABS.forEach(function (t) { if (c.f[t]) c.f[t].q = ''; }); localStorage.setItem('reel.ui', JSON.stringify(c)); } catch (e) {} }

  // ---------- helpers ----------
  function itemsFor(tab) {
    return Data.items().filter(function (i) { return i.status === tab; });
  }
  function norm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
  function len(i) {
    if (i.type === 'movie') return i.runtime || 0;
    return (i.episodes || 0) * (i.epRuntime || 0);
  }
  function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
  function sortItems(arr, key, dir) {
    var d = dir === 'asc' ? 1 : -1;
    var byTitle = function (a, b) { return cmp(norm(a.title).replace(/^(the|a|an) /, ''), norm(b.title).replace(/^(the|a|an) /, '')); };
    var fn;
    switch (key) {
      case 'rating': fn = function (a, b) {
        var ra = a.rating || 0, rb = b.rating || 0;
        if (!ra !== !rb) return ra ? -1 : 1; // unrated always last
        return d * (ra - rb) || cmp(b.watchedOn || '', a.watchedOn || '') || byTitle(a, b); }; break;
      case 'watched': fn = function (a, b) {
        var wa = a.watchedOn || '', wb = b.watchedOn || '';
        if (!wa !== !wb) return wa ? -1 : 1;
        return d * cmp(wa, wb) || d * ((a.addedAt || 0) - (b.addedAt || 0)); }; break;
      case 'added': fn = function (a, b) { return d * (((a.startedOn && ui.tab === 'watching') ? Date.parse(a.startedOn) : a.addedAt || 0) - ((b.startedOn && ui.tab === 'watching') ? Date.parse(b.startedOn) : b.addedAt || 0)); }; break;
      case 'title': fn = function (a, b) { return d * byTitle(a, b); }; break;
      case 'year': fn = function (a, b) {
        if (!a.year !== !b.year) return a.year ? -1 : 1;
        return d * ((a.year || 0) - (b.year || 0)) || byTitle(a, b); }; break;
      case 'runtime': fn = function (a, b) {
        var la = len(a), lb = len(b);
        if (!la !== !lb) return la ? -1 : 1;
        return d * (la - lb); }; break;
      default: fn = byTitle;
    }
    return arr.sort(fn);
  }

  // ---------- render ----------
  var main = $('#main');
  function setTab(tab, opts) {
    if (TABS.indexOf(tab) < 0) tab = 'watched';
    var changed = ui.tab !== tab;
    ui.tab = tab; saveUI();
    $$('[data-tab]').forEach(function (b) { if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    if (location.hash.slice(1) !== tab) { try { history.replaceState(null, '', '#' + tab); } catch (e) {} }
    render();
    if (changed && !(opts && opts.keepScroll)) window.scrollTo(0, 0);
  }

  function render() {
    renderBanner();
    if (ui.tab === 'stats') {
      main.innerHTML = '<div id="statsRoot"></div>';
      try { Stats.render($('#statsRoot')); } catch (e) { console.error(e); main.innerHTML = '<div class="empty"><h2>Stats could not load</h2></div>'; }
      return;
    }
    renderLibrary(ui.tab);
  }

  function chipDefs(tab) {
    var c = [];
    if (tab === 'watched') { c.push(['unrated', 'Unrated'], ['nodate', 'No date'], ['fav', 'Favorites']); }
    if (tab === 'watchlist') {
      c.push(['streaming', 'Streaming now']);
      var my = (Data.settings().myServices || []);
      if (my.length) c.push(['mine', 'On my services']);
      c.push(['fav', 'Favorites']);
    }
    if (tab === 'watching') c.push(['fav', 'Favorites']);
    return c;
  }

  function filtered(tab) {
    var st = f(tab);
    var my = (Data.settings().myServices || []).map(Number);
    var q = norm(st.q).trim();
    var arr = itemsFor(tab).filter(function (i) {
      if (st.type !== 'all' && i.type !== st.type) return false;
      if (st.chips.unrated && i.rating) return false;
      if (st.chips.nodate && i.watchedOn) return false;
      if (st.chips.fav && !i.favorite) return false;
      if (st.chips.streaming && !(i.streamIds && i.streamIds.length)) return false;
      if (st.chips.mine && !(i.streamIds || []).some(function (p) { return my.indexOf(Number(p)) >= 0; })) return false;
      if (q && norm(i.title).indexOf(q) < 0 && norm((i.genres || []).join(' ')).indexOf(q) < 0 && norm(i.notes).indexOf(q) < 0) return false;
      return true;
    });
    return sortItems(arr, st.sort || 'title', st.dir);
  }

  var ICON_GRID = '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg>';
  var ICON_LIST = '<svg viewBox="0 0 24 24"><path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/></svg>';
  var ICON_DIR = { desc: '<svg viewBox="0 0 24 24"><path d="M12 5v14M6 13l6 6 6-6"/></svg>', asc: '<svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg>' };

  function renderLibrary(tab) {
    var st = f(tab);
    var all = itemsFor(tab);
    var list = filtered(tab);
    var counts = { all: all.length, movie: 0, tv: 0 };
    all.forEach(function (i) { counts[i.type] = (counts[i.type] || 0) + 1; });
    var sorts = SORTS[tab];
    if (!sorts.some(function (s) { return s[0] === st.sort; })) st.sort = sorts[0][0];

    var html = '<div class="page-head"><h1>' + TITLES[tab] + '<span class="count">' + all.length + '</span></h1></div>';
    html += alertsHTML(tab);
    html += '<div class="toolbar lib-tools">' +
      '<div class="seg type-seg" role="group" aria-label="Type">' +
        [['all', 'All'], ['movie', 'Movies'], ['tv', 'TV']].map(function (t) {
          return '<button type="button" data-type="' + t[0] + '" aria-pressed="' + (st.type === t[0]) + '">' + t[1] + ' <small>' + (counts[t[0]] || 0) + '</small></button>';
        }).join('') + '</div>' +
      '<input id="filter" class="filter-input" type="search" placeholder="Filter titles, genres, notes" aria-label="Filter this list" autocomplete="off" value="' + esc(st.q) + '">' +
      '<span class="spacer"></span>' +
      '<div class="view-toggle"><div class="seg" role="group" aria-label="View">' +
        '<button type="button" data-view="grid" aria-pressed="' + (st.view !== 'list') + '" aria-label="Poster grid">' + ICON_GRID + '</button>' +
        '<button type="button" data-view="list" aria-pressed="' + (st.view === 'list') + '" aria-label="List">' + ICON_LIST + '</button>' +
      '</div></div>' +
    '</div>';
    var chips = chipDefs(tab);
    html += '<div class="toolbar chips-row">' +
      '<label class="select"><span>Sort</span><select id="sort" aria-label="Sort by">' +
        sorts.map(function (s) { return '<option value="' + s[0] + '"' + (st.sort === s[0] ? ' selected' : '') + '>' + s[1] + '</option>'; }).join('') +
      '</select></label>' +
      '<button type="button" class="icon-btn" id="dirBtn" aria-label="' + (st.dir === 'asc' ? 'Ascending' : 'Descending') + ' order, tap to flip" title="Flip order">' + ICON_DIR[st.dir === 'asc' ? 'asc' : 'desc'] + '</button>' +
      (chips.length ? '<span class="sep" aria-hidden="true"></span>' : '') +
      chips.map(function (c) {
        return '<button type="button" class="chip" data-chip="' + c[0] + '" aria-pressed="' + !!st.chips[c[0]] + '">' + c[1] + '</button>';
      }).join('') +
    '</div>';

    if (!all.length) html += emptyHTML(tab);
    else if (!list.length) html += '<div class="empty"><h2>Nothing matches</h2><p>Try a different filter.</p></div>';
    else if (st.view === 'list') html += '<div class="list">' + list.map(rowHTML).join('') + '</div>';
    else html += '<div class="grid">' + list.map(function (i) { return libCardHTML(i, tab); }).join('') + '</div>';

    var hadFocus = document.activeElement && document.activeElement.id === 'filter';
    var selStart = hadFocus ? document.activeElement.selectionStart : 0;
    main.innerHTML = html;
    if (hadFocus) { var fi = $('#filter'); fi.focus(); try { fi.setSelectionRange(selStart, selStart); } catch (e) {} }
  }

  function progressText(i) {
    if (!i.progress || !i.progress.e) return 'Not started';
    return 'S' + i.progress.s + ' · E' + i.progress.e;
  }
  function libCardHTML(i, tab) {
    var under, overlay = '';
    if (tab === 'watched') {
      under = (i.rating ? '<span class="mini-stars">' + UI.stars(i.rating) + '</span>' : '<span style="color:var(--dim)">Unrated</span>') +
        '<span>' + esc(i.watchedOn ? UI.fmtDate(i.watchedOn, { short: true }) : (i.year || '')) + '</span>';
    } else if (tab === 'watching' && i.type === 'tv') {
      under = '<span>' + esc(progressText(i)) + '</span>';
      overlay = '<div class="progress"><span>' + esc(progressText(i)) + '</span><span class="plus1" role="button" tabindex="0" data-plus1="' + esc(i.id) + '" aria-label="Mark next episode of ' + esc(i.title) + '">+1 ep</span></div>';
    } else {
      under = '<span>' + esc(i.year || '') + '</span>' + (i.rating ? '<span class="mini-stars">' + UI.stars(i.rating) + '</span>' : '');
    }
    if (i.match === 'review' || i.match === 'none') overlay += '<span class="badge warn" title="Check this match" style="top:auto;bottom:6px">?</span>';
    return UI.cardHTML(i, { under: under, overlay: overlay });
  }
  function rowHTML(i) {
    var bits = [i.year, i.type === 'tv' ? 'TV' + (i.seasons ? ' · ' + i.seasons + ' season' + (i.seasons > 1 ? 's' : '') : '') : (i.runtime ? Math.floor(i.runtime / 60) + 'h ' + (i.runtime % 60) + 'm' : 'Movie')]
      .concat((i.genres || []).slice(0, 2)).filter(Boolean);
    var right = '';
    if (i.status === 'watched') right = (i.rating ? '<span class="mini-stars">' + UI.stars(i.rating) + '</span>' : '<span style="color:var(--dim)">Unrated</span>') +
      '<span>' + (i.watchedOn ? UI.fmtDate(i.watchedOn, { short: true }) : '') + ((i.rewatches || []).length ? ' · ' + ((i.rewatches.length + 1) + '×') : '') + '</span>';
    else if (i.status === 'watching' && i.type === 'tv') right = esc(progressText(i));
    else if (i.rating) right = '<span class="mini-stars">' + UI.stars(i.rating) + '</span>';
    return '<button type="button" class="row" data-id="' + esc(i.id) + '">' + UI.posterHTML(i, 'w154') +
      '<div><div class="t">' + esc(i.title) + (i.favorite ? ' <span style="color:#ff5d7a">♥</span>' : '') + '</div><div class="s">' + esc(bits.join(' · ')) + '</div>' +
      (i.notes ? '<div class="s" style="color:var(--dim);display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden">“' + esc(i.notes) + '”</div>' : '') +
      '</div><div class="r">' + right + '</div></button>';
  }
  function emptyHTML(tab) {
    var msg = {
      watchlist: ['Your watchlist is empty', 'Search for something and tap + to save it for later.'],
      watching: ['Nothing in progress', 'Start a show or movie and mark it Watching to track it here.'],
      watched: ['Nothing watched yet', 'Search for a title and mark it Watched.'],
    }[tab];
    return '<div class="empty"><h2>' + msg[0] + '</h2><p>' + msg[1] + '</p><p><button type="button" class="btn primary" data-act="search">Find a title</button></p></div>';
  }

  function alertsHTML(tab) {
    if (tab === 'stats') return '';
    var list = [];
    try { list = Data.alerts() || []; } catch (e) {}
    list = list.filter(function (a) {
      var it = Data.get(a.itemId || a.id);
      if (!it) return false;
      if (tab === 'watchlist') return a.kind === 'streaming';
      return a.kind !== 'streaming' && (tab === 'watching' ? it.status === 'watching' : it.status === 'watched');
    });
    if (!list.length) return '';
    return '<div class="alerts">' + list.slice(0, 8).map(function (a) {
      var it = Data.get(a.itemId || a.id);
      return '<div class="alert">' +
        '<button type="button" class="alert-open" data-id="' + esc(it.id) + '">' + UI.posterHTML(it, 'w92') +
        '<span><b>' + esc(it.title) + '</b><span>' + esc(String(a.text || '').replace(it.title + ': ', '')) + '</span></span></button>' +
        '<button type="button" class="alert-x" data-dismiss="' + esc(a.id) + '" data-kind="' + esc(a.kind) + '" aria-label="Dismiss">✕</button></div>';
    }).join('') + '</div>';
  }

  // ---------- banner (import progress, notices) ----------
  function renderBanner() {
    var b = $('#banner');
    var s = Data.importState ? Data.importState() : {};
    var html = '';
    if (!Data.hasTmdb()) {
      html = '<div class="notice"><p><b>Almost ready.</b> Posters, streaming info and recommendations switch on once the movie database is connected. Your library is all here in the meantime.</p></div>';
    } else if (s.running && s.total) {
      var pct = Math.round(100 * (s.done || 0) / s.total);
      html = '<div class="notice"><p><b>Loading posters and details…</b> ' + (s.done || 0) + ' / ' + s.total + '</p><div class="bar"><i style="width:' + pct + '%"></i></div></div>';
    } else if (s.error) {
      html = '<div class="notice"><p>' + esc(s.error) + '</p><button type="button" class="btn" data-act="retry-import">Try again</button></div>';
    }
    if (b.innerHTML !== html) b.innerHTML = html;
    var ss = Data.syncState ? Data.syncState() : {};
    var dot = $('#syncDot');
    dot.hidden = !ss || ss.status === 'off' || !ss.status;
    dot.className = 'sync-dot' + (ss.status === 'busy' ? ' busy' : ss.status === 'error' ? ' err' : '');
    dot.title = ss.status === 'error' ? 'Sync problem: ' + (ss.error || '') : ss.status === 'busy' ? 'Syncing…' : 'Synced' + (ss.last ? ' ' + new Date(ss.last).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
  }

  // ---------- TV +1 episode ----------
  function plusOne(id) {
    var it = Data.get(id);
    if (!it) return;
    var p = it.progress || { s: 1, e: 0 };
    var eps = it.seasonEps || [];
    var s = p.s || 1, e = (p.e || 0) + 1;
    var inSeason = eps[s - 1];
    if (inSeason && e > inSeason) {
      if (eps[s]) { s += 1; e = 1; }
      else {
        var prevStatus = it.status, prevProg = it.progress;
        Data.patch(id, { status: 'watched' });
        UI.toast('Finished ' + it.title + ' — marked watched', { undo: function () { Data.patch(id, { status: prevStatus, progress: prevProg }); } });
        return;
      }
    }
    var prev = it.progress;
    Data.patch(id, { progress: { s: s, e: e } });
    UI.toast(it.title + ' · S' + s + ' E' + e + ' watched', { undo: function () { Data.patch(id, { progress: prev }); } });
  }

  // ---------- search ----------
  var searchSeq = 0;
  function openSearch(prefill) {
    var panel = UI.openSheet(
      '<div class="search-top"><input id="searchInput" type="search" placeholder="Search movies and TV shows" autocomplete="off" enterkeyhint="search" value="' + esc(prefill || '') + '">' +
      '<button type="button" class="btn ghost" data-act="close">Done</button></div>' +
      '<div class="search-body" id="searchBody"></div>', { className: 'search' });
    var input = $('#searchInput', panel);
    setTimeout(function () { input.focus(); }, 60);
    var t = null;
    input.addEventListener('input', function () { clearTimeout(t); t = setTimeout(function () { runSearch(input.value); }, 260); });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { clearTimeout(t); runSearch(input.value); } });
    runSearch(input.value);
  }
  function runSearch(q) {
    var body = $('#searchBody');
    if (!body) return;
    var seq = ++searchSeq;
    q = (q || '').trim();
    if (!Data.hasTmdb()) {
      // Offline/keyless: search the library only.
      var hits = Data.items().filter(function (i) { return q && norm(i.title).indexOf(norm(q)) >= 0; });
      body.innerHTML = '<p class="s" style="color:var(--mute)">Searching new titles turns on once the movie database is connected. Your library:</p>' +
        (hits.length ? hits.map(function (i) { return resHTML(Object.assign({ key: i.id }, i), i); }).join('') : '');
      return;
    }
    body.innerHTML = '<div class="skeleton" style="height:70px;margin:8px 0"></div><div class="skeleton" style="height:70px;margin:8px 0"></div><div class="skeleton" style="height:70px;margin:8px 0"></div>';
    var p = q ? Data.search(q) : Data.trending();
    p.then(function (res) {
      if (seq !== searchSeq || !$('#searchBody')) return;
      res = (res || []).filter(function (r) { return r.type === 'movie' || r.type === 'tv'; });
      if (!res.length) { body.innerHTML = '<div class="empty"><h2>' + (q ? 'No results' : 'Search for a title') + '</h2><p>' + esc(res.error || (q ? 'Check the spelling or try fewer words.' : '')) + '</p></div>'; return; }
      body.innerHTML = (q ? '' : '<h3 class="section-title" style="margin-top:6px">Trending this week</h3>') +
        res.slice(0, 30).map(function (r) { return resHTML(r, Data.findByTmdb(r.type, r.tmdbId)); }).join('');
      body._results = res;
    }).catch(function (e) {
      if (seq !== searchSeq) return;
      body.innerHTML = '<div class="empty"><h2>Search failed</h2><p>' + esc(e && e.message || 'Check your connection.') + '</p></div>';
    });
  }
  var ICON_PLUS = '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4-6 4z"/></svg>';
  var ICON_CHECK = '<svg viewBox="0 0 24 24"><path d="m4 12 5 5L20 6"/></svg>';
  function resHTML(r, inLib) {
    var key = r.key || (r.type + '-' + r.tmdbId);
    var st = inLib ? inLib.status : '';
    return '<div class="res" data-key="' + esc(key) + '"' + (inLib ? ' data-id="' + esc(inLib.id) + '"' : '') + '>' +
      '<button type="button" class="open" data-open="' + esc(key) + '">' + UI.posterHTML(r, 'w154') +
        '<div style="text-align:left"><div class="t">' + esc(r.title) + '</div>' +
        '<div class="s">' + esc([r.year, r.type === 'tv' ? 'TV show' : 'Movie'].filter(Boolean).join(' · ')) +
        (st ? ' · <span class="state-pill">' + esc(UI.STATUS_LABEL[st]) + '</span>' : '') + '</div>' +
        '<div class="ov">' + esc(r.overview || '') + '</div></div></button>' +
      '<div class="quick">' +
        '<button type="button" data-quick="watchlist" aria-pressed="' + (st === 'watchlist') + '" aria-label="Add ' + esc(r.title) + ' to watchlist" title="Watchlist">' + ICON_PLUS + '</button>' +
        '<button type="button" data-quick="watched" aria-pressed="' + (st === 'watched') + '" aria-label="Mark ' + esc(r.title) + ' watched" title="Watched">' + ICON_CHECK + '</button>' +
      '</div></div>';
  }
  function resultFor(el) {
    var row = el.closest('.res');
    if (!row) return null;
    var body = $('#searchBody');
    var key = row.dataset.key;
    var r = body && body._results ? body._results.filter(function (x) { return (x.key || x.type + '-' + x.tmdbId) === key; })[0] : null;
    if (!r && row.dataset.id) return Data.get(row.dataset.id);
    return r;
  }
  function quickAdd(btn) {
    var r = resultFor(btn);
    if (!r) return;
    var status = btn.dataset.quick;
    var existing = r.id ? r : Data.findByTmdb(r.type, r.tmdbId);
    var prev = existing ? { status: existing.status } : null;
    var it = existing ? (Data.patch(existing.id, { status: status }), Data.get(existing.id)) : Data.add(r, status);
    UI.toast((status === 'watched' ? 'Marked watched: ' : 'Added to watchlist: ') + r.title, {
      undo: function () { if (prev) Data.patch(it.id, prev); else Data.remove(it.id); refreshSearchRow(btn); },
    });
    refreshSearchRow(btn);
  }
  function refreshSearchRow(btn) {
    var row = btn.closest('.res');
    if (!row || !row.isConnected) return;
    var r = resultFor(btn);
    var inLib = r && (r.id ? Data.get(r.id) : Data.findByTmdb(r.type, r.tmdbId));
    var tmp = document.createElement('div');
    tmp.innerHTML = resHTML(r, inLib && !inLib.deleted ? inLib : null);
    row.replaceWith(tmp.firstChild);
  }

  // ---------- settings ----------
  function openSettings() {
    var s = Data.settings();
    var ci = Data.configInfo ? Data.configInfo() : {};
    var ss = Data.syncState ? Data.syncState() : {};
    var imp = Data.importState ? Data.importState() : {};
    var review = Data.items().filter(function (i) { return i.match === 'review' || i.match === 'none'; });
    var all = Data.items();
    var html = '<button type="button" class="close" data-act="close" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>' +
      '<div class="settings">' +
      '<h2>Settings</h2><p>' + all.length + ' titles in your library.</p>' +

      '<h3>Sync</h3>' + syncLine(ss, ci) +

      '<h3>Where you watch</h3><p>Pick the services you pay for. They get highlighted on title pages, and the watchlist gets an “On my services” filter.</p>' +
      '<label for="region">Country</label><select id="region" class="input" style="max-width:240px">' +
        [['US', 'United States'], ['CA', 'Canada'], ['GB', 'United Kingdom'], ['AU', 'Australia'], ['IE', 'Ireland'], ['NZ', 'New Zealand'], ['DE', 'Germany'], ['FR', 'France'], ['ES', 'Spain'], ['IT', 'Italy'], ['NL', 'Netherlands'], ['SE', 'Sweden'], ['MX', 'Mexico'], ['BR', 'Brazil'], ['IN', 'India']]
          .map(function (r) { return '<option value="' + r[0] + '"' + ((s.region || ci.region || 'US') === r[0] ? ' selected' : '') + '>' + r[1] + '</option>'; }).join('') +
      '</select>' +
      '<div id="services" class="toolbar" style="margin-top:12px"><span style="color:var(--dim);font-size:14px">' + (Data.hasTmdb() ? 'Loading services…' : 'Available once the movie database is connected.') + '</span></div>' +

      '<h3>Matches to check</h3>' +
      (review.length ? '<p>These titles were matched with less certainty. Tap one and use “Change match” if it’s wrong.</p><div class="review-list">' +
        review.map(function (i) { return '<button type="button" class="row" data-id="' + esc(i.id) + '">' + UI.posterHTML(i, 'w92') + '<div><div class="t">' + esc(i.title) + '</div><div class="s">' + esc([i.year, i.type === 'tv' ? 'TV' : 'Movie', i.match === 'none' ? 'Not found yet' : 'Please check'].filter(Boolean).join(' · ')) + '</div></div><div class="r">›</div></button>'; }).join('') + '</div>'
        : '<p class="ok">All ' + (imp.matched || all.length) + ' titles are matched.</p>') +

      '<h3>Backup</h3><p>Download your whole library (ratings, notes, dates) as a file, or restore from one.</p>' +
      '<div class="field-row backup-row"><button type="button" class="btn" id="exportBtn">Download backup</button>' +
      '<label class="btn" for="importFile" style="margin:0">Restore from file</label><input type="file" id="importFile" accept=".json,application/json" hidden></div>' +

      '<details style="margin-top:26px"><summary style="cursor:pointer;color:var(--mute);font-weight:600">Advanced</summary>' +
        '<p>The app has its own keys built in. Only fill these in to use different ones.</p>' +
        '<label for="tmdbKey">TMDB key or read access token' + (ci.tmdb ? ' <span class="ok">(built-in key active)</span>' : '') + '</label>' +
        '<input id="tmdbKey" class="input" autocomplete="off" spellcheck="false" placeholder="' + (ci.tmdb ? 'Using built-in key' : 'Paste TMDB key') + '" value="' + esc(s.tmdbKey || '') + '">' +
        '<label for="omdbKey">OMDb key (IMDb & Rotten Tomatoes scores)' + (ci.omdb ? ' <span class="ok">(built-in key active)</span>' : '') + '</label>' +
        '<input id="omdbKey" class="input" autocomplete="off" spellcheck="false" placeholder="' + (ci.omdb ? 'Using built-in key' : 'Paste OMDb key') + '" value="' + esc(s.omdbKey || '') + '">' +
        '<div class="field-row" style="margin-top:10px"><button type="button" class="btn primary" id="saveKeys">Save keys</button></div>' +
        '<label for="ghToken">Sync with your own GitHub gist instead (token with gist access)</label>' +
        '<div class="field-row"><input id="ghToken" class="input" type="password" autocomplete="off" placeholder="' + (s.ghToken ? 'Connected' : 'github_pat_…') + '">' +
        '<button type="button" class="btn" id="ghConnect">Connect</button>' + (s.ghToken ? '<button type="button" class="btn ghost" id="ghDisconnect">Disconnect</button>' : '') + '</div>' +
        '<div class="field-row" style="margin-top:14px"><button type="button" class="btn ghost" id="rematchAll">Re-check unmatched titles</button></div>' +
      '</details>' +

      '<p style="margin-top:30px;font-size:12.5px;color:var(--dim)">Movie and TV data from TMDB (this product uses the TMDB API but is not endorsed or certified by TMDB). Streaming data from JustWatch. Scores via OMDb.</p>' +
      '</div>';
    var panel = UI.openSheet(html, { className: 'settings-panel' });
    loadServices(panel);
    return panel;
  }
  function syncLine(ss, ci) {
    if (!ss || !ss.status || ss.status === 'off') {
      if (ci && ci.repoReady) return '<p>This device isn’t syncing yet. Open your Reel setup link on this device once, or paste the sync token here.</p>' +
        '<div class="field-row"><input id="syncToken" class="input" type="password" autocomplete="off" placeholder="github_pat_…">' +
        '<button type="button" class="btn primary" id="syncTokenSave">Connect</button></div>';
      return '<p>Sync is off. Your library is saved on this device. Use Backup to move it.</p>';
    }
    var where = ss.provider === 'gist' ? 'your GitHub gist' : 'your private GitHub storage';
    if (ss.status === 'error') return '<p class="bad">Sync problem: ' + esc(ss.error || 'unknown') + '</p><button type="button" class="btn" data-act="sync-now">Try again</button>';
    return '<p><span class="ok">●</span> Syncing automatically to ' + where + '. Every device that opens Reel shows the same library.' +
      (ss.last ? ' Last synced ' + esc(new Date(ss.last).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })) + '.' : '') +
      '</p><button type="button" class="btn" data-act="sync-now">Sync now</button>';
  }
  function loadServices(panel) {
    if (!Data.hasTmdb() || !Data.providerList) return;
    var box = $('#services', panel);
    Data.providerList().then(function (list) {
      if (!box.isConnected) return;
      var mine = (Data.settings().myServices || []).map(Number);
      var top = (list || []).slice(0, 40);
      // Keep already-picked services visible even if they're not in the top 40.
      (list || []).forEach(function (p) { if (mine.indexOf(Number(p.id)) >= 0 && top.indexOf(p) < 0) top.push(p); });
      box.innerHTML = top.map(function (p) {
        return '<button type="button" class="chip svc" data-svc="' + esc(p.id) + '" aria-pressed="' + (mine.indexOf(Number(p.id)) >= 0) + '">' +
          (p.logo ? '<img src="' + esc(Data.img(p.logo, 'w45')) + '" alt="" width="20" height="20" style="display:inline-block;vertical-align:-5px;border-radius:5px;margin-right:6px">' : '') + esc(p.name) + '</button>';
      }).join('') || '<span style="color:var(--dim)">No services found for this country.</span>';
    }).catch(function () { if (box.isConnected) box.innerHTML = '<span style="color:var(--dim)">Couldn’t load services.</span>'; });
  }
  function download(name, text) {
    var blob = new Blob([text], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ---------- events ----------
  document.addEventListener('click', function (e) {
    var t = e.target;
    var el;
    if ((el = t.closest('[data-tab]')) && !t.closest('#sheet')) { setTab(el.dataset.tab); return; }
    if ((el = t.closest('[data-plus1]'))) { e.stopPropagation(); e.preventDefault(); plusOne(el.dataset.plus1); return; }
    if ((el = t.closest('[data-dismiss]'))) { Data.dismissAlert(el.dataset.dismiss, el.dataset.kind); render(); return; }
    if ((el = t.closest('[data-act]'))) {
      var act = el.dataset.act;
      if (act === 'close') UI.closeSheet();
      else if (act === 'search') openSearch();
      else if (act === 'retry-import') Data.runImport({ force: true });
      else if (act === 'sync-now') { Data.sync(); setTimeout(function () { if ($('.settings-panel')) { UI.closeSheet(); openSettings(); } }, 1500); }
      return;
    }
    // search sheet
    if ((el = t.closest('[data-quick]'))) { quickAdd(el); return; }
    if ((el = t.closest('[data-open]'))) {
      var r = resultFor(el);
      if (r) Detail.open(r.id ? r.id : r);
      return;
    }
    // settings sheet
    if (t.closest('#exportBtn')) {
      var d = new Date();
      download('reel-backup-' + UI.today() + '.json', Data.exportJSON());
      UI.toast('Backup downloaded');
      return;
    }
    if ((el = t.closest('[data-svc]'))) {
      var id = Number(el.dataset.svc);
      var mine = (Data.settings().myServices || []).map(Number);
      var on = mine.indexOf(id) < 0;
      mine = on ? mine.concat(id) : mine.filter(function (x) { return x !== id; });
      Data.setSettings({ myServices: mine });
      el.setAttribute('aria-pressed', String(on));
      return;
    }
    if (t.closest('#saveKeys')) {
      Data.setSettings({ tmdbKey: $('#tmdbKey').value.trim(), omdbKey: $('#omdbKey').value.trim() });
      UI.toast('Keys saved');
      UI.closeSheet();
      if (Data.hasTmdb()) Data.runImport();
      render();
      return;
    }
    if (t.closest('#ghConnect')) {
      var tok = $('#ghToken').value.trim();
      if (!tok) { UI.toast('Paste a token first'); return; }
      el = t.closest('#ghConnect'); el.disabled = true; el.textContent = 'Connecting…';
      Data.ghConnect(tok).then(function () { UI.toast('Sync connected'); UI.closeSheet(); openSettings(); })
        .catch(function (err) { UI.toast(err && err.message || 'Could not connect'); el.disabled = false; el.textContent = 'Connect'; });
      return;
    }
    if (t.closest('#syncTokenSave')) {
      var stok = $('#syncToken').value.trim();
      if (!stok) { UI.toast('Paste the token first'); return; }
      if (Data.setDeviceSyncToken(stok)) { UI.toast('Sync connected'); UI.closeSheet(); setTimeout(openSettings, 1500); }
      return;
    }
    if (t.closest('#ghDisconnect')) { Data.ghDisconnect(); UI.closeSheet(); openSettings(); return; }
    if (t.closest('#rematchAll')) { Data.runImport({ force: true }); UI.toast('Re-checking titles…'); UI.closeSheet(); return; }
    // library cards / rows (anywhere, incl. settings review list & alerts)
    if ((el = t.closest('.card[data-id], .row[data-id], .alert-open[data-id]')) && !t.closest('.panel.detail, .panel.person')) {
      Detail.open(el.dataset.id);
      return;
    }
    // toolbar
    if (t.closest('#sheet')) return;
    var st = f(ui.tab);
    if ((el = t.closest('[data-type]'))) { st.type = el.dataset.type; saveUI(); render(); return; }
    if ((el = t.closest('[data-view]'))) { st.view = el.dataset.view; saveUI(); render(); return; }
    if ((el = t.closest('[data-chip]')) && !t.closest('#statsRoot')) { st.chips[el.dataset.chip] = !st.chips[el.dataset.chip]; saveUI(); render(); return; }
    if (t.closest('#dirBtn')) { st.dir = st.dir === 'asc' ? 'desc' : 'asc'; saveUI(); render(); return; }
  });
  document.addEventListener('keydown', function (e) {
    var el = e.target.closest && e.target.closest('[data-plus1]');
    if (el && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); plusOne(el.dataset.plus1); return; }
    if (e.key === '/' && !UI.sheetOpen() && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); openSearch(); }
  });
  document.addEventListener('change', function (e) {
    if (e.target.id === 'sort') { var st = f(ui.tab); st.sort = e.target.value; st.dir = (st.sort === 'title') ? 'asc' : 'desc'; saveUI(); render(); }
    if (e.target.id === 'region') { Data.setSettings({ region: e.target.value }); var p = e.target.closest('.panel'); if (p) loadServices(p); }
    if (e.target.id === 'importFile' && e.target.files[0]) {
      var file = e.target.files[0];
      file.text().then(function (txt) {
        try { var n = Data.importJSON(txt); UI.toast('Restored ' + (typeof n === 'number' ? n + ' titles' : 'backup')); UI.closeSheet(); render(); }
        catch (err) { UI.toast('That file isn’t a Reel backup'); }
      });
    }
  });
  document.addEventListener('input', function (e) {
    if (e.target.id === 'filter') {
      f(ui.tab).q = e.target.value;
      clearTimeout(document._ft);
      document._ft = setTimeout(render, 120);
    }
  });
  $('#openSearch').addEventListener('click', function () { openSearch(); });
  $('#fab').addEventListener('click', function () { openSearch(); });
  $('#openSettings').addEventListener('click', openSettings);
  window.addEventListener('hashchange', function () { var h = location.hash.slice(1); if (TABS.indexOf(h) >= 0 && h !== ui.tab) setTab(h); });

  // Re-render on data changes (debounced). Stats re-renders itself.
  var rt = null;
  function soon() {
    clearTimeout(rt);
    rt = setTimeout(function () {
      if (ui.tab === 'stats') { renderBanner(); return; }
      // Don't yank the list from under someone typing in the filter.
      var y = window.scrollY;
      render();
      window.scrollTo(0, y);
    }, 250);
  }
  Data.on('change', soon);
  Data.on('import', renderBanner);
  Data.on('sync', renderBanner);
  Data.on('alerts', soon);

  // ---------- boot ----------
  setTab(ui.tab, { keepScroll: true });
  // Data boots the seed import itself (after the first sync pull, so a second device doesn't re-match).
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });
  }
})();
