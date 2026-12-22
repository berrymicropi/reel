/* Reel — shared UI helpers (window.UI). See CONTRACT.md. */
(function () {
  'use strict';
  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(s) { return s == null ? '' : String(s).replace(/[&<>"']/g, function (c) { return ESC[c]; }); }

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function today() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtDate(s, opts) {
    if (!s || !/^\d{4}-\d{2}-\d{2}/.test(s)) return '';
    var y = +s.slice(0, 4), m = +s.slice(5, 7), d = +s.slice(8, 10);
    var short = opts && opts.short;
    var thisYear = new Date().getFullYear();
    return MONTHS[m - 1] + ' ' + d + (short && y === thisYear ? '' : ', ' + y);
  }

  function stars(r) {
    if (r == null || r === '' || isNaN(r) || r <= 0) return '';
    var full = Math.floor(r), half = r - full >= 0.5;
    return '★★★★★'.slice(0, full) + (half ? '½' : '');
  }

  // Star rating as HTML with a true half star (left half gold, right half dim).
  function starsHTML(r) {
    if (r == null || r === '' || isNaN(r) || r <= 0) return '';
    var full = Math.floor(r), half = r - full >= 0.5;
    return '<span class="mini-stars" aria-label="' + r + ' out of 5 stars">' + '★★★★★'.slice(0, full) + (half ? '<span class="hs">★</span>' : '') + '</span>';
  }

  function img(path, size) {
    if (!path) return '';
    if (/^https?:|^data:|^blob:/.test(path)) return path;
    return window.Data && Data.img ? Data.img(path, size) : '';
  }

  // Poster tile. Images fade in when loaded; title text shows as placeholder.
  function posterHTML(o, size) {
    o = o || {};
    var src = img(o.poster || o.posterPath || o.poster_path, size || 'w342');
    return '<div class="poster">' +
      '<div class="ph">' + esc(o.title || '') + '</div>' +
      (src ? '<img loading="lazy" decoding="async" alt="" src="' + esc(src) + '" onload="this.classList.add(\'ok\')" onerror="this.remove()">' : '') +
      '</div>';
  }

  var STATUS_LABEL = { watchlist: 'On watchlist', watching: 'Watching', watched: 'Watched' };

  // Card for a library item (has id) or a search/recs result (has key).
  function cardHTML(o, extra) {
    o = o || {};
    extra = extra || {};
    var inLib = o.id ? o : (window.Data && o.tmdbId ? Data.findByTmdb(o.type, o.tmdbId) : null);
    var attr = o.id ? ' data-id="' + esc(o.id) + '"' : ' data-key="' + esc(o.key || (o.type + '-' + o.tmdbId)) + '"';
    var badges = '';
    if (o.type === 'tv') badges += '<span class="badge">TV</span>';
    if (inLib && inLib.favorite) badges += '<span class="badge fav" title="Favorite"><svg viewBox="0 0 24 24"><path d="M12 21s-7.5-4.6-10-9.3C.3 8.4 2.3 4 6.4 4c2.3 0 3.8 1.3 5.6 3.3C13.8 5.3 15.3 4 17.6 4 21.7 4 23.7 8.4 22 11.7 19.5 16.4 12 21 12 21z"/></svg></span>';
    else if (!o.id && inLib) badges += '<span class="badge warn" title="' + esc(STATUS_LABEL[inLib.status] || '') + '">' + (inLib.status === 'watched' ? '✓' : inLib.status === 'watching' ? '▶' : '+') + '</span>';
    var under = extra.under != null ? extra.under :
      (inLib && inLib.rating ? starsHTML(inLib.rating) : '<span>' + esc(o.year || '') + '</span>');
    return '<button type="button" class="card"' + attr + ' aria-label="' + esc(o.title + (o.year ? ' (' + o.year + ')' : '')) + '">' +
      '<div class="poster-wrap" style="position:relative">' + posterHTML(o) + badges + (extra.overlay || '') + '</div>' +
      '<div class="t">' + esc(o.title) + '</div>' +
      '<div class="meta">' + under + '</div>' +
      '</button>';
  }

  // ---------- toast ----------
  var toastTimer = null;
  function toast(msg, opts) {
    opts = opts || {};
    var el = document.getElementById('toast');
    if (!el) return;
    el.innerHTML = '<span>' + esc(msg) + '</span>' + (opts.undo ? '<button type="button" id="toastUndo">Undo</button>' : '');
    el.classList.add('on');
    if (opts.undo) {
      document.getElementById('toastUndo').onclick = function () {
        try { opts.undo(); } catch (e) { console.error(e); }
        el.classList.remove('on');
      };
    }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('on'); }, opts.undo ? 5000 : 2600);
  }

  // ---------- sheet ----------
  var sheetClose = null, lastFocus = null;
  function openSheet(html, opts) {
    opts = opts || {};
    var sheet = document.getElementById('sheet');
    // Opening a new sheet replaces the current one; fire its onClose first.
    if (!sheet.hidden && sheetClose) { var f = sheetClose; sheetClose = null; try { f(); } catch (e) { console.error(e); } }
    if (sheet.hidden) lastFocus = document.activeElement;
    sheet.innerHTML = '<div class="panel ' + esc(opts.className || '') + '" tabindex="-1">' + html + '</div>';
    sheet.hidden = false;
    document.documentElement.style.overflow = 'hidden';
    sheetClose = opts.onClose || null;
    var panel = sheet.firstChild;
    setTimeout(function () { try { panel.focus({ preventScroll: true }); } catch (e) {} }, 30);
    return panel;
  }
  function closeSheet() {
    var sheet = document.getElementById('sheet');
    if (!sheet || sheet.hidden) return;
    var f = sheetClose; sheetClose = null;
    sheet.hidden = true;
    sheet.innerHTML = '';
    document.documentElement.style.overflow = '';
    if (f) { try { f(); } catch (e) { console.error(e); } }
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus({ preventScroll: true }); } catch (e) {} }
  }
  function sheetOpen() { var s = document.getElementById('sheet'); return !!(s && !s.hidden); }

  document.addEventListener('DOMContentLoaded', function () {
    var sheet = document.getElementById('sheet');
    sheet.addEventListener('click', function (e) { if (e.target === sheet) closeSheet(); });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && sheetOpen() && !e.defaultPrevented) closeSheet();
  });

  window.UI = {
    esc: esc, today: today, fmtDate: fmtDate, stars: stars, starsHTML: starsHTML, img: img,
    posterHTML: posterHTML, cardHTML: cardHTML, toast: toast,
    openSheet: openSheet, closeSheet: closeSheet, sheetOpen: sheetOpen,
    STATUS_LABEL: STATUS_LABEL,
  };
})();
