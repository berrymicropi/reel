/* Reel — Stats tab. Exposes window.Stats.render(container). */
(function () {
  'use strict';
  // An installed copy can mix this file with an older ui-kit.js while it updates.
  if (!UI.fmtRuntime) UI.fmtRuntime = function (m) { return m ? Math.floor(m / 60) + 'h ' + m % 60 + 'm' : ''; };

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var DAYS_LONG = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
  var KEY = 'reel.stats.period';

  var period = 'all';
  try { period = sessionStorage.getItem(KEY) || 'all'; } catch (e) { /* ignore */ }

  var root = null;      // current wrapper element
  var timer = null;
  var hooked = false;

  /* ---------- helpers ---------- */
  function esc(s) { return window.UI && UI.esc ? UI.esc(s == null ? '' : s) : String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function num(v) { var n = Number(v); return isFinite(n) && n > 0 ? n : 0; }
  function isDate(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s); }
  function fmtInt(n) { return Math.round(n).toLocaleString('en-US'); }
  function plural(n, one, many) { return fmtInt(n) + ' ' + (Math.round(n) === 1 ? one : (many || one + 's')); }
  function fmtDate(d) { return d ? (window.UI && UI.fmtDate ? UI.fmtDate(d) : d) : ''; }
  function starText(r) {
    if (r == null || !isFinite(r)) return '';
    if (window.UI && UI.stars) return UI.stars(r);
    var full = Math.floor(r); return '★'.repeat(full) + (r % 1 ? '½' : '');
  }
  function rateLabel(r) { return String(Math.round(r * 10) / 10); }
  function poster(item, size) {
    if (window.UI && UI.posterHTML) return UI.posterHTML(item, size || 'w185');
    return '<div class="poster"><div class="ph">' + esc(item.title) + '</div></div>';
  }
  // hours as shown: whole above 100, one decimal below, so the total always equals the parts on screen
  function hours(min) { var h = min / 60; return h >= 100 ? Math.round(h) : Math.round(h * 10) / 10; }
  function fmtHours(h) { return h >= 100 ? fmtInt(h) : (Math.round(h * 10) / 10).toLocaleString('en-US'); }
  function weekday(d) { var p = d.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).getDay(); }
  function list(arr) {
    if (arr.length <= 1) return arr.join('');
    return arr.slice(0, -1).join(', ') + ' and ' + arr[arr.length - 1];
  }

  function items() {
    try { return (window.Data && Data.items ? Data.items() : []).filter(function (i) { return i && !i.deleted; }); }
    catch (e) { return []; }
  }

  /* Watch dates of an item (latest + rewatches), validated and de-duplicated. */
  function watchDates(it) {
    var out = [];
    if (isDate(it.watchedOn)) out.push(it.watchedOn);
    (Array.isArray(it.rewatches) ? it.rewatches : []).forEach(function (d) { if (isDate(d)) out.push(d); });
    return out.filter(function (d, i) { return out.indexOf(d) === i; });
  }

  /* What was seen of a show, by year: {'2026': {eps, seasons}, '?': …} ('?' = no date known). */
  function tvByYear(it) {
    var out = Object.create(null), by = Data.epsByYear(it), ends = [], n = 0, seen = 0, last = null;
    (it.seasonEps || []).forEach(function (c) { if (num(c)) { n += num(c); ends.push(n); } });
    Object.keys(by).sort(function (a, b) { return a === '?' ? -1 : b === '?' ? 1 : a < b ? -1 : 1; }).forEach(function (y) {
      var from = seen, o = last = out[y] = { eps: by[y], seasons: 0 };
      seen += by[y];
      // seasons finished along the way; a rewatch starts counting from season 1 again
      if (n) for (var run = Math.floor(from / n) * n; run < seen; run += n) o.seasons += ends.filter(function (e) { return run + e > from && run + e <= seen; }).length;
    });
    if (!n && last && it.status === 'watched') last.seasons = num(it.seasons);
    return out;
  }
  function tvSeen(it, per) {
    var by = tvByYear(it), t = { eps: 0, seasons: 0 };
    Object.keys(by).forEach(function (y) { if (per === 'all' || y === per) { t.eps += by[y].eps; t.seasons += by[y].seasons; } });
    return t;
  }

  /* The one entry with the highest value, or null when there is none or a tie. */
  function clear(arr, val) {
    var s = arr.slice().sort(function (a, b) { return val(b) - val(a); });
    return s.length && val(s[0]) && (s.length < 2 || val(s[1]) < val(s[0])) ? s[0] : null;
  }

  /* ---------- computation ---------- */
  function compute(all, per) {
    // finished at least once: marked watched, or watched before and on another list now
    var seen = all.filter(function (i) { return i.status === 'watched' || watchDates(i).length || (i.type === 'tv' && i.fin && '?' in i.fin); });
    var years = Object.create(null);
    var undated = 0;
    seen.forEach(function (i) {
      var ds = watchDates(i);
      if (!ds.length && i.status === 'watched') undated++;
      ds.forEach(function (d) { years[d.slice(0, 4)] = 1; });
    });
    var shows = all.filter(function (i) { return i.type === 'tv'; });
    shows.forEach(function (i) { Object.keys(tvByYear(i)).forEach(function (y) { if (y !== '?') years[y] = 1; }); });
    var yearList = Object.keys(years).sort().reverse();
    if (per !== 'all' && !years[per]) per = 'all';

    // entries: {item, n (watch count in period), dates[], again (watches that weren't the first ever)}
    var entries = [];
    seen.forEach(function (i) {
      var ds = watchDates(i), first = ds.slice().sort()[0];
      var inP = per === 'all' ? ds : ds.filter(function (d) { return d.slice(0, 4) === per; });
      if (per === 'all' || inP.length) entries.push({ item: i, n: Math.max(1, inP.length), dates: inP, again: inP.filter(function (d) { return d !== first; }).length });
    });
    // shows with episodes in this period that weren't finished in it: their hours count, the title doesn't
    var partial = shows.filter(function (i) { return !entries.some(function (e) { return e.item === i; }) && tvSeen(i, per).eps; });

    var S = { per: per, years: yearList, undated: undated, entries: entries, partial: partial };
    S.movies = entries.filter(function (e) { return e.item.type === 'movie'; });
    S.shows = entries.filter(function (e) { return e.item.type === 'tv'; });
    S.views = entries.reduce(function (a, e) { return a + e.n; }, 0);
    S.rewatchCount = entries.reduce(function (a, e) { return a + e.again; }, 0);

    // movie hours
    // 'loading' = details not fetched yet; 'unknown' = the database has no runtime for it
    var mMin = 0, mMissing = 0, mUnknown = 0;
    S.movies.forEach(function (e) { var r = num(e.item.runtime); if (r) mMin += r * e.n; else if (e.item.detailsAt) mUnknown++; else mMissing++; });
    S.movieHours = hours(mMin); S.movieMissing = mMissing; S.movieUnknown = mUnknown;

    // tv seasons / episodes / hours
    var tvMin = 0, tvMissing = 0, tvUnknown = 0, seasons = 0, eps = 0;
    S.shows.map(function (e) { return e.item; }).concat(partial).forEach(function (it) {
      var o = tvSeen(it, per), rt = num(it.epRuntime);
      seasons += o.seasons; eps += o.eps;
      if (!o.eps && (it.seasonEps || []).length) return; // finished in this period, but its episodes were watched before
      if (o.eps && rt) tvMin += o.eps * rt;
      else if (it.detailsAt) tvUnknown++; else tvMissing++;
    });
    S.tvHours = hours(tvMin); S.tvMissing = tvMissing; S.tvUnknown = tvUnknown; S.seasons = seasons; S.eps = eps;
    S.totalHours = S.movieHours + S.tvHours;

    // ratings
    var rated = entries.filter(function (e) { return e.item.rating != null && num(e.item.rating); });
    S.rated = rated;
    S.avg = rated.length ? rated.reduce(function (a, e) { return a + Number(e.item.rating); }, 0) / rated.length : null;
    S.dist = [];
    for (var r = 0.5; r <= 5; r += 0.5) S.dist.push({ r: r, n: 0 });
    rated.forEach(function (e) { var idx = Math.round(Number(e.item.rating) * 2) - 1; if (S.dist[idx]) S.dist[idx].n++; });

    // timeline buckets
    var dated = [];
    entries.forEach(function (e) { e.dates.forEach(function (d) { dated.push({ d: d, item: e.item }); }); });
    S.dated = dated;
    if (per === 'all') {
      var ys = yearList.slice().reverse();
      if (ys.length) {
        var lo = +ys[0], hi = +ys[ys.length - 1]; ys = [];
        for (var y = lo; y <= hi; y++) ys.push(String(y));
      }
      S.timeline = ys.map(function (y) { return { label: y, key: y, m: 0, t: 0 }; });
      dated.forEach(function (x) {
        var b = S.timeline.find(function (t) { return t.key === x.d.slice(0, 4); });
        if (b) { if (x.item.type === 'tv') b.t++; else b.m++; }
      });
    } else {
      S.timeline = MONTHS.map(function (m, i) { return { label: m, key: i, m: 0, t: 0 }; });
      dated.forEach(function (x) { var b = S.timeline[+x.d.slice(5, 7) - 1]; if (b) { if (x.item.type === 'tv') b.t++; else b.m++; } });
    }
    // null when two are level
    S.busiest = clear(S.timeline, function (b) { return b.m + b.t; });

    // weekday
    S.dow = DAYS.map(function (d) { return { label: d, n: 0 }; });
    dated.forEach(function (x) { S.dow[weekday(x.d)].n++; });

    // genres
    var g = Object.create(null);
    entries.forEach(function (e) {
      (Array.isArray(e.item.genres) ? e.item.genres : []).forEach(function (name) {
        if (!name) return;
        g[name] = g[name] || { name: name, m: 0, t: 0, rs: 0, rn: 0 };
        if (e.item.type === 'tv') g[name].t++; else g[name].m++;
        if (num(e.item.rating)) { g[name].rs += Number(e.item.rating); g[name].rn++; }
      });
    });
    S.genres = Object.keys(g).map(function (k) { return g[k]; })
      .sort(function (a, b) { return (b.m + b.t) - (a.m + a.t) || a.name.localeCompare(b.name); });
    S.noGenre = entries.filter(function (e) { return !(e.item.genres || []).length && !e.item.detailsAt; }).length;
    S.topGenre = clear(S.genres, function (x) { return x.m + x.t; });
    S.lovedGenre = clear(S.genres.filter(function (x) { return x.rn >= 3; }), function (x) { return x.rs / x.rn; });

    // decades
    var dec = {};
    entries.forEach(function (e) { var y = num(e.item.year); if (y) { var k = Math.floor(y / 10) * 10; dec[k] = (dec[k] || 0) + 1; } });
    S.decades = Object.keys(dec).sort().map(function (k) { return { label: k < 1930 ? k + 's' : '’' + k.slice(2) + 's', n: dec[k] }; });

    // lists
    function byDateDesc(a, b) { return (b.item.watchedOn || '').localeCompare(a.item.watchedOn || ''); }
    S.top = rated.slice().sort(function (a, b) { return b.item.rating - a.item.rating || byDateDesc(a, b); }).slice(0, 10);
    S.favs = entries.filter(function (e) { return e.item.favorite; }).sort(byDateDesc);
    S.recent = dated.slice().sort(function (a, b) { return b.d.localeCompare(a.d); }).slice(0, 10);
    var withRt = S.movies.filter(function (e) { return num(e.item.runtime); });
    S.longest = withRt.slice().sort(function (a, b) { return b.item.runtime - a.item.runtime; })[0] || null;
    S.shortest = withRt.slice().sort(function (a, b) { return a.item.runtime - b.item.runtime; })[0] || null;
    var withYr = entries.filter(function (e) { return num(e.item.year); });
    S.oldest = withYr.slice().sort(function (a, b) { return a.item.year - b.item.year; })[0] || null;
    S.newest = withYr.slice().sort(function (a, b) { return b.item.year - a.item.year; })[0] || null;
    S.biggestShow = S.shows.map(function (e) { return e.item; }).concat(partial).map(function (i) { return { item: i, eps: tvSeen(i, per).eps }; })
      .filter(function (e) { return e.eps; }).sort(function (a, b) { return b.eps - a.eps; })[0] || null;
    S.mostRewatched = entries.filter(function (e) { return e.n > 1; }).sort(function (a, b) { return b.n - a.n; })[0] || null;

    // library counts (all time)
    S.lib = { watchlist: 0, watching: 0, watched: 0 };
    all.forEach(function (i) { if (!i.stopped || i.status !== 'watching') S.lib[i.status]++; });
    S.watchingNow = all.filter(function (i) { return i.status === 'watching' && !i.stopped; });
    return S;
  }

  /* ---------- rendering pieces ---------- */
  function openBtn(item, inner, cls) {
    return '<button type="button" class="' + (cls || '') + '" data-stats-open="' + esc(item.id) + '" aria-label="' + esc(item.title) + '">' + inner + '</button>';
  }

  function periodBar(S) {
    var opts = [{ k: 'all', l: 'All time' }].concat(S.years.map(function (y) { return { k: y, l: y }; }));
    return '<div class="st-periods" role="group" aria-label="Time period"><div class="seg">' + opts.map(function (o) {
      return '<button type="button" data-stats-period="' + esc(o.k) + '" aria-pressed="' + (o.k === S.per) + '">' + esc(o.l) + '</button>';
    }).join('') + '</div></div>';
  }

  function narrative(S) {
    var isAll = S.per === 'all';
    var b = function (s) { return '<b>' + s + '</b>'; };
    var parts = [];
    var lead = isAll ? 'All told, you’ve watched ' : 'In ' + esc(S.per) + ' you watched ';
    var mix = [];
    if (S.movies.length) mix.push(plural(S.movies.length, 'movie'));
    if (S.shows.length) mix.push(plural(S.shows.length, 'show'));
    var s1 = lead + b(plural(S.entries.length, 'title'));
    if (mix.length === 2) s1 += ' (' + mix[0] + ' and ' + mix[1] + ')';
    if (S.totalHours >= 1) s1 += ', about ' + b(fmtHours(S.totalHours) + (S.totalHours === 1 ? ' hour' : ' hours')) + ' of screen time' + (S.partial.length ? ' including ' + plural(S.partial.length, 'show') + (isAll || S.per === String(new Date().getFullYear()) ? ' you haven’t finished' : ' you didn’t finish that year') : '');
    parts.push(s1 + '.');
    if (S.totalHours >= 48) parts.push('That’s ' + b((Math.round(S.totalHours / 24 * 10) / 10) + ' days') + ' straight.');
    if (S.busiest && (S.busiest.m + S.busiest.t) > 1 && S.timeline.length > 1) {
      parts.push(isAll
        ? 'Your biggest year was ' + b(esc(S.busiest.label)) + ' with ' + plural(S.busiest.m + S.busiest.t, 'watch', 'watches') + '.'
        : 'Your busiest month was ' + b(MONTHS_LONG[S.busiest.key]) + ' (' + plural(S.busiest.m + S.busiest.t, 'watch', 'watches') + ').');
    }
    if (S.topGenre && S.topGenre.m + S.topGenre.t > 1) {
      var g = S.topGenre;
      var s3 = 'You watched ' + b(esc(g.name)) + ' most';
      if (S.lovedGenre && S.lovedGenre.name !== g.name) s3 += ', but rated ' + b(esc(S.lovedGenre.name)) + ' highest (' + rateLabel(S.lovedGenre.rs / S.lovedGenre.rn) + '★ avg)';
      parts.push(s3 + '.');
    }
    if (S.top.length) {
      var best = S.rated.filter(function (e) { return e.item.rating === S.top[0].item.rating; }).length;
      var names = S.top.slice(0, Math.min(best, 3)).map(function (e) { return b(esc(e.item.title)); });
      parts.push('Top rated: ' + list(best > 3 ? names.concat((best - 3) + ' more') : names) + ' at ' + rateLabel(S.top[0].item.rating) + '★.');
    }
    if (S.avg != null && S.rated.length >= 3) parts.push('You gave an average of ' + b(rateLabel(S.avg) + '★') + ' across ' + plural(S.rated.length, 'rating') + '.');
    var topDow = clear(S.dow, function (d) { return d.n; });
    if (S.dated.length >= 8 && topDow) parts.push(b(DAYS_LONG[S.dow.indexOf(topDow)]) + ' are your go-to watch day.');
    return parts.join(' ');
  }

  function wrapUp(S) {
    var title = S.per === 'all' ? 'Your all-time recap' : 'Your ' + esc(S.per) + ' wrap-up';
    var strip = S.top.slice(0, 6);
    return '<section class="st-wrap" aria-label="' + title + '">' +
      '<div class="st-wrap-in">' +
        '<div class="st-eyebrow">' + title + '</div>' +
        '<p class="st-story">' + narrative(S) + '</p>' +
      '</div>' +
      (strip.length ? '<div class="st-strip">' + strip.map(function (e, i) {
        return openBtn(e.item, poster(e.item, 'w185') + '<span class="st-rank">' + (i + 1) + '</span>', 'st-strip-item');
      }).join('') + '</div>' : '') +
    '</section>';
  }

  function kpi(val, label, sub, cls) {
    return '<div class="kpi' + (cls ? ' ' + cls : '') + '"><b>' + val + '</b><span>' + label + '</span>' + (sub ? '<small>' + sub + '</small>' : '') + '</div>';
  }

  function kpis(S) {
    var dash = '—';
    var mh = S.movieHours >= 0.05 ? fmtHours(S.movieHours) : dash;
    var th = S.tvHours >= 0.05 ? fmtHours(S.tvHours) : dash;
    var avg = S.avg != null ? rateLabel(S.avg) + '<i class="st-star">★</i>' : dash;
    var mp = S.entries.length ? Math.round(S.movies.length / S.entries.length * 100) : 0;
    function miss(load, unknown, what) { return load ? plural(load, what) + ' still loading' : unknown ? plural(unknown, what) + ' with unknown length' : ''; }
    var html = '<div class="kpis st-kpis">' +
      kpi(fmtInt(S.entries.length), 'Titles watched', S.rewatchCount ? '+' + plural(S.rewatchCount, 'rewatch', 'rewatches') : '', 'st-hl') +
      kpi(fmtInt(S.movies.length), 'Movies', '<span class="st-dot m"></span>' + (S.movies.length ? mp + '% of titles' : '')) +
      kpi(fmtInt(S.shows.length), 'TV shows', '<span class="st-dot t"></span>' + (S.shows.length ? (100 - mp) + '% of titles' : '')) +
      kpi(mh, 'Hours of movies', miss(S.movieMissing, S.movieUnknown, 'movie')) +
      kpi(S.seasons ? fmtInt(S.seasons) : dash, 'Seasons of TV', S.eps ? plural(S.eps, 'episode') : '') +
      kpi(th, 'Hours of TV', miss(S.tvMissing, S.tvUnknown, 'show') || (S.tvHours ? 'estimated' : '')) +
      kpi(avg, 'Average rating', S.rated.length ? plural(S.rated.length, 'title') + ' rated' : 'nothing rated yet') +
      kpi(S.totalHours >= 0.05 ? fmtHours(S.totalHours) : dash, 'Total hours', S.totalHours >= 24 ? (Math.round(S.totalHours / 24 * 10) / 10) + ' days' : '') +
      '</div>';
    return html;
  }

  function library(S) {
    function tile(n, label, tab, icon) {
      return '<button type="button" class="st-lib-tile" data-stats-tab="' + tab + '"><span class="st-lib-ic">' + icon + '</span><b>' + fmtInt(n) + '</b><span>' + label + '</span></button>';
    }
    return '<div class="st-lib">' +
      tile(S.lib.watchlist, 'To watch', 'watchlist', '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4-6 4z"/></svg>') +
      tile(S.lib.watching, 'Watching', 'watching', '<svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>') +
      tile(S.lib.watched, 'Watched', 'watched', '<svg viewBox="0 0 24 24"><path d="m4 12 5 5L20 6"/></svg>') +
      '</div>';
  }

  function legend() {
    return '<div class="st-legend"><span><i class="st-dot m"></i>Movies</span><span><i class="st-dot t"></i>TV</span></div>';
  }

  // bar height: the column minus its number and label
  function h(ratio) { return ratio ? 'calc((100% - 35px) * ' + ratio.toFixed(4) + ')' : '0'; }
  function timelineChart(S) {
    var max = Math.max.apply(null, S.timeline.map(function (b) { return b.m + b.t; }).concat([1]));
    var title = S.per === 'all' ? 'Watched per year' : 'Watched per month';
    if (!S.timeline.length || !S.dated.length) return box(title, '<p class="st-empty-note">' + (S.entries.length ? 'Add watch dates to see when you watch.' : 'Finished titles show up here.') + '</p>', 'st-wide');
    var bars = S.timeline.map(function (b, i) {
      var tot = b.m + b.t;
      var tip = esc(b.label) + ': ' + plural(tot, 'watch', 'watches') + (tot ? ' (' + plural(b.m, 'movie') + ', ' + b.t + ' TV)' : '');
      return '<div class="st-col' + (tot === max && tot ? ' st-max' : '') + '" title="' + tip + '">' +
        '<em>' + (tot || '') + '</em>' +
        '<div class="st-stack" style="height:' + h(tot / max) + '">' +
          (b.t ? '<i class="t" style="flex:' + b.t + '"></i>' : '') +
          (b.m ? '<i class="m" style="flex:' + b.m + '"></i>' : '') +
        '</div><span>' + (S.timeline.length > 15 && (S.timeline.length - 1 - i) % 2 ? '&nbsp;' : esc(S.per === 'all' && S.timeline.length > 9 ? '’' + b.label.slice(2) : b.label)) + '</span></div>';
    }).join('');
    return box(title, legend() + '<div class="st-cols' + (S.timeline.length > 8 ? ' dense' : '') + '">' + bars + '</div>', 'st-wide');
  }

  function ratingChart(S) {
    if (!S.rated.length) return box('Your ratings', '<p class="st-empty-note">Rate titles to see your rating spread.</p>');
    var max = Math.max.apply(null, S.dist.map(function (d) { return d.n; }).concat([1]));
    var bars = S.dist.map(function (d) {
      return '<div class="st-col" title="' + rateLabel(d.r) + ' stars: ' + plural(d.n, 'title') + '"><em>' + (d.n || '') + '</em>' +
        '<div class="st-stack" style="height:' + h(d.n / max) + '"><i class="r" style="flex:1"></i></div>' +
        '<span>' + (d.r < 1 ? '½' : Math.floor(d.r) + (d.r % 1 ? '½' : '')) + '</span></div>';
    }).join('');
    return box('Your ratings', '<div class="st-cols st-rate">' + bars + '</div><div class="st-axis-note"><span>½★</span><span>avg ' + (S.avg != null ? rateLabel(S.avg) : '—') + '★</span><span>5★</span></div>');
  }

  function genreChart(S) {
    if (!S.genres.length) {
      return box('Top genres', '<p class="st-empty-note">' + (S.entries.length ? 'Genres fill in as details load.' : 'Nothing here yet.') + '</p>');
    }
    var top = S.genres.slice(0, 8);
    var max = Math.max.apply(null, top.map(function (g) { return g.m + g.t; }).concat([1]));
    var rows = top.map(function (g) {
      var tot = g.m + g.t;
      return '<div class="st-hrow" title="' + esc(g.name) + ': ' + plural(g.m, 'movie') + ', ' + g.t + ' TV">' +
        '<span class="st-hname">' + esc(g.name) + '</span>' +
        '<span class="st-htrack"><span class="st-hfill" style="width:' + (tot / max * 100).toFixed(1) + '%">' +
          (g.m ? '<i class="m" style="flex:' + g.m + '"></i>' : '') + (g.t ? '<i class="t" style="flex:' + g.t + '"></i>' : '') +
        '</span></span><span class="st-hval">' + tot + '</span></div>';
    }).join('');
    var note = S.noGenre ? '<p class="st-foot">' + plural(S.noGenre, 'title') + ' without genres yet</p>' : '';
    return box('Top genres', legend() + '<div class="st-hbars">' + rows + '</div>' + note);
  }

  function splitBox(S) {
    var m = S.movies.length, t = S.shows.length, tot = m + t;
    var mh = S.movieHours, th = S.tvHours, ht = mh + th;
    var html = '<div class="st-split-label"><span><i class="st-dot m"></i>Movies <b>' + m + '</b></span><span>TV <b>' + t + '</b><i class="st-dot t"></i></span></div>' +
      '<div class="st-split" title="' + m + ' movies, ' + t + ' TV shows">' +
        (m ? '<i class="m" style="flex:' + m + '"></i>' : '') + (t ? '<i class="t" style="flex:' + t + '"></i>' : '') + '</div>' +
      (tot ? '<div class="st-split-cap">by title · ' + Math.round(m / tot * 100) + '% / ' + (100 - Math.round(m / tot * 100)) + '%</div>' : '');
    if (ht > 0) {
      html += '<div class="st-split st-split-h" title="' + fmtHours(mh) + ' h movies, ' + fmtHours(th) + ' h TV">' +
        (mh ? '<i class="m" style="flex:' + mh.toFixed(2) + '"></i>' : '') + (th ? '<i class="t" style="flex:' + th.toFixed(2) + '"></i>' : '') + '</div>' +
        '<div class="st-split-cap">by hours · ' + fmtHours(mh) + ' h / ' + fmtHours(th) + ' h</div>';
    } else if (S.movieMissing || S.tvMissing) {
      html += '<p class="st-foot">Hours fill in as details load.</p>';
    }
    return box('Movies vs TV', html, 'st-third');
  }

  function smallBars(title, data, emptyMsg, hlMax) {
    var cls = 'st-third';
    var total = data.reduce(function (a, d) { return a + d.n; }, 0);
    if (!total) return box(title, '<p class="st-empty-note">' + emptyMsg + '</p>', cls);
    var max = Math.max.apply(null, data.map(function (d) { return d.n; }).concat([1]));
    return box(title, '<div class="st-cols st-small">' + data.map(function (d) {
      return '<div class="st-col' + (hlMax && d.n === max ? ' st-max' : '') + '" title="' + esc(d.label) + ': ' + plural(d.n, 'title') + '"><em>' + (d.n || '') + '</em>' +
        '<div class="st-stack" style="height:' + h(d.n / max) + '"><i class="r" style="flex:1"></i></div><span>' + esc(d.label) + '</span></div>';
    }).join('') + '</div>', cls);
  }

  function box(title, inner, cls) {
    return '<section class="box st-box' + (cls ? ' ' + cls : '') + '"><h3>' + title + '</h3>' + inner + '</section>';
  }

  function posterRow(title, arr, showRating) {
    if (!arr.length) return '';
    return '<h2 class="section-title">' + title + '</h2><div class="st-row">' + arr.map(function (e) {
      var it = e.item;
      return openBtn(it, poster(it, 'w185') +
        '<span class="st-pt">' + esc(it.title) + '</span>' +
        (showRating && num(it.rating) ? (window.UI && UI.starsHTML ? UI.starsHTML(Number(it.rating)) : '<span class="mini-stars">' + esc(starText(Number(it.rating))) + '</span>') : '<span class="st-ps">' + esc(it.year || '') + '</span>'), 'st-pcard');
    }).join('') + '</div>';
  }

  function records(S) {
    var recs = [];
    function rec(label, e, value) { if (e) recs.push({ label: label, item: e.item, value: value }); }
    rec('Longest movie', S.longest, S.longest && UI.fmtRuntime(S.longest.item.runtime));
    if (S.shortest && S.longest && S.shortest.item.id !== S.longest.item.id)
      rec('Shortest movie', S.shortest, UI.fmtRuntime(S.shortest.item.runtime));
    rec('Oldest release', S.oldest, S.oldest && String(S.oldest.item.year));
    if (S.newest && S.oldest && S.newest.item.id !== S.oldest.item.id) rec('Newest release', S.newest, String(S.newest.item.year));
    rec('Biggest binge', S.biggestShow, S.biggestShow && plural(S.biggestShow.eps, 'episode'));
    rec('Most rewatched', S.mostRewatched, S.mostRewatched && S.mostRewatched.n + '× watched');
    if (!recs.length) return '';
    return '<h2 class="section-title">Records</h2><div class="st-records">' + recs.map(function (r) {
      return openBtn(r.item, '<span class="st-rec-poster">' + poster(r.item, 'w92') + '</span>' +
        '<span class="st-rec-txt"><small>' + esc(r.label) + '</small><b>' + esc(r.item.title) + '</b><span>' + esc(r.value) + '</span></span>', 'st-rec');
    }).join('') + '</div>';
  }

  function recent(S) {
    if (!S.recent.length) return '';
    return '<h2 class="section-title">Recently watched</h2><div class="st-recent">' + S.recent.map(function (x) {
      var it = x.item;
      return openBtn(it, '<span class="st-rc-poster">' + poster(it, 'w92') + '</span>' +
        '<span class="st-rc-main"><b>' + esc(it.title) + '</b><small>' + (it.type === 'tv' ? 'TV' : 'Movie') + (it.year ? ' · ' + esc(it.year) : '') + '</small></span>' +
        '<span class="st-rc-side">' + (num(it.rating) ? UI.starsHTML(Number(it.rating)) : '') + '<small>' + esc(fmtDate(x.d)) + '</small></span>', 'st-rc');
    }).join('') + '</div>';
  }

  function watchingNow(S) {
    if (S.per !== 'all' || !S.watchingNow.length) return '';
    return posterRow('Watching now', S.watchingNow.slice(0, 12).map(function (i) { return { item: i }; }), false);
  }

  function build() {
    var all = items();
    var S = compute(all, period);
    period = S.per;
    var head = '<div class="page-head"><h1>Stats</h1></div>';

    if (!all.length) {
      return head + '<div class="empty"><h2>No stats yet</h2><p>Add movies and shows to your library and your stats will show up here.</p><p><button type="button" class="btn primary" data-stats-search>Find a title</button></p></div>';
    }

    var out = head + library(S) + periodBar(S);

    var note = '';
    if (S.undated && S.per === 'all') {
      note = '<div class="st-note"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg><p>' +
        plural(S.undated, 'title has', 'titles have') + ' no watch date yet, so ' + (S.undated === 1 ? 'it only counts' : 'they only count') +
        ' in All time. Open a title and set <b>Date watched</b> to place it in a year.</p></div>';
    } else if (S.undated && S.per !== 'all') {
      note = '<div class="st-note subtle"><p>' + plural(S.undated, 'undated title') + ' not included. ' + (S.undated === 1 ? 'It shows' : 'They show') + ' in All time.</p></div>';
    }

    if (!S.entries.length && !S.partial.length) {
      return out + note + '<div class="empty"><h2>Nothing watched ' + (S.per === 'all' ? 'yet' : 'in ' + esc(S.per)) + '</h2><p>Mark something as watched and it will show up here.</p></div>' + watchingNow(S);
    }

    var loading = (S.movieMissing || S.tvMissing || S.noGenre) ? '<p class="st-foot st-loading">Hours and genres fill in as details load.</p>' : '';

    out += note + (S.entries.length ? wrapUp(S) : '') + kpis(S) + loading +
      '<div class="st-grid">' +
        timelineChart(S) +
        genreChart(S) +
        ratingChart(S) +
        splitBox(S) +
        smallBars('Release decades', S.decades, S.entries.length ? 'Release years fill in as details load.' : 'Finished titles show up here.', true) +
        smallBars('Day of the week', S.dow, S.entries.length ? 'Add watch dates to see your watch nights.' : 'Finished titles show up here.', true) +
      '</div>' +
      posterRow(S.per === 'all' ? 'Highest rated' : 'Highest rated in ' + esc(S.per), S.top, true) +
      posterRow('Favorites', S.favs.slice(0, 20), true) +
      watchingNow(S) +
      records(S) +
      recent(S);
    return out;
  }

  var ROWS = '.st-periods,.st-strip,.st-row';
  // Redraw in place: sideways scroll of the rows and the keyboard position stay.
  function paint() {
    if (!root) return;
    function name(el) { var h = el.classList.contains('st-row') && el.previousElementSibling; return el.className + (h ? h.textContent : ''); }
    var x = {};
    root.querySelectorAll(ROWS).forEach(function (el) { x[name(el)] = el.scrollLeft; });
    var a = document.activeElement, sel = '';
    if (a && root.contains(a)) ['data-stats-period', 'data-stats-open', 'data-stats-tab'].forEach(function (k) {
      if (a.hasAttribute(k)) sel = '.' + (a.className.split(' ')[0] || 'seg button') + '[' + k + '="' + CSS.escape(a.getAttribute(k)) + '"]';
    });
    try { root.innerHTML = build(); }
    catch (e) { console.error('Stats render failed', e); root.innerHTML = '<div class="empty"><h2>Stats unavailable</h2><p>Something went wrong building your stats.</p></div>'; }
    root.querySelectorAll(ROWS).forEach(function (el) { if (x[name(el)]) el.scrollLeft = x[name(el)]; });
    if (sel) { var b = root.querySelector(sel); if (b) b.focus({ preventScroll: true }); }
  }
  function centerPeriod() {
    var bar = root.querySelector('.st-periods'), b = bar && bar.querySelector('[aria-pressed=true]');
    if (b) bar.scrollLeft += b.getBoundingClientRect().left + b.offsetWidth / 2 - bar.getBoundingClientRect().left - bar.offsetWidth / 2;
  }

  function onClick(e) {
    var p = e.target.closest('[data-stats-period]');
    if (p) {
      period = p.getAttribute('data-stats-period');
      try { sessionStorage.setItem(KEY, period); } catch (err) { /* ignore */ }
      var y = window.scrollY;
      paint();
      window.scrollTo(0, y);
      var btn = root.querySelector('[data-stats-period="' + period + '"]');
      if (btn) btn.focus({ preventScroll: true });
      centerPeriod();
      return;
    }
    var o = e.target.closest('[data-stats-open]');
    if (o && window.Detail && Detail.open) { Detail.open(o.getAttribute('data-stats-open')); return; }
    if (e.target.closest('[data-stats-search]')) { document.getElementById('openSearch').click(); return; }
    var t = e.target.closest('[data-stats-tab]');
    if (t) {
      var tabBtn = document.querySelector('[data-tab="' + t.getAttribute('data-stats-tab') + '"]');
      if (tabBtn) tabBtn.click();
      // the tile counts what you're watching, so don't land on the stopped ones
      var st = document.querySelector('[data-chip=stopped][aria-pressed=true]'); if (st) st.click();
    }
  }

  function schedule() {
    if (!root || !root.isConnected) return;
    clearTimeout(timer);
    timer = setTimeout(function () {
      if (!root || !root.isConnected) return;
      var y = window.scrollY;
      paint();
      if (Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y);
    }, 250);
  }

  function render(container) {
    if (!container) return;
    root = document.createElement('div');
    root.className = 'stats-page';
    root.addEventListener('click', onClick);
    container.innerHTML = '';
    container.appendChild(root);
    paint();
    centerPeriod();
    if (!hooked && window.Data && Data.on) {
      hooked = true;
      Data.on('change', schedule);
      Data.on('import', schedule);
    }
  }

  window.Stats = { render: render, _compute: compute };
})();
