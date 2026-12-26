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
  if (typeof ui !== 'object' || Array.isArray(ui)) ui = {};
  // The Home Screen app always starts at the address it was added with, so there the last tab used wins over the one in the address.
  var installed = false;
  try { installed = !!navigator.standalone || matchMedia('(display-mode: standalone)').matches; } catch (e) { /* ignore */ }
  var hashTab = TABS.indexOf(location.hash.slice(1)) >= 0 ? location.hash.slice(1) : '';
  ui.tab = (installed && TABS.indexOf(ui.tab) >= 0 ? ui.tab : hashTab) || (TABS.indexOf(ui.tab) >= 0 ? ui.tab : 'watched');
  if (!ui.f || typeof ui.f !== 'object') ui.f = {};
  function f(tab) {
    var cur = ui.f[tab];
    if (!cur || typeof cur !== 'object' || !cur.chips || typeof cur.chips !== 'object') ui.f[tab] = { type: 'all', sort: SORTS[tab] ? SORTS[tab][0][0] : '', dir: 'desc', view: 'grid', q: '', chips: {} };
    return ui.f[tab];
  }
  function load(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v || d; } catch (e) { return d; } }
  function saveUI() { try { var c = JSON.parse(JSON.stringify(ui)); TABS.forEach(function (t) { if (c.f[t]) c.f[t].q = ''; }); localStorage.setItem('reel.ui', JSON.stringify(c)); } catch (e) {} }

  // ---------- helpers ----------
  function itemsFor(tab) {
    var stopped = tab === 'watching' && !!f(tab).chips.stopped;
    return Data.items().filter(function (i) { return i.status === tab && (tab !== 'watching' || !!i.stopped === stopped); });
  }
  var LETTERS = { 'ø': 'o', 'ł': 'l', 'æ': 'ae', 'œ': 'oe', 'ß': 'ss', 'đ': 'd', 'ð': 'd', 'þ': 'th', 'ı': 'i', '&': ' and ', '²': '2', '³': '3' };
  // Forgiving text: no accents, case, apostrophes or punctuation ("Schindler’s List" = "schindlers list").
  function norm(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[øłæœßđðþı&²³]/g, function (c) { return LETTERS[c]; })
      .replace(/['’‘`´ʼ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }
  var MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  function monthWords(d) { return d ? MONTHS[+d.slice(5, 7) - 1] + ' ' + d.slice(0, 4) : ''; }
  var hayCache = new WeakMap();
  // Everything the filter box looks at: title, year, genres, notes and the months it was watched ("april 2026").
  function hay(i) {
    var key = i.updatedAt + '|' + i.metaAt, c = hayCache.get(i);
    if (c && c.key === key) return c;
    var t = norm(i.title), dates = [i.watchedOn].concat(i.rewatches || []).filter(Boolean);
    c = { key: key, title: t, tight: t.replace(/ /g, ''), dates: dates,
      all: [t, i.year || '', norm((i.genres || []).join(' ')), norm(i.notes), dates.map(monthWords).join(' ')].join(' ') };
    hayCache.set(i, c);
    return c;
  }
  function matches(i, raw) {
    var q = norm(raw);
    if (!q) return true;
    var h = hay(i), ym = /^\s*(\d{4}-\d{2}(-\d{2})?)\s*$/.exec(raw);
    if (ym) return h.dates.some(function (d) { return d.indexOf(ym[1]) === 0; });
    var my = new RegExp('\\b(?:(' + MONTHS.join('|') + ') (\\d{4})|(\\d{4}) (' + MONTHS.join('|') + '))\\b').exec(q);
    if (my && h.all.indexOf((my[1] || my[4]) + ' ' + (my[2] || my[3])) < 0) return false;
    return h.tight.indexOf(q.replace(/ /g, '')) >= 0 && (q.length > 4 || h.title.indexOf(q) >= 0) || q.split(' ').every(function (w) { return h.all.indexOf(w) >= 0; });
  }
  function len(i) {
    if (i.type === 'movie') return i.runtime || 0;
    return (i.episodes || 0) * (i.epRuntime || 0);
  }
  function startOf(i) { return i.startedAt || (i.startedOn ? Date.parse(i.startedOn + 'T00:00') : 0) || i.addedAt || 0; }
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
      case 'added': fn = ui.tab === 'watching' ? function (a, b) { return d * (startOf(a) - startOf(b)) || d * ((a.addedAt || 0) - (b.addedAt || 0)) || byTitle(a, b); }
        : function (a, b) { return d * ((a.addedAt || 0) - (b.addedAt || 0)) || byTitle(a, b); }; break;
      case 'title': fn = function (a, b) { return d * byTitle(a, b); }; break;
      case 'year': fn = function (a, b) {
        if (!a.year !== !b.year) return a.year ? -1 : 1;
        return d * ((a.year || 0) - (b.year || 0)) || byTitle(a, b); }; break;
      case 'runtime': fn = function (a, b) {
        var la = len(a), lb = len(b);
        if (!la !== !lb) return la ? -1 : 1;
        return d * (la - lb) || byTitle(a, b); }; break;
      default: fn = byTitle;
    }
    return arr.sort(fn);
  }

  // ---------- render ----------
  var main = $('#main');
  var scrolls = {}; // where each tab was left
  function setTab(tab, opts) {
    if (TABS.indexOf(tab) < 0) tab = 'watched';
    var changed = ui.tab !== tab;
    if (changed) scrolls[ui.tab] = window.scrollY;
    else if (opts && opts.tapped) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    ui.tab = tab; saveUI();
    $$('[data-tab]').forEach(function (b) { if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    if (location.hash.slice(1) !== tab) { try { history.replaceState(null, '', '#' + tab); } catch (e) {} }
    render();
    if (changed && !(opts && opts.keepScroll)) window.scrollTo(0, scrolls[tab] || 0);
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
    if (tab === 'watching') {
      c.push(['fav', 'Favorites']);
      if (f(tab).chips.stopped || Data.items().some(function (i) { return i.status === 'watching' && i.stopped; })) c.push(['stopped', 'Stopped']);
    }
    return c;
  }

  function filtered(tab) {
    var st = f(tab);
    var my = (Data.settings().myServices || []).map(Number);
    var arr = itemsFor(tab).filter(function (i) {
      if (st.type !== 'all' && i.type !== st.type) return false;
      if (st.chips.unrated && i.rating) return false;
      if (st.chips.nodate && i.watchedOn) return false;
      if (st.chips.fav && !i.favorite) return false;
      if (st.chips.streaming && !(i.streamIds && i.streamIds.length)) return false;
      if (st.chips.mine && my.length && !(i.streamIds || []).some(function (p) { return my.indexOf(Number(p)) >= 0; })) return false;
      return matches(i, st.q);
    });
    return sortItems(arr, st.sort || 'title', st.dir);
  }

  var ICON_GRID = '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg>';
  var ICON_LIST = '<svg viewBox="0 0 24 24"><path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/></svg>';
  var ICON_DIR = { desc: '<svg viewBox="0 0 24 24"><path d="M12 5v14M6 13l6 6 6-6"/></svg>', asc: '<svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg>' };

  // Replace a block only when its HTML changed; keeps sideways scroll, keyboard focus and the text cursor.
  function setBlock(el, html) {
    if (el._h === html) return;
    var ae = document.activeElement, sel = ae && el.contains(ae) ? focusSel(ae) : '';
    var pos = ae && ae.id === 'filter' ? [ae.selectionStart, ae.selectionEnd] : null;
    var row = $('.chips-row, .alerts', el), left = row ? row.scrollLeft : 0;
    el.innerHTML = html; el._h = html;
    if (left && (row = $('.chips-row, .alerts', el))) row.scrollLeft = left;
    var fi = $('#filter', el);
    if (fi) fi.value = f(ui.tab).q;
    if (sel) {
      var t = $(sel, el);
      if (t) { t.focus({ preventScroll: true }); if (pos) { try { t.setSelectionRange(pos[0], pos[1]); } catch (e) { /* ignore */ } } }
    }
  }
  function focusSel(el) {
    if (el.id) return '#' + el.id;
    var a = ['data-plus1', 'data-type', 'data-view', 'data-chip', 'data-dismiss', 'data-id'].filter(function (k) { return el.hasAttribute(k); })[0];
    return a ? '[' + a + '="' + CSS.escape(el.getAttribute(a)) + '"]' : '';
  }
  // Update the grid / list card by card, so unchanged posters don't flicker and a click is never lost to a redraw.
  function setList(box, cls, parts) {
    if (box.className !== cls || !box._m) { box.innerHTML = ''; box._m = {}; box.className = cls; }
    var old = box._m, next = {}, fresh = parts.filter(function (p) { return !old[p.id] || old[p.id].h !== p.h; });
    if (fresh.length) {
      var tmp = document.createElement('template');
      tmp.innerHTML = fresh.map(function (p) { return p.h; }).join('');
      var nodes = Array.prototype.slice.call(tmp.content.children);
      fresh.forEach(function (p, i) { p.node = nodes[i]; });
    }
    var ae = document.activeElement, sel = ae && box.contains(ae) ? focusSel(ae) : '', cur = box.firstChild;
    parts.forEach(function (p) {
      var o = old[p.id], node = p.node || o.node;
      if (p.node && o) { // same title, new content: its poster is already on screen, don't fade it in again
        var was = $('img.ok', o.node), im = $('.poster img', node);
        if (was && im && was.getAttribute('src') === im.getAttribute('src')) im.classList.add('ok');
      }
      next[p.id] = { h: p.h, node: node };
      if (p.node && o && o.node === cur) { cur = cur.nextSibling; box.removeChild(o.node); }
      if (node === cur) cur = cur.nextSibling; else box.insertBefore(node, cur);
    });
    while (cur) { var n = cur.nextSibling; box.removeChild(cur); cur = n; }
    box._m = next;
    if (sel && document.activeElement !== ae) { var t = $(sel, box); if (t) t.focus({ preventScroll: true }); }
  }

  function renderLibrary(tab) {
    var st = f(tab);
    if (st.chips.stopped && !Data.items().some(function (i) { return i.status === 'watching' && i.stopped; })) st.chips.stopped = false;
    var all = itemsFor(tab);
    var sorts = SORTS[tab];
    if (!sorts.some(function (s) { return s[0] === st.sort; })) st.sort = sorts[0][0];
    var list = filtered(tab);
    var counts = { all: all.length, movie: 0, tv: 0 };
    all.forEach(function (i) { counts[i.type] = (counts[i.type] || 0) + 1; });
    if (!$('#libList', main)) main.innerHTML = '<div id="libHead"></div><div id="libAlerts"></div><div id="libTools"></div><div id="libList"></div>';

    setBlock($('#libHead'), '<div class="page-head"><h1>' + TITLES[tab] + '<span class="count">' + (list.length < all.length ? list.length + ' of ' : '') + all.length + '</span></h1></div>');
    setBlock($('#libAlerts'), alertsHTML(tab));
    var html = '<div class="toolbar lib-tools">' +
      '<div class="seg type-seg" role="group" aria-label="Type">' +
        [['all', 'All'], ['movie', 'Movies'], ['tv', 'TV']].map(function (t) {
          return '<button type="button" data-type="' + t[0] + '" aria-pressed="' + (st.type === t[0]) + '">' + t[1] + ' <small>' + (counts[t[0]] || 0) + '</small></button>';
        }).join('') + '</div>' +
      '<input id="filter" class="filter-input" type="search" placeholder="Filter titles, genres, notes" aria-label="Filter this list" autocomplete="off">' +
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
    var tools = $('#libTools');
    if (tools._tab !== tab) { tools._h = null; tools._tab = tab; $('#libList')._m = null; }
    setBlock(tools, html);

    var box = $('#libList');
    if (!list.length) {
      box._m = null; box.className = '';
      box.innerHTML = !all.length ? emptyHTML(tab) : '<div class="empty"><h2>Nothing matches</h2><p>Try a different filter.</p><p><button type="button" class="btn" data-act="clear-filters">Clear filters</button></p></div>';
    } else if (st.view === 'list') setList(box, 'list', list.map(function (i) { return { id: i.id, h: rowHTML(i) }; }));
    else setList(box, 'grid', list.map(function (i) { return { id: i.id, h: libCardHTML(i, tab) }; }));
  }

  function progressText(i) { return i.progress ? 'S' + i.progress.s + ' · E' + i.progress.e : 'Not started'; }
  // "3 to watch", "Next Tue", "Caught up"
  function leftText(i, info) {
    if (i.stopped) return 'Stopped';
    if (!info.known) return i.progress ? '' : 'Not started';
    if (info.left) return info.left + ' to watch';
    if (info.upcoming) return 'Next ' + dayText(info.upcoming.date);
    return !info.aired ? 'Nothing out yet' : info.canFinish ? 'All watched' : 'Caught up';
  }
  function dayText(date) {
    var p = date.split('-'), t = UI.today().split('-');
    var d = new Date(+p[0], +p[1] - 1, +p[2]), days = Math.round((d - new Date(+t[0], +t[1] - 1, +t[2])) / 864e5);
    return days === 0 ? 'today' : days === 1 ? 'tomorrow' : days > 0 && days < 7 ? d.toLocaleDateString('en-US', { weekday: 'short' }) : UI.fmtDate(date, { short: true });
  }
  UI.leftText = leftText; UI.dayText = dayText;
  // The +1 / Finish button of a show in progress ('' when there is nothing to tick off)
  function plusHTML(i, info) {
    if (i.stopped || (!info.next && !info.canFinish)) return '';
    var fin = !info.next;
    return '<button type="button" class="plus1' + (fin ? ' fin' : '') + '" data-plus1="' + esc(i.id) + '" aria-label="' +
      (fin ? 'Finished ' + esc(i.title) + ', mark as watched' : 'Mark season ' + info.next.s + ' episode ' + info.next.e + ' of ' + esc(i.title) + ' watched') + '">' + (fin ? 'Finish' : '+1 ep') + '</button>';
  }
  function libCardHTML(i, tab) {
    var under, overlay = '', wrap = '', label = '';
    if (tab === 'watched') {
      under = (i.rating ? UI.starsHTML(i.rating) : '<span style="color:var(--dim)">Unrated</span>') +
        '<span class="d">' + esc(i.watchedOn ? UI.fmtDate(i.watchedOn) : 'No date') + '</span>';
      label = i.watchedOn ? 'watched ' + UI.fmtDate(i.watchedOn) : '';
    } else if (tab === 'watching' && i.type === 'tv') {
      var info = Data.tv(i);
      under = '<span>' + esc(leftText(i, info) || progressText(i)) + '</span>';
      label = progressText(i) + ', ' + leftText(i, info);
      overlay = '<div class="progress"><span>' + esc(progressText(i)) + '</span></div>';
      wrap = plusHTML(i, info);
    } else {
      var soon = i.type === 'movie' && i.releaseDate > UI.today();
      under = '<span>' + esc(soon ? 'Out ' + UI.fmtDate(i.releaseDate, { short: true }) : i.year || '') + '</span>' + (i.rating ? UI.starsHTML(i.rating) : '');
    }
    if (i.match === 'review' || i.match === 'none') overlay += '<span class="badge warn check" title="Check this match">?</span>';
    var card = UI.cardHTML(i, { under: under, overlay: overlay, label: label });
    // the button sits next to the card, not inside it: a button can't contain another button
    return wrap ? '<div class="card-w">' + card + '<div class="card-ov">' + wrap + '</div></div>' : card;
  }
  function rowHTML(i) {
    var bits = [i.year, i.type === 'tv' ? 'TV' + (i.seasons ? ' · ' + i.seasons + ' season' + (i.seasons > 1 ? 's' : '') : '') : (UI.fmtRuntime(i.runtime) || 'Movie')]
      .concat((i.genres || []).slice(0, 2)).filter(Boolean);
    var right = '', wrap = '';
    if (i.status === 'watched') right = (i.rating ? UI.starsHTML(i.rating) : '<span style="color:var(--dim)">Unrated</span>') +
      '<span>' + [i.watchedOn ? UI.fmtDate(i.watchedOn, { short: true }) : '', (i.rewatches || []).length ? (i.rewatches.length + 1) + '×' : ''].filter(Boolean).join(' · ') + '</span>';
    else if (i.status === 'watching' && i.type === 'tv') {
      var info = Data.tv(i);
      right = '<span class="pr">' + esc(progressText(i)) + '</span><span>' + esc(leftText(i, info)) + '</span>';
      wrap = plusHTML(i, info);
    } else if (i.type === 'movie' && i.releaseDate > UI.today()) right = '<span>Out ' + esc(UI.fmtDate(i.releaseDate, { short: true })) + '</span>';
    else if (i.rating) right = UI.starsHTML(i.rating);
    var row = '<button type="button" class="row" data-id="' + esc(i.id) + '">' + UI.posterHTML(i, 'w154') +
      '<div><div class="t">' + esc(i.title) + (i.favorite ? ' <span style="color:#ff5d7a">♥</span>' : '') + '</div><div class="s">' + esc(bits.join(' · ')) + '</div>' +
      (i.notes ? '<div class="s" style="color:var(--dim);display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden">“' + esc(i.notes) + '”</div>' : '') +
      '</div><div class="r">' + right + '</div></button>';
    return wrap ? '<div class="row-w">' + row + wrap + '</div>' : row;
  }
  function emptyHTML(tab) {
    var msg = {
      watchlist: ['Your watchlist is empty', 'Find something and tap the bookmark to save it for later.'],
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
      return !!it && it.status === tab;
    });
    if (!list.length) return '';
    return '<div class="alerts">' + list.slice(0, 30).map(function (a) {
      var it = Data.get(a.itemId || a.id);
      return '<div class="alert">' +
        '<button type="button" class="alert-open" data-id="' + esc(it.id) + '">' + UI.posterHTML(it, 'w92') +
        '<span><b>' + esc(it.title) + '</b><span>' + esc(UI.alertText(a, it.title)) + '</span></span></button>' +
        '<button type="button" class="alert-x" data-dismiss="' + esc(a.id) + '" data-kind="' + esc(a.kind) + '" aria-label="Dismiss">✕</button></div>';
    }).join('') + '</div>';
  }

  // ---------- banner (import progress, notices) ----------
  function renderBanner() {
    var b = $('#banner');
    var s = Data.importState ? Data.importState() : {};
    var html = '', bad = Data.storageProblem ? Data.storageProblem() : '';
    if (bad === 'full') {
      html = '<div class="notice"><p><b>This device is out of storage.</b> New changes ' + ((Data.syncState() || {}).status === 'off' ? 'won’t be kept after you close Reel. Download a backup now, then free up space.' : 'are still being synced, but not saved here. Free up some space on this device.') + '</p><button type="button" class="btn" id="exportBtn">Download backup</button></div>';
    } else if (bad === 'corrupt') {
      html = '<div class="notice"><p><b>The library saved on this device couldn’t be read.</b> ' + ((Data.syncState() || {}).status === 'off' ? 'Restore your latest backup in Settings.' : 'It’s being loaded again from your synced copy.') + '</p></div>';
    } else if (!Data.hasTmdb()) {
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
    var info = Data.tv(it), snap = Data.snapshot(id), undo = { undo: function () { Data.restore(id, snap); } };
    if (!info.next) {
      if (Date.now() - (UI.plusAt || 0) < 600) return; // the second half of a double tap on +1
      if (!info.canFinish) { UI.toast(info.upcoming ? 'You’re caught up. Next episode ' + dayText(info.upcoming.date) : 'You’re caught up'); return; }
      Data.patch(id, { status: 'watched' });
      UI.toast('Finished ' + it.title, undo);
      return;
    }
    UI.plusAt = Date.now();
    it = Data.patch(id, { progress: info.next });
    var now = Data.tv(it);
    UI.toast(it.title + ' · S' + info.next.s + ' E' + info.next.e + ' watched' + (now.known && !now.left ? (it.ended ? '. That’s the finale!' : '. You’re caught up') : ''), undo);
  }

  // ---------- search ----------
  var searchSeq = 0;
  var lastSearch = null; // {q, res, top}: to return to the results after looking at one of them
  var searchTyped = false; // the box says something the results don't answer yet
  function openSearch(prefill, back) {
    var panel = UI.openSheet(
      '<div class="search-top"><input id="searchInput" type="search" placeholder="Movies, TV shows, people" aria-label="Search movies, TV shows and people" autocomplete="off" enterkeyhint="search" value="' + esc(prefill || '') + '">' +
      '<button type="button" class="btn ghost" data-act="close">Done</button></div>' +
      '<div class="search-body" id="searchBody"></div>', { className: 'search', label: 'Search' });
    var input = $('#searchInput', panel);
    var t = null;
    input.addEventListener('input', function () { clearTimeout(t); searchTyped = true; t = setTimeout(function () { runSearch(input.value); }, 260); });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { clearTimeout(t); runSearch(input.value); input.blur(); } }); // blur: hides the phone keyboard
    if (back) { ++searchSeq; showResults($('#searchBody'), back.q, back.res); panel.scrollTop = back.top;
      var was = back.key && $('#searchBody .res[data-key="' + CSS.escape(back.key) + '"] .open');
      if (was) was.focus({ preventScroll: true });
      if (back.typed) runSearch(back.q);
      return;
    }
    setTimeout(function () { input.focus(); }, 60);
    runSearch(input.value);
  }
  // Open something from the results; closing it leads back to them.
  function fromSearch(open, key) {
    var body = $('#searchBody'), panel = body && body.closest('.panel');
    var keep = body && body._results ? { q: $('#searchInput').value.trim(), res: body._results, top: panel.scrollTop, key: key, typed: searchTyped } : null;
    open(keep ? function () { openSearch(keep.q, keep); } : null);
  }
  function runSearch(q) {
    var body = $('#searchBody');
    if (!body) return;
    var seq = ++searchSeq;
    searchTyped = false;
    q = (q || '').trim();
    if (!Data.hasTmdb()) {
      // Offline/keyless: search the library only.
      var hits = Data.items().filter(function (i) { return q && norm(i.title).indexOf(norm(q)) >= 0; });
      body.innerHTML = '<p class="s" style="color:var(--mute)">Searching new titles turns on once the movie database is connected. Your library:</p>' +
        (hits.length ? hits.map(function (i) { return resHTML(Object.assign({ key: i.id }, i), i); }).join('') : '');
      return;
    }
    body._results = null;
    body.innerHTML = '<div class="skeleton" style="height:70px;margin:8px 0"></div><div class="skeleton" style="height:70px;margin:8px 0"></div><div class="skeleton" style="height:70px;margin:8px 0"></div>';
    function failed(msg) {
      body.innerHTML = '<div class="empty"><h2>Search isn’t working right now</h2><p>' + esc(msg || 'Check your connection.') + '</p><p><button type="button" class="btn" data-act="retry-search">Try again</button></p></div>';
    }
    (q ? Data.search(q) : Data.trending()).then(function (res) {
      if (seq !== searchSeq || !body.isConnected) return;
      if (res && res.error && !res.length) return failed(res.error);
      showResults(body, q, res || []);
    }).catch(function (e) {
      if (seq === searchSeq && body.isConnected) failed(e && e.message);
    });
  }
  function showResults(body, q, res) {
    if (!res.length) { body.innerHTML = '<div class="empty"><h2>' + (q ? 'No results' : 'Search for a title') + '</h2><p>' + (q ? 'Check the spelling or try fewer words.' : '') + '</p></div>'; return; }
    body.innerHTML = (q ? '' : '<h3 class="section-title" style="margin-top:6px">Trending this week</h3>') +
      res.slice(0, 30).map(function (r) { return r.type === 'person' ? personHTML(r) : resHTML(r, Data.findByTmdb(r.type, r.tmdbId)); }).join('');
    body._results = res;
  }
  var ICON_PLUS = '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4-6 4z"/></svg>';
  var ICON_CHECK = '<svg viewBox="0 0 24 24"><path d="m4 12 5 5L20 6"/></svg>';
  function personHTML(r) {
    return '<div class="res" data-key="' + esc(r.key) + '"><button type="button" class="open" data-open="' + esc(r.key) + '">' + UI.posterHTML(r, 'w185') +
      '<div style="text-align:left"><div class="t">' + esc(r.title) + '</div><div class="s">' + esc(['Person', r.knownFor].filter(Boolean).join(' · ')) + '</div>' +
      '<div class="ov">' + esc(r.titles.length ? 'Known for ' + r.titles.join(', ') : '') + '</div></div></button></div>';
  }
  function resHTML(r, inLib) {
    var key = r.key || (r.type + '-' + r.tmdbId);
    var st = inLib ? inLib.status : '';
    var soon = r.type === 'movie' && r.releaseDate > UI.today() ? 'Out ' + UI.fmtDate(r.releaseDate) : r.year;
    return '<div class="res" data-key="' + esc(key) + '"' + (inLib ? ' data-id="' + esc(inLib.id) + '"' : '') + '>' +
      '<button type="button" class="open" data-open="' + esc(key) + '">' + UI.posterHTML(r, 'w154') +
        '<div style="text-align:left"><div class="t">' + esc(r.title) + '</div>' +
        '<div class="s">' + esc([soon, r.type === 'tv' ? 'TV show' : 'Movie'].filter(Boolean).join(' · ')) +
        (st ? ' · <span class="state-pill">' + esc(UI.STATUS_LABEL[st]) + '</span>' : '') + '</div>' +
        '<div class="ov">' + esc(r.overview || '') + '</div></div></button>' +
      '<div class="quick">' +
        '<button type="button" data-quick="watchlist" aria-pressed="' + (st === 'watchlist') + '" aria-label="Add ' + esc(r.title) + ' to watchlist" title="Watchlist">' + ICON_PLUS + '</button>' +
        '<button type="button" data-quick="watched" aria-pressed="' + (st === 'watched') + '" aria-label="Mark ' + esc(r.title) + ' watched" title="Watched">' + ICON_CHECK + '</button>' +
      '</div></div>';
  }
  function resultFor(row) {
    if (!row) return null;
    var body = $('#searchBody');
    var key = row.dataset.key;
    var r = body && body._results ? body._results.filter(function (x) { return (x.key || x.type + '-' + x.tmdbId) === key; })[0] : null;
    if (!r && row.dataset.id) return Data.get(row.dataset.id);
    return r;
  }
  function quickAdd(btn) {
    var row = btn.closest('.res'), r = resultFor(row);
    if (!r) return;
    var status = btn.dataset.quick, key = row.dataset.key;
    var existing = r.id ? Data.get(r.id) : Data.findByTmdb(r.type, r.tmdbId);
    if (existing && existing.status === status) { // second tap of a double tap: keep the first tap's Undo on screen
      if (!$('#toast').classList.contains('on')) UI.toast(status === 'watched' ? 'Already watched. Open it to log a rewatch.' : 'Already on your watchlist');
      return;
    }
    UI.addTitle(r, status, existing, function () { refreshSearchRow(key); });
    refreshSearchRow(key);
  }
  // Add or move a title with a toast that explains what happened and undoes all of it. Shared with the title page.
  UI.addTitle = function (r, status, existing, onUndo) {
    var gone = existing ? null : Data.findRemoved(r.type, r.tmdbId);
    var snap = existing ? Data.snapshot(existing.id) : gone ? Data.snapshot(gone.id, true) : null;
    var it = existing ? Data.patch(existing.id, { status: status }) : Data.add(r, status);
    if (!it) return null;
    var id = it.id, isToday = status === 'watched' && it.watchedOn === UI.today() && !(snap && snap.watchedOn === it.watchedOn);
    var kept = gone && (gone.rating || gone.notes);
    var msg = status === 'watchlist' ? 'Added to watchlist: ' : status === 'watching' ? 'Started watching: ' : isToday ? 'Watched today: ' : 'Marked watched: ';
    var back = snap && snap.watchedOn === UI.today() && it.watchedOn !== snap.watchedOn; // it was a wrong tap
    UI.toast(msg + it.title + (back ? '. Today’s watch was taken off' : '') + (kept ? ', with your earlier ' + [gone.rating ? 'rating' : '', gone.notes ? 'notes' : ''].filter(Boolean).join(' and ') : ''), {
      undo: function () { if (snap) Data.restore(id, snap); else Data.remove(id); if (onUndo) onUndo(); },
      action: isToday ? { label: snap && snap.watchedOn ? 'Not today' : 'No date', run: function () {
        // seen it, but not today: leave the date out (or put the earlier one back)
        Data.patch(id, { watchedOn: (snap && snap.watchedOn) || '', rewatches: (snap && snap.rewatches) || [] });
        UI.toast(snap && snap.watchedOn ? 'Kept the earlier date' : 'Saved without a date. You can add one on its page.');
      } } : null,
    });
    return it;
  };
  function refreshSearchRow(key) {
    var row = $('#searchBody .res[data-key="' + CSS.escape(key) + '"]');
    if (!row) return;
    var r = resultFor(row);
    if (!r) return;
    var inLib = r.id ? Data.get(r.id) : Data.findByTmdb(r.type, r.tmdbId);
    var tmp = document.createElement('div');
    tmp.innerHTML = resHTML(r, inLib && !inLib.deleted ? inLib : null);
    var had = row.contains(document.activeElement) && document.activeElement.dataset.quick, nr = tmp.firstChild;
    var was = $('img.ok', row), im = $('.poster img', nr);
    if (was && im) im.classList.add('ok');
    row.replaceWith(nr);
    if (had) $('[data-quick=' + had + ']', nr).focus({ preventScroll: true });
  }

  // ---------- settings ----------
  function openSettings() {
    var s = Data.settings();
    var ci = Data.configInfo ? Data.configInfo() : {};
    var ss = Data.syncState ? Data.syncState() : {};
    var imp = Data.importState ? Data.importState() : {};
    var review = Data.items().filter(function (i) { return i.match === 'review' || (i.match === 'none' && !imp.running); });
    var all = Data.items();
    var html = '<div class="sbar"><button type="button" class="close" data-act="close" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>' +
      '<div class="settings">' +
      '<h2>Settings</h2><p>' + all.length + ' titles in your library.</p>' +

      '<h3>Sync</h3><div id="syncBox">' + syncLine(ss, ci) + '</div>' +

      '<h3>Where you watch</h3><p>Pick the services you pay for. They get highlighted on title pages, and the watchlist gets an “On my services” filter.</p>' +
      '<label for="region">Country</label><select id="region" class="input" style="max-width:240px">' +
        [['US', 'United States'], ['CA', 'Canada'], ['GB', 'United Kingdom'], ['AU', 'Australia'], ['IE', 'Ireland'], ['NZ', 'New Zealand'], ['DE', 'Germany'], ['FR', 'France'], ['ES', 'Spain'], ['IT', 'Italy'], ['NL', 'Netherlands'], ['SE', 'Sweden'], ['MX', 'Mexico'], ['BR', 'Brazil'], ['IN', 'India']]
          .map(function (r) { return '<option value="' + r[0] + '"' + ((s.region || ci.region || 'US') === r[0] ? ' selected' : '') + '>' + r[1] + '</option>'; }).join('') +
      '</select>' +
      '<div id="services" class="toolbar" style="margin-top:12px"><span style="color:var(--dim);font-size:14px">' + (Data.hasTmdb() ? 'Loading services…' : 'Available once the movie database is connected.') + '</span></div>' +

      '<h3>Matches to check</h3>' +
      (review.length ? '<p>These titles were matched with less certainty. Tap one to say it’s right or change it.</p><div class="review-list">' +
        review.map(function (i) { return '<button type="button" class="row" data-id="' + esc(i.id) + '">' + UI.posterHTML(i, 'w92') + '<div><div class="t">' + esc(i.title) + '</div><div class="s">' + esc([i.year, i.type === 'tv' ? 'TV' : 'Movie', i.match === 'none' ? 'Not found yet' : 'Please check'].filter(Boolean).join(' · ')) + '</div></div><div class="r">›</div></button>'; }).join('') + '</div>'
        : imp.running ? '<p>Still loading details for your titles.</p>' : !all.length ? '<p>Nothing to check.</p>'
        : '<p class="ok">' + (all.length === 1 ? 'Your title is matched.' : 'All ' + all.length + ' titles are matched.') + '</p>') +

      '<h3>Backup</h3><p>Download your whole library (ratings, notes, dates) as a file, or restore from one.</p>' +
      '<div class="field-row backup-row"><button type="button" class="btn" id="exportBtn">Download backup</button>' +
      '<button type="button" class="btn" id="importBtn">Restore from file</button><input type="file" id="importFile" accept=".json,application/json" aria-label="Backup file" hidden></div>' +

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
    var panel = UI.openSheet(html, { className: 'settings-panel', label: 'Settings' });
    loadServices(panel);
    return panel;
  }
  function tokenRow(label) {
    return '<div class="field-row"><input id="syncToken" class="input" type="password" autocomplete="off" aria-label="Sync token" placeholder="github_pat_…">' +
      '<button type="button" class="btn primary" id="syncTokenSave">' + label + '</button></div>';
  }
  function syncLine(ss, ci) {
    if (!ss || !ss.status || ss.status === 'off') {
      if (ci && ci.repoReady) return '<p>This device isn’t syncing yet. Open your Reel setup link on this device once, or paste the sync token here.</p>' + tokenRow('Connect');
      return '<p>Sync is off. Your library is saved on this device. Use Backup to move it.</p>';
    }
    var where = ss.provider === 'gist' ? 'your GitHub gist' : 'your private GitHub storage';
    if (ss.status === 'error') {
      var damaged = /damaged/.test(ss.error || ''), token = ss.provider === 'github-repo' && [401, 403, 404].indexOf(ss.code) >= 0; // 429 = just busy
      return '<p><span class="bad">Sync problem: ' + esc(ss.error || 'unknown') + '</span></p><p>Everything you change is still saved on this device.</p>' +
        '<div class="field-row"><button type="button" class="btn" data-act="sync-now">Try again</button>' +
        (damaged ? '<button type="button" class="btn" data-act="sync-force">Replace it with this device’s library</button>' : '') + '</div>' +
        (token ? '<p style="margin-top:14px">If the token expired, paste a new one:</p>' + tokenRow('Use this token') : '');
    }
    return '<p><span class="ok">●</span> Syncing automatically to ' + where + '. Every device that opens Reel shows the same library.' +
      (ss.last ? ' Last synced ' + esc(new Date(ss.last).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })) + '.' : '') +
      '</p><button type="button" class="btn" data-act="sync-now"' + (ss.status === 'busy' ? ' disabled' : '') + '>' + (ss.status === 'busy' ? 'Syncing…' : 'Sync now') + '</button>';
  }
  // Refresh only the sync lines, so nothing else that's open or being typed in Settings is touched.
  function paintSync() {
    var box = $('#syncBox'), tok = $('#syncToken');
    if (!box || (tok && (tok.value || document.activeElement === tok))) return;
    var html = syncLine(Data.syncState(), Data.configInfo());
    if (box._h === html) return;
    var had = document.activeElement && box.contains(document.activeElement);
    box.innerHTML = html; box._h = html;
    if (had) { var b = $('[data-act=sync-now]', box); if (b) { b.disabled = false; b.focus({ preventScroll: true }); } }
  }
  // ---------- restore ----------
  function count(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function restoreFile(txt) {
    var p;
    try { p = Data.previewBackup(txt); } catch (err) { UI.toast('That file isn’t a Reel backup'); return; }
    if (!p.changed && !p.removed) return doRestore(txt, 'merge');
    var day = /^\d{4}-\d{2}-\d{2}T/.test(p.exportedAt) ? new Date(p.exportedAt) : null;
    var diffs = [p.changed ? count(p.changed, 'title') + (p.changed === 1 ? ' is' : ' are') + ' different from now' : '', p.removed ? 'you removed ' + p.removed + ' of them since' : '',
      p.missing ? p.missing + (p.missing === 1 ? ' isn’t' : ' aren’t') + ' in your library' : ''].filter(Boolean);
    UI.openSheet('<div class="sbar"><button type="button" class="close" data-act="close" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>' +
      '<div class="settings"><h2>Restore backup</h2><p>' + (day ? 'From ' + esc(day.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })) + ', with ' : 'It has ') + count(p.total, 'title') + '. Of those, ' + diffs.join(', ') + '.</p>' +
      '<h3>Go back to this backup</h3><p>Ratings, notes, dates and lists become what they were. Titles you added since then stay.</p><button type="button" class="btn primary" data-restore="replace">Go back to this backup</button>' +
      '<h3>Only fill in what’s missing</h3><p>Your newer changes stay, and titles you removed stay removed.</p><button type="button" class="btn" data-restore="merge">Fill in what’s missing</button></div>',
      { className: 'settings-panel', label: 'Restore backup', onBack: openSettings }).addEventListener('click', function (e) {
        var b = e.target.closest('[data-restore]');
        if (b) doRestore(txt, b.dataset.restore);
      });
  }
  function doRestore(txt, mode) {
    var before = Data.libraryCopy(), s = Data.settings(), was = { region: s.region, myServices: s.myServices }, n;
    try { n = Data.importJSON(txt, mode); } catch (err) { UI.toast('That file isn’t a Reel backup'); return; }
    var after = Data.libraryCopy();
    UI.closeSheet(); render();
    UI.toast(!n ? 'Everything in that backup is already here' : mode === 'replace' ? 'Back to that backup: ' + count(n, 'title') + ' changed' : 'Restored ' + count(n, 'title'),
      n ? { undo: function () { Data.putLibrary(before, after); Data.setSettings(was); } } : {});
  }
  function loadServices(panel) {
    if (!Data.hasTmdb() || !Data.providerList) return;
    var box = $('#services', panel), region = Data.settings().region;
    Data.providerList().then(function (list) {
      if (!box.isConnected || Data.settings().region !== region) return; // another country was picked meanwhile
      var mine = (Data.settings().myServices || []).map(Number);
      var top = (list || []).slice(0, 40);
      // Keep already-picked services visible even if they're not in the top 40.
      (list || []).forEach(function (p) { if (mine.indexOf(Number(p.id)) >= 0 && top.indexOf(p) < 0) top.push(p); });
      // picked for another country: still shown, so it can be switched off
      mine.forEach(function (id) { if (!top.some(function (p) { return Number(p.id) === id; })) top.push({ id: id, name: Data.providerName(id) || 'Service ' + id }); });
      box.innerHTML = top.map(function (p) {
        return '<button type="button" class="chip svc" data-svc="' + esc(p.id) + '" aria-pressed="' + (mine.indexOf(Number(p.id)) >= 0) + '">' +
          (p.logo ? '<img src="' + esc(Data.img(p.logo, 'w45')) + '" onerror="this.remove()" alt="" width="20" height="20" style="display:inline-block;vertical-align:-5px;border-radius:5px;margin-right:6px">' : '') + esc(p.name) + '</button>';
      }).join('') || '<span style="color:var(--dim)">No services found for this country.</span>';
    }).catch(function () { if (box.isConnected && Data.settings().region === region) box.innerHTML = '<span style="color:var(--dim)">Couldn’t load the services. Check your connection, then open Settings again.</span>'; });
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
    if ((el = t.closest('[data-tab]')) && !t.closest('#sheet')) { setTab(el.dataset.tab, { tapped: true }); return; }
    if ((el = t.closest('[data-plus1]'))) { e.stopPropagation(); e.preventDefault(); plusOne(el.dataset.plus1); return; }
    if ((el = t.closest('[data-dismiss]'))) { Data.dismissAlert(el.dataset.dismiss, el.dataset.kind); render(); return; }
    if ((el = t.closest('[data-act]'))) {
      var act = el.dataset.act;
      if (act === 'close') UI.leaveSheet();
      else if (act === 'retry-search') runSearch($('#searchInput').value);
      else if (act === 'clear-filters') { var cf = f(ui.tab); cf.q = ''; cf.type = 'all'; cf.chips = {}; $('#libTools')._h = null; saveUI(); render(); var fi = $('#filter'); if (fi && matchMedia('(pointer:fine)').matches) fi.focus({ preventScroll: true }); }
      else if (act === 'sync-force') Data.sync({ force: true });
      else if (act === 'search') openSearch();
      else if (act === 'retry-import') Data.runImport({ force: true });
      else if (act === 'sync-now') Data.sync();
      return;
    }
    // search sheet
    if ((el = t.closest('[data-quick]'))) { quickAdd(el); return; }
    if ((el = t.closest('[data-open]'))) {
      var r = resultFor(el.closest('.res'));
      if (r) fromSearch(function (back) {
        if (r.type === 'person') Person.open(r.tmdbId, { onBack: back });
        else Detail.open(r.id ? r.id : r, { onBack: back });
      }, r.key || r.type + '-' + r.tmdbId);
      return;
    }
    // settings sheet
    if (t.closest('#exportBtn')) {
      download('reel-backup-' + UI.today() + '.json', Data.exportJSON());
      UI.toast('Backup downloaded');
      return;
    }
    if (t.closest('#importBtn')) { $('#importFile').click(); return; }
    if ((el = t.closest('[data-svc]'))) {
      var id = Number(el.dataset.svc);
      var mine = (Data.settings().myServices || []).map(Number);
      var on = mine.indexOf(id) < 0;
      mine = on ? mine.concat(id) : mine.filter(function (x) { return x !== id; });
      Data.setSettings({ myServices: mine });
      el.setAttribute('aria-pressed', String(on));
      render();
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
      Data.ghConnect(tok).then(function () { UI.toast('Sync connected'); if (el.isConnected) { UI.closeSheet(); openSettings(); } })
        .catch(function (err) { UI.toast(err && err.message || 'Could not connect'); el.disabled = false; el.textContent = 'Connect'; });
      return;
    }
    if (t.closest('#syncTokenSave')) {
      var stok = $('#syncToken').value.trim();
      if (!stok) { UI.toast('Paste the token first'); return; }
      var sb = t.closest('#syncTokenSave'), sl = sb.textContent;
      sb.disabled = true; sb.textContent = 'Checking…';
      Data.connectToken(stok).then(function () {
        if ($('#syncToken')) $('#syncToken').value = '';
        var st = Data.syncState();
        UI.toast(st.status === 'error' ? 'Sync problem: ' + st.error : 'Sync connected');
        document.activeElement && document.activeElement.blur && document.activeElement.id === 'syncToken' && document.activeElement.blur();
        if ($('#syncBox')) $('#syncBox')._h = null; // same words as before: the button still has to come back
        paintSync();
      }, function (err) { UI.toast(err.message); sb.disabled = false; sb.textContent = sl; });
      return;
    }
    if (t.closest('#ghDisconnect')) { Data.ghDisconnect(); UI.closeSheet(); openSettings(); return; }
    if (t.closest('#rematchAll')) { Data.runImport({ force: true }); UI.toast('Re-checking titles…'); UI.closeSheet(); return; }
    // library cards / rows (anywhere, incl. settings review list & alerts)
    if ((el = t.closest('.card[data-id], .row[data-id], .alert-open[data-id]')) && !t.closest('.panel.detail, .panel.person')) {
      var sp = el.closest('.settings-panel'), top = sp && sp.scrollTop;
      Detail.open(el.dataset.id, sp ? { onBack: function () { openSettings().scrollTop = top; } } : undefined);
      return;
    }
    // toolbar
    if (t.closest('#sheet') || t.closest('#statsRoot')) return;
    var st = f(ui.tab);
    if ((el = t.closest('[data-type]'))) { st.type = el.dataset.type; saveUI(); render(); return; }
    if ((el = t.closest('[data-view]'))) { st.view = el.dataset.view; saveUI(); render(); return; }
    if ((el = t.closest('[data-chip]'))) { st.chips[el.dataset.chip] = !st.chips[el.dataset.chip]; saveUI(); render(); return; }
    if (t.closest('#dirBtn')) { st.dir = st.dir === 'asc' ? 'desc' : 'asc'; saveUI(); render(); return; }
  });
  document.addEventListener('keydown', function (e) {
    var send = e.key === 'Enter' && { syncToken: '#syncTokenSave', ghToken: '#ghConnect', tmdbKey: '#saveKeys', omdbKey: '#saveKeys' }[e.target.id];
    if (send && $(send)) { e.preventDefault(); $(send).click(); return; }
    if (e.key === '/' && !UI.sheetOpen() && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); openSearch(); }
  });
  document.addEventListener('change', function (e) {
    if (e.target.id === 'sort') { var st = f(ui.tab); st.sort = e.target.value; st.dir = (st.sort === 'title') ? 'asc' : 'desc'; saveUI(); render(); }
    if (e.target.id === 'region') { Data.setSettings({ region: e.target.value }); var p = e.target.closest('.panel'); if (p) loadServices(p); }
    if (e.target.id === 'importFile' && e.target.files[0]) {
      e.target.files[0].text().then(restoreFile, function () { UI.toast('That file couldn’t be read'); });
      e.target.value = ''; // so the same file can be picked again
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
      if (window.scrollY !== y) window.scrollTo(0, y);
    }, 250);
  }
  Data.on('change', soon);
  Data.on('change', function (e) { var i = e && e.item; if (i && i.tmdbId && $('#searchBody')) refreshSearchRow(i.type + '-' + i.tmdbId); });
  Data.on('import', renderBanner);
  Data.on('sync', function () { renderBanner(); paintSync(); });
  Data.on('storage', renderBanner);
  function badLink() { UI.toast('That setup link looks incomplete. Copy the whole link and open it again.'); }
  Data.on('linkproblem', badLink);
  Data.on('alerts', soon);
  // "Tomorrow", "Out now" and the caught-up lines depend on the date: redraw when the app comes back or midnight passes.
  var day = UI.today();
  function newDay() { if (UI.today() !== day) { day = UI.today(); render(); } }
  setInterval(newDay, 60e3);

  // ---------- boot ----------
  setTab(ui.tab, { keepScroll: true });
  // Data boots the seed import itself (after the first sync pull, so a second device doesn't re-match).
  if (Data.setupLinkProblem && Data.setupLinkProblem()) badLink();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    var hadWorker = !!navigator.serviceWorker.controller, updated = false, touched = false, checkedAt = Date.now();
    ['pointerdown', 'keydown'].forEach(function (ev) { document.addEventListener(ev, function () { touched = true; }, { capture: true, once: true }); });
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(function () {}); });
    // A new version is in place: switch to it when nobody is in the middle of something.
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadWorker) { hadWorker = true; return; }
      updated = true;
      if (!touched && !UI.sheetOpen()) location.reload();
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible') return;
      if (updated && !UI.sheetOpen()) { location.reload(); return; }
      if (Date.now() - checkedAt > 600e3) lookForUpdate();
    });
    function lookForUpdate() { checkedAt = Date.now(); navigator.serviceWorker.getRegistration().then(function (g) { if (g) return g.update(); }).catch(function () {}); }
    setInterval(lookForUpdate, 3600e3); // a tab that stays open for days
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') newDay(); });
})();
