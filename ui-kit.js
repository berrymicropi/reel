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

  // 119 -> '1h 59m', 12 -> '12m', 120 -> '2h'
  function fmtRuntime(m) {
    m = Math.round(m || 0);
    if (m <= 0) return '';
    var h = Math.floor(m / 60), r = m % 60;
    return h ? h + 'h' + (r ? ' ' + r + 'm' : '') : r + 'm';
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
    var label = [o.title + (o.year ? ' (' + o.year + ')' : ''), o.type === 'tv' ? 'TV' : '', o.id ? '' : inLib ? STATUS_LABEL[inLib.status] : '',
      inLib && inLib.rating ? inLib.rating + ' stars' : '', inLib && inLib.favorite ? 'favorite' : '', extra.label || ''].filter(Boolean).join(', ');
    return '<button type="button" class="card"' + attr + ' aria-label="' + esc(label) + '">' +
      '<div class="poster-wrap" style="position:relative">' + posterHTML(o) + badges + (extra.overlay || '') + '</div>' +
      '<div class="t">' + esc(o.title) + '</div>' +
      '<div class="meta">' + under + '</div>' +
      '</button>';
  }

  // ---------- toast ----------
  // opts.undo: function; opts.action: {label, run} = a second button before Undo.
  var toastTimer = null;
  function hideToast(el) {
    el.classList.remove('on');
    el.querySelectorAll('button').forEach(function (b) { b.disabled = true; }); // an invisible Undo must not stay clickable by keyboard
  }
  var finger = null;
  document.addEventListener('pointerdown', function (e) { finger = { y: e.clientY, at: Date.now() }; }, true);
  function toast(msg, opts) {
    opts = opts || {};
    var el = document.getElementById('toast');
    if (!el) return;
    el.innerHTML = '<span>' + esc(msg) + '</span>' + (opts.action ? '<button type="button" id="toastAction">' + esc(opts.action.label) + '</button>' : '') +
      (opts.undo ? '<button type="button" id="toastUndo">Undo</button>' : '');
    el.classList.add('on');
    // tapping +1 twice must not hit an Undo that just appeared under the finger
    el.style.bottom = '';
    if (finger && Date.now() - finger.at < 1500) {
      var bottom = innerHeight - parseFloat(getComputedStyle(el).bottom), top = bottom - el.offsetHeight;
      if (finger.y > top - 24 && finger.y < bottom + 24) el.style.bottom = (innerHeight - finger.y + 32) + 'px';
    }
    function wire(id, fn) {
      var b = document.getElementById(id);
      if (b) b.onclick = function () { hideToast(el); try { fn(); } catch (e) { console.error(e); } };
    }
    if (opts.undo) wire('toastUndo', opts.undo);
    if (opts.action) wire('toastAction', opts.action.run);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function hide() {
      if (el.contains(document.activeElement)) { toastTimer = setTimeout(hide, 1500); return; }
      hideToast(el);
    }, opts.undo ? 6000 : msg.length > 60 ? 4500 : 2800);
  }

  // ---------- sheet ----------
  var sheetClose = null, sheetBack = null, lastFocus = null, lastSel = '', selfPop = false;
  // Back button / edge swipe: one history entry exists while a sheet is open, so Back closes it instead of leaving the app.
  function inSheetEntry() { return !!(history.state && history.state.reelSheet); }
  function pushSheet() { if (!inSheetEntry()) { try { history.pushState({ reelSheet: 1 }, '', location.href); } catch (e) { /* ignore */ } } }
  function popSheet() { setTimeout(function () { if (!sheetOpen() && inSheetEntry() && !selfPop) { selfPop = true; history.back(); } }, 0); }
  window.addEventListener('popstate', function () {
    if (selfPop) { selfPop = false; if (sheetOpen()) pushSheet(); return; }
    if (inSheetEntry() || !sheetOpen()) return;
    if (window.Detail && Detail.depth && Detail.depth()) { pushSheet(); Detail.back(); }
    else if (sheetBack) { var f = sheetBack; pushSheet(); f(); }
    else closeSheet();
  });
  if (inSheetEntry()) { selfPop = true; history.back(); } // reloaded with a sheet open
  // The second half of a double tap must not press whatever the sheet's opening or closing put under the finger.
  var lastTap = null, moved = null;
  function justMoved() { moved = lastTap && Date.now() - lastTap.at < 100 ? lastTap : null; }
  document.addEventListener('click', function (e) {
    if (!e.detail) return; // keyboard
    if (moved && Date.now() - moved.at < 350 && Math.abs(e.clientX - moved.x) < 24 && Math.abs(e.clientY - moved.y) < 24) { e.preventDefault(); e.stopPropagation(); return; }
    lastTap = { x: e.clientX, y: e.clientY, at: Date.now() };
  }, true);
  // opts: className, label (for screen readers), onClose, onBack (where X / Escape / Back lead, instead of closing)
  function openSheet(html, opts) {
    opts = opts || {};
    var sheet = document.getElementById('sheet');
    // Opening a new sheet replaces the current one; fire its onClose first.
    if (!sheet.hidden && sheetClose) { var f = sheetClose; sheetClose = null; try { f(); } catch (e) { console.error(e); } }
    if (sheet.hidden) {
      lastFocus = document.activeElement;
      var lc = lastFocus && lastFocus.closest && lastFocus.closest('[data-id]');
      lastSel = lc ? '#main [data-id="' + CSS.escape(lc.dataset.id) + '"]' : lastFocus && lastFocus.dataset && lastFocus.dataset.statsOpen ? '#main .' + lastFocus.className.split(' ')[0] + '[data-stats-open="' + CSS.escape(lastFocus.dataset.statsOpen) + '"]' : '';
    }
    sheet.innerHTML = '<div class="panel ' + esc(opts.className || '') + '" tabindex="-1">' + html + '</div>';
    sheet.hidden = false;
    justMoved();
    sheet.setAttribute('aria-label', opts.label || 'Details');
    document.getElementById('app').inert = true; // Tab stays inside the sheet
    pushSheet();
    document.documentElement.style.overflow = 'hidden';
    sheetClose = opts.onClose || null;
    sheetBack = opts.onBack || null;
    var panel = sheet.firstChild;
    setTimeout(function () { try { if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true }); } catch (e) {} }, 30);
    return panel;
  }
  function closeSheet() {
    var sheet = document.getElementById('sheet');
    if (!sheet || sheet.hidden) return;
    var f = sheetClose; sheetClose = null; sheetBack = null;
    if (f) { try { f(); } catch (e) { console.error(e); } } // before the panel is gone: views save what was being typed
    sheet.hidden = true;
    justMoved();
    sheet.innerHTML = '';
    document.documentElement.style.overflow = '';
    document.getElementById('app').inert = false;
    popSheet();
    if (lastFocus && !lastFocus.isConnected && lastSel) lastFocus = document.querySelector(lastSel);
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus({ preventScroll: true }); } catch (e) {} }
  }
  // X and Escape: back to where this sheet was opened from (search results, settings), else close.
  function leaveSheet() { if (sheetOpen() && sheetBack) sheetBack(); else closeSheet(); }
  function sheetOpen() { var s = document.getElementById('sheet'); return !!(s && !s.hidden); }

  document.addEventListener('DOMContentLoaded', function () {
    var sheet = document.getElementById('sheet');
    // press and release must both be on the backdrop: selecting text in the notes and letting go outside must not close the page
    var downOn = null;
    sheet.addEventListener('pointerdown', function (e) { downOn = e.target; });
    sheet.addEventListener('click', function (e) { if (e.target === sheet && downOn === sheet) closeSheet(); });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && sheetOpen() && !e.defaultPrevented) leaveSheet();
  });

  // Alert text without the title in front, for places that already show the title.
  function alertText(a, title) {
    var t = String(a.text || '');
    [title + ': ', title + ' is now ', title + ' is '].some(function (p) { if (t.indexOf(p) !== 0) return false; t = (/ now $/.test(p) ? 'now ' : '') + t.slice(p.length); return true; });
    return t.charAt(0).toUpperCase() + t.slice(1);
  }

  window.UI = {
    alertText: alertText,
    esc: esc, today: today, fmtDate: fmtDate, stars: stars, starsHTML: starsHTML, img: img,
    posterHTML: posterHTML, cardHTML: cardHTML, toast: toast,
    openSheet: openSheet, closeSheet: closeSheet, leaveSheet: leaveSheet, fmtRuntime: fmtRuntime, sheetOpen: sheetOpen,
    STATUS_LABEL: STATUS_LABEL,
  };
})();
