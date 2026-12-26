/* Reel — cast & crew page (window.Person). See CONTRACT.md "Additions (round 2)".
   Renders inside the shared sheet (className 'person'); shares one back stack with Detail. */
(function () {
  'use strict';

  var ICON = {
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
    ext: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
    info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8h.01M11 12h1v5h1"/></svg>',
    eye: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>'
  };
  var PAGE = 30;          // filmography cards shown before "Show all"

  var P = null;           // view state
  var panel = null;
  var cache = {};         // personId -> data (Data.person is cached too, this makes back instant)
  var listening = false;

  // ---------- helpers ----------
  function esc(s) { return (window.UI && UI.esc) ? UI.esc(s == null ? '' : String(s)) : String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function img(p, size) { return (p && window.Data && Data.img) ? Data.img(p, size) : ''; }
  function hasTmdb() { return !!(window.Data && (typeof Data.hasTmdb !== 'function' || Data.hasTmdb())); }
  function today() {
    if (window.UI && UI.today) return UI.today();
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function fmtDate(s) {
    if (!s) return '';
    if (/^\d{4}$/.test(s)) return s;
    if (window.UI && UI.fmtDate) return UI.fmtDate(s);
    var p = s.split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function ageBetween(a, b) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a || '') || !/^\d{4}-\d{2}-\d{2}$/.test(b || '')) return null;
    var x = a.split('-').map(Number), y = b.split('-').map(Number);
    var n = y[0] - x[0];
    if (y[1] < x[1] || (y[1] === x[1] && y[2] < x[2])) n--;
    return n >= 0 && n < 130 ? n : null;
  }
  function initials(n) { return String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w.charAt(0); }).join('').toUpperCase(); }
  function q(sel) { return panel ? panel.querySelector(sel) : null; }
  function alive() { return !!(P && panel && panel.isConnected && panel.classList.contains('person')); }
  function libItem(r) {
    if (!r || r.tmdbId == null || !window.Data || !Data.findByTmdb) return null;
    var it = Data.findByTmdb(r.type, r.tmdbId);
    return it && !it.deleted ? it : null;
  }
  function keyOf(r) { return r.key || (r.type + '-' + r.tmdbId); }
  function isActing(c) { return !!c.character || (c.departments || []).indexOf('Acting') >= 0; }
  // exactly "Director": not Art Direction, Casting Director or Director of Photography
  function isDirecting(c) { return String(c.job || '').split(/,\s*/).indexOf('Director') >= 0; }
  function roleText(c) {
    var r = c.role || c.character || c.job || '';
    if (c.character && c.job && !c.role) r = c.character + ' \u00b7 ' + c.job;
    return r;
  }
  function yearOf(c) { var d = c.date || ''; return /^\d{4}/.test(d) ? +d.slice(0, 4) : (c.year || null); }

  // ---------- open / navigation ----------
  function open(id, opts) {
    opts = opts || {};
    if (id == null || id === '' || !window.Data) return;
    if (/^\d+$/.test(String(id))) id = Number(id);
    var reuse = !!opts.nav;
    P = null;
    if (window.Detail && typeof Detail.host === 'function') panel = Detail.host('person', reuse, opts.onBack);
    else panel = UI.openSheet('<div class="dwrap"></div>', { className: 'person', onClose: detach });
    if (!panel) return;
    var v = opts.view || {};
    P = { id: id, data: cache[id] || null, state: cache[id] ? 'ok' : 'loading', filter: v.filter || null, sort: v.sort || 'popular', bioOpen: !!v.bioOpen, showAll: !!v.showAll, token: {}, wantScroll: opts.scrollTop || 0 };
    listen();
    render();
    if (!reuse) { panel.setAttribute('tabindex', '-1'); try { panel.focus({ preventScroll: true }); } catch (e) { } }
    if (P.data) restoreScroll(); else { panel.scrollTop = 0; load(); }
  }
  function restoreScroll() { if (panel) panel.scrollTop = P.wantScroll || 0; P.wantScroll = 0; }

  function load() {
    var tok = P.token, id = P.id;
    if (!hasTmdb() || typeof Data.person !== 'function') { P.state = hasTmdb() ? 'error' : 'nokey'; render(); return; }
    P.state = 'loading';
    Promise.resolve().then(function () { return Data.person(id); }).then(function (d) {
      if (!P || P.token !== tok) return;
      if (!d) { P.state = 'error'; render(); return; }
      cache[id] = d;
      P.data = d; P.state = 'ok';
      render();
      restoreScroll();
    }, function () {
      if (!P || P.token !== tok) return;
      P.state = navigator.onLine === false ? 'offline' : 'error';
      render();
    });
  }

  function depth() { return window.Detail && Detail.depth ? Detail.depth() : 0; }
  function back() { if (window.Detail && Detail.back && depth()) Detail.back(); }
  function close() { UI.leaveSheet(); }
  function detach() { P = null; panel = null; }

  function openTitle(r) {
    if (!r || !window.Detail) return;
    if (Detail.pushHistory) Detail.pushHistory({ kind: 'person', id: P.id, scrollTop: panel ? panel.scrollTop : 0, view: { filter: P.filter, sort: P.sort, showAll: P.showAll, bioOpen: P.bioOpen } });
    P = null;
    Detail.open(r, { nav: true });
  }

  // ---------- render ----------
  function render() {
    if (!alive()) return;
    var wrap = q('.dwrap') || panel;
    var d = P.data, st = P.state;
    var html =
      '<div class="sbar"><button class="close" type="button" aria-label="Close" data-pact="close">' + ICON.close + '</button>' +
      (depth() ? '<button class="close back" type="button" aria-label="Back" data-pact="back">' + ICON.back + '</button>' : '') + '</div>';

    var photo = d && img(d.profile, 'h632');
    html += '<div class="p-hero' + (photo ? '' : ' noart') + '">' + (photo ? '<div class="p-hero-img" style="background-image:url(&quot;' + esc(photo) + '&quot;)"></div>' : '') + '</div>';

    if (!d) {
      html += '<div class="p-head"><div class="p-photo skeleton' + (st === 'loading' ? '' : ' still') + '"></div><div class="p-titles">' +
        (st === 'loading' ? '<span class="skeleton p-skt w40"></span><span class="skeleton p-skt big"></span><span class="skeleton p-skt w70"></span>' : '<h2>Unknown person</h2>') +
        '</div></div><div class="body">';
      if (st === 'loading') {
        html += '<section class="box"><div class="skeleton sk-line"></div><div class="skeleton sk-line"></div><div class="skeleton sk-line short"></div></section>' +
          '<div class="p-grid">' + new Array(7).join('<div class="card"><div class="poster skeleton"></div></div>') + '</div>';
      } else {
        var msg = st === 'nokey' ? 'Add a free TMDB key in Settings to see cast & crew.' : (st === 'offline' ? 'You\u2019re offline. Try again when you\u2019re back.' : 'Couldn\u2019t load this person.');
        html += '<p class="d-sub p-degrade">' + ICON.info + '<span>' + msg + '</span>' + (st === 'nokey' ? '' : '<button type="button" class="link" data-pact="retry">Retry</button>') + '</p>';
      }
      wrap.innerHTML = html + '</div>';
      return;
    }

    // head
    var facts = [];
    var t = today();
    if (d.born) {
      var age = ageBetween(d.born, d.died || t);
      facts.push('<span>Born ' + esc(fmtDate(d.born)) + (age != null && !d.died ? ' <em>(age ' + age + ')</em>' : '') + '</span>');
    }
    if (d.died) {
      var dage = ageBetween(d.born, d.died);
      facts.push('<span>Died ' + esc(fmtDate(d.died)) + (dage != null ? ' <em>(aged ' + dage + ')</em>' : '') + '</span>');
    }
    var credits = Array.isArray(d.credits) ? d.credits : [];
    var links = [];
    if (d.imdbId) links.push('<a class="p-link" href="https://www.imdb.com/name/' + esc(encodeURIComponent(d.imdbId)) + '/" target="_blank" rel="noopener"><b class="imdb">IMDb</b></a>');
    links.push('<a class="p-link" href="https://www.themoviedb.org/person/' + esc(encodeURIComponent(d.id != null ? d.id : P.id)) + '" target="_blank" rel="noopener"><b class="tm">TMDB</b></a>');

    html += '<div class="p-head"><div class="p-photo">' +
      (photo ? '<img src="' + esc(img(d.profile, 'w342')) + '" alt="" data-ini="' + esc(initials(d.name)) + '">' : '<span class="p-ini">' + esc(initials(d.name)) + '</span>') +
      '</div><div class="p-titles">' +
      (d.knownFor ? '<span class="p-dept">' + esc(d.knownFor) + '</span>' : '') +
      '<h2>' + esc(d.name || 'Unknown') + '</h2>' +
      (facts.length ? '<div class="p-facts">' + facts.join('') + '</div>' : '') +
      (d.place ? '<div class="p-place">' + esc(d.place) + '</div>' : '') +
      '<div class="p-links">' + links.join('') + '<span class="p-count">' + credits.length + ' credit' + (credits.length === 1 ? '' : 's') + '</span></div>' +
      '</div></div>';

    html += '<div class="body">';

    // bio
    var bio = String(d.bio || '').trim();
    if (bio) {
      var long = bio.length > 320;
      html += '<section class="box p-bio' + (long && !P.bioOpen ? ' clamped' : '') + '"><h3>Biography</h3><div class="p-biotext">' +
        bio.split(/\n\s*\n|\n/).filter(Boolean).map(function (para) { return '<p>' + esc(para) + '</p>'; }).join('') + '</div>' +
        (long ? '<button type="button" class="link p-more" data-pact="bio" aria-expanded="' + !!P.bioOpen + '">' + (P.bioOpen ? 'Show less' : 'Read more') + '</button>' : '') +
        '</section>';
    }

    // seen in your library
    var seen = [], listed = 0;
    credits.forEach(function (c, i) {
      var it = libItem(c);
      if (!it) return;
      if (it.status === 'watched' || it.status === 'watching') seen.push({ c: c, it: it, i: i });
      else listed++;
    });
    seen.sort(function (a, b) {
      return ((b.it.rating || 0) - (a.it.rating || 0)) || (a.i - b.i);
    });
    if (seen.length) {
      html += '<section class="p-sec p-seenwrap"><div class="p-sechead"><h3 class="d-h">' + ICON.eye + 'You\u2019ve seen ' + seen.length + ' of their titles</h3>' +
        (listed ? '<span class="p-sub">+' + listed + ' on your watchlist</span>' : '') + '</div>' +
        '<div class="p-seen" id="pSeen">' + seen.map(function (o) { return cardHTML(o.c); }).join('') + '</div></section>';
    } else if (listed) {
      html += '<p class="p-none">' + listed + ' of their titles ' + (listed === 1 ? 'is' : 'are') + ' on your watchlist. None watched yet.</p>';
    }
    P.seen = seen.map(function (o) { return o.c; });

    // filmography
    var acting = credits.filter(isActing), directing = credits.filter(isDirecting);
    var cats = [];
    if (acting.length) cats.push(['acting', 'Acting', acting.length]);
    if (directing.length) cats.push(['directing', 'Directing', directing.length]);
    if (P.filter == null) {
      P.filter = (/direct/i.test(d.knownFor || '') && directing.length) ? 'directing' : (acting.length && cats.length > 1 ? 'acting' : 'all');
    }
    var showSeg = cats.length > 1 || (cats.length === 1 && cats[0][2] < credits.length);
    if (!showSeg) P.filter = 'all';
    cats.push(['all', 'All', credits.length]);
    var list = P.filter === 'acting' ? acting : (P.filter === 'directing' ? directing : credits);
    list = list.slice();
    if (P.sort === 'newest') {
      list.sort(function (a, b) {
        var da = a.date || '', db = b.date || '';
        if (!da && !db) return 0;
        if (!da) return 1;
        if (!db) return -1;
        return da < db ? 1 : (da > db ? -1 : 0);
      });
    }
    P.list = list;
    P.sig = seenSig();
    var shown = P.showAll ? list : list.slice(0, PAGE);

    if (credits.length) {
      html += '<section class="p-sec"><div class="p-filmhead"><h3 class="d-h">Filmography</h3>' +
        '<div class="p-tools">' +
          (showSeg ? '<div class="seg p-seg" role="group" aria-label="Filter credits">' + cats.map(function (c) {
            return '<button type="button" data-pact="filter" data-v="' + c[0] + '" aria-pressed="' + (P.filter === c[0]) + '">' + c[1] + ' <span>' + c[2] + '</span></button>';
          }).join('') + '</div>' : '') +
          '<div class="seg p-seg p-sort" role="group" aria-label="Sort credits">' +
            '<button type="button" data-pact="sort" data-v="popular" aria-pressed="' + (P.sort === 'popular') + '">Popular</button>' +
            '<button type="button" data-pact="sort" data-v="newest" aria-pressed="' + (P.sort === 'newest') + '">Newest</button>' +
          '</div>' +
        '</div></div>' +
        (list.length ? '<div class="p-grid" id="pGrid">' + shown.map(function (c) { return cardHTML(c); }).join('') + '</div>' : '<p class="d-sub">No credits here.</p>') +
        (list.length > shown.length ? '<button type="button" class="btn ghost p-all" data-pact="all">Show all ' + list.length + '</button>' : '') +
        '</section>';
    } else {
      html += '<p class="d-sub">No credits listed.</p>';
    }

    html += '<p class="p-attr">Data from TMDB</p></div>';
    var row = q('#pSeen'), x = row ? row.scrollLeft : 0;
    wrap.innerHTML = html;
    decorate();
    if (x && q('#pSeen')) q('#pSeen').scrollLeft = x;
    // "Read more" only when something is actually cut off
    var bt = q('.p-bio.clamped .p-biotext');
    if (bt && bt.scrollHeight <= bt.clientHeight + 2) { bt.parentNode.classList.remove('clamped'); q('.p-more').remove(); }
  }
  // A change in the library: the badges, and the "seen" row if it no longer matches. The rest of the page stays as it is.
  function seenSig() { return (P.data.credits || []).map(function (c) { var it = libItem(c); return it ? it.id + it.status + it.rating : ''; }).join(); }
  function refresh() {
    var sig = seenSig();
    if (sig === P.sig) return;
    var a = document.activeElement, card = a && panel.contains(a) && a.closest('.p-card'), box = card && card.parentNode.id, key = card && card.getAttribute('data-key');
    var top = panel.scrollTop, grid = q('#pGrid'), y = grid && grid.getBoundingClientRect().top;
    render();
    panel.scrollTop = top;
    grid = q('#pGrid');
    if (grid && y != null && top > 400) panel.scrollTop += grid.getBoundingClientRect().top - y; // the row above may have appeared or gone
    if (key) { var again = q('#' + box + ' [data-key="' + CSS.escape(key) + '"]'); if (again) again.focus({ preventScroll: true }); }
  }

  function cardHTML(c) {
    var r = Object.assign({}, c);
    if (r.key == null) r.key = keyOf(c);
    var h = (window.UI && UI.cardHTML) ? UI.cardHTML(r) : '<button class="card" type="button">' + esc(r.title) + '</button>';
    return h;
  }

  // role line + library badge on each card (cards are one root element each, in list order)
  function decorate() {
    if (!alive()) return;
    decorateList(q('#pSeen'), P.seen || []);
    decorateList(q('#pGrid'), P.list || []);
  }
  function decorateList(box, list) {
    if (!box) return;
    Array.prototype.forEach.call(box.children, function (card, i) {
      var c = list[i];
      if (!c) return;
      card.setAttribute('data-pi', i);
      card.classList.add('p-card');
      if (!card.getAttribute('data-key')) card.setAttribute('data-key', keyOf(c));
      var role = roleText(c);
      var old = card.querySelector('.p-role');
      if (old) old.remove();
      if (role) {
        var rl = document.createElement('div');
        rl.className = 'p-role';
        rl.textContent = role;
        card.appendChild(rl);
      }
      var ob = card.querySelector('.p-lib');
      if (ob) ob.remove();
      var it = libItem(c);
      card.classList.toggle('in-lib', !!it);
      if (it) {
        var p = card.querySelector('.poster') || card;
        var b = document.createElement('span');
        b.className = 'p-lib s-' + it.status;
        b.textContent = it.status === 'watched' ? (it.rating ? '\u2605 ' + it.rating : '\u2713 Seen') : (it.status === 'watching' ? '\u25B6 Watching' : 'Listed');
        p.appendChild(b);
      }
    });
  }

  // ---------- events ----------
  function listen() {
    if (listening) return;
    listening = true;
    if (Data.on) Data.on('change', function () { if (alive() && P.data) refresh(); });
    window.addEventListener('online', function () { if (alive() && (P.state === 'offline' || P.state === 'error')) { P.token = {}; P.state = 'loading'; render(); load(); } });

    document.addEventListener('click', function (e) {
      if (!alive() || !panel.contains(e.target)) return;
      var card = e.target.closest('#pGrid > *, #pSeen > *');
      if (card && panel.contains(card)) {
        var src = card.parentNode.id === 'pSeen' ? P.seen : P.list;
        var c = src && src[+card.getAttribute('data-pi')];
        if (c) { e.preventDefault(); e.stopImmediatePropagation(); openTitle(c); }
        return;
      }
      var t = e.target.closest('[data-pact]');
      if (!t || !panel.contains(t)) return;
      var act = t.getAttribute('data-pact'), v = t.getAttribute('data-v');
      switch (act) {
        case 'close': close(); break;
        case 'back': back(); break;
        case 'retry': P.token = {}; P.state = 'loading'; render(); load(); break;
        case 'bio': P.bioOpen = !P.bioOpen; render(); refocus('bio'); break;
        case 'filter': if (P.filter !== v) { P.filter = v; P.showAll = false; render(); refocus('filter', v); } break;
        case 'sort': if (P.sort !== v) { P.sort = v; render(); refocus('sort', v); } break;
        case 'all': P.showAll = true; render(); var nx = q('#pGrid').children[PAGE]; if (nx) nx.focus({ preventScroll: true }); break;
      }
    }, true);

    document.addEventListener('keydown', function (e) {
      if (!alive()) return;
      if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); close(); }
      else if (e.key === 'ArrowLeft' && e.altKey && depth()) { e.preventDefault(); e.stopImmediatePropagation(); back(); }
    }, true);
  }
  function refocus(act, v) {
    var b = q('[data-pact="' + act + '"]' + (v ? '[data-v="' + v + '"]' : ''));
    if (b) { try { b.focus({ preventScroll: true }); } catch (e) { } }
  }

  window.Person = {
    open: function (id, opts) { open(id, opts); },
    _detach: detach
  };
})();
