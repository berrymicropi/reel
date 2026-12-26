#!/usr/bin/env node
// Focused tests for data.js (window.Data) — loads only seed.js + data.js on a blank page with the network mocks.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '/opt/node22/lib/node_modules/playwright');
const { installMocks, createGistStore, createRepoStore, CATALOG, SEED, PROVIDERS, personFor } = require('./mocks');

const APP_DIR = process.env.APP_DIR || path.join(__dirname, '..');
const PORT = parseInt(process.env.PORT || '5191', 10);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const TMDB_KEY = 'test-tmdb-key-0123456789abcdef';
const OMDB_KEY = 'testomdb';
const GH_TOKEN = 'ghp_TestToken0123456789';
const ROWS = SEED.rows;
const N = ROWS.length;

function server() {
  const s = http.createServer((req, res) => {
    const u = new URL(req.url, ORIGIN);
    if (u.pathname === '/' || u.pathname === '/data.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><title>data</title><body><script src="seed.js"></script><script src="config.js"></script><script src="data.js"></script></body>');
    }
    const file = path.join(APP_DIR, path.normalize(u.pathname));
    fs.readFile(file, (err, d) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }); res.end(d);
    });
  });
  return new Promise(r => s.listen(PORT, '127.0.0.1', () => r(s)));
}

let pass = 0, fail = 0;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function ok(c, msg) { if (c) { pass++; console.log('  ✓ ' + msg); } else { fail++; console.log('  ✗ ' + msg); } }
async function waitFor(fn, timeout = 20000, msg = 'condition') {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (await fn()) return true; await sleep(150); }
  throw new Error('timeout: ' + msg);
}

let browser;
async function newPage(opts = {}) {
  const ctx = await browser.newContext({ storageState: opts.storage });
  const mocks = installMocks(ctx, { gistStore: opts.gistStore, repoStore: opts.repoStore });
  await mocks.ready;
  // Deploy-time config.js (what the owner's build fills in); default = the shipped placeholder file.
  // (The shipped config.js has real keys built in, so it is always replaced here.)
  {
    const config = opts.config || { tmdbKey: '', omdbKey: '', region: 'US', sync: { provider: 'github-repo', owner: '', repo: '', path: 'reel-library.json', branch: 'main', token: '' } };
    await ctx.route(ORIGIN + '/config.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8',
      body: 'window.REEL_CONFIG = ' + JSON.stringify(config) + ';' }));
  }
  const page = await ctx.newPage();
  page._errors = [];
  page._console = [];
  page.on('pageerror', e => page._errors.push(e.message));
  page.on('console', m => page._console.push(m.text()));
  await page.goto(ORIGIN + '/data.html');
  await page.waitForFunction(() => window.Data);
  return { ctx, page, mocks };
}
const counts = (page) => page.evaluate(() => {
  const l = Data.items(); const c = { total: l.length, watched: 0, watchlist: 0, watching: 0, rated: 0 };
  l.forEach(i => { c[i.status]++; if (i.rating) c.rated++; }); return c;
});

(async () => {
  const srv = await server();
  browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  let snapshot;
  try {
    console.log('seed');
    {
      const { page, ctx } = await newPage();
      const c = await counts(page);
      const expW = ROWS.filter(r => r[4] === 'watched').length, expL = ROWS.filter(r => r[4] === 'watchlist').length;
      ok(c.total === N && N === 241, `seed creates ${N} items (got ${c.total})`);
      ok(c.watched === expW && expW === 214 && c.watchlist === expL && expL === 27, `214 watched / 27 watchlist (got ${c.watched}/${c.watchlist})`);
      ok(c.rated === ROWS.filter(r => r[5]).length, `ratings imported (${c.rated})`);
      const s0 = await page.evaluate(() => Data.get('seed-0'));
      ok(s0.title === ROWS[0][0] && s0.match === 'none' && s0.q.title === ROWS[0][0] && s0.updatedAt === s0.addedAt, 'seed-0 shape');
      const withDate = ROWS.findIndex(r => r[7]);
      const sd = await page.evaluate((i) => Data.get('seed-' + i), withDate);
      ok(sd.watchedOn === ROWS[withDate][7], 'watchedOn from row');
      const tvEp = ROWS.findIndex(r => r[1] === 'tv' && r[10] > 0), rev = ROWS.findIndex(r => r[11]);
      const sx = await page.evaluate(([a, b]) => [Data.get('seed-0'), Data.get('seed-' + a), Data.get('seed-' + b)], [tvEp, rev]);
      ok(sx[0].imdbId === ROWS[0][9] && sx[0].q.imdbId === ROWS[0][9], 'imdbId from seed row');
      ok(sx[1].epRuntime === ROWS[tvEp][10] && sx[1].runtime === null, 'epRuntime from seed row (tv)');
      ok(sx[2].q.needsReview === true && sx[0].q.needsReview === false, 'needsReview carried in q');
      // reload: no duplicates
      await page.reload(); await page.waitForFunction(() => window.Data);
      ok((await counts(page)).total === N, 'reload does not re-seed');
      // patch semantics
      const r = await page.evaluate(() => {
        const id = Data.items().find(i => i.status === 'watchlist').id;
        let ev = 0; Data.on('change', () => ev++);
        const a = Data.patch(id, { status: 'watched', rating: 3.7 });
        const b = Data.patch(id, { status: 'watching' });
        return { wo: a.watchedOn, rating: a.rating, so: b.startedOn, today: Data.today(), ev };
      });
      ok(r.wo === r.today && r.rating === 3.5 && r.so === r.today && r.ev === 2, 'patch fills dates, rounds rating to 0.5, emits change');
      // localStorage throwing must not break load
      const p2 = await ctx.newPage();
      await p2.addInitScript(() => {
        Storage.prototype.setItem = function () { throw new Error('QuotaExceeded'); };
        Storage.prototype.getItem = function () { throw new Error('SecurityError'); };
      });
      await p2.goto(ORIGIN + '/data.html'); await p2.waitForFunction(() => window.Data);
      ok((await counts(p2)).total === N, 'works when localStorage throws (memory fallback)');
      await ctx.close();
    }

    console.log('import / matching');
    {
      const { page, ctx, mocks } = await newPage();
      const progress = [];
      await page.exposeFunction('__prog', (p) => progress.push(p));
      await page.evaluate((k) => { Data.on('import', p => window.__prog(p)); Data.setSettings({ tmdbKey: k, omdbKey: 'testomdb' }); }, TMDB_KEY);
      const t0 = Date.now();
      await waitFor(async () => { const s = await page.evaluate(() => Data.importState()); return !s.running && s.unmatched < N && s.done === s.total; }, 60000, 'import finish');
      console.log(`    import ${((Date.now() - t0) / 1000).toFixed(1)}s, searches=${mocks.count('tmdb:search')}`);
      const its = await page.evaluate(() => Data.all());
      let right = 0; const wrong = [];
      its.forEach(it => {
        const idx = +it.id.replace('seed-', '');
        const e = CATALOG.expected.bySeedIndex[idx];
        if (e && it.tmdbId === e.id && it.type === e.type) right++; else wrong.push(`${it.q.title} (${it.q.year}) -> ${it.title} ${it.year} #${it.tmdbId} ${it.match}`);
      });
      ok(right / N >= 0.95, `matched ${right}/${N} correctly`);
      if (wrong.length) console.log('    wrong:', wrong.slice(0, 10).join(' | '));
      ok(its.filter(i => i.match === 'ok').length >= 0.95 * N, 'most matches confident (ok)');
      ok(its.every(i => /^seed-\d+$/.test(i.id)), 'ids unchanged');
      ok(progress.length > 10 && progress[progress.length - 1].done === progress[progress.length - 1].total && progress.some(p => p.running), 'import progress events');
      const acct = its.find(i => i.q.title === 'The Accountant²');
      ok(acct && acct.match === 'ok', 'special-char title (²) matched');
      ok(its.find(i => i.q.title === 'Ballerina').year === 2025, 'hard decoy avoided via year');
      ok(its.every(i => i.genres.length > 0 && i.poster), 'genres + posters filled');
      const withImdb = ROWS.filter(r => /^tt\d+$/.test(r[9])).length;
      ok(mocks.count('tmdb:find') === withImdb && mocks.count('tmdb:search') <= 3 * (N - withImdb), `matched via /find first (${mocks.count('tmdb:find')} finds, ${mocks.count('tmdb:search')} searches)`);
      const revIdx = ROWS.map((r, i) => r[11] ? i : -1).filter(i => i >= 0);
      ok(revIdx.length > 0 && revIdx.every(i => its.find(x => x.id === 'seed-' + i).match === 'review'), `needsReview rows -> match 'review' (${revIdx.length})`);
      ok(its.filter(i => /^tt\d+$/.test(i.q.imdbId)).every(i => i.imdbId === i.q.imdbId), 'seed imdbId kept on match');
      // background details
      await waitFor(() => page.evaluate(() => Data.items().every(i => i.detailsAt)), 60000, 'enrich');
      const st = await page.evaluate(() => {
        const l = Data.items();
        return { tvSeasons: l.filter(i => i.type === 'tv').every(i => i.seasons > 0 && i.epRuntime === 50 && i.rtFor === i.airedSeasons && i.seasonEps.length === i.seasons),
          mvRuntime: l.filter(i => i.type === 'movie').every(i => i.runtime > 0), imdb: l.every(i => /^tt/.test(i.imdbId)) };
      });
      ok(st.tvSeasons && st.mvRuntime && st.imdb, 'background details filled runtime/seasons/imdbId ' + JSON.stringify(st));
      const st2 = await page.evaluate(() => {
        const l = Data.items();
        return { seen: l.filter(i => i.type === 'tv' && i.status !== 'watchlist').every(i => i.seenSeasons === i.seasons),
          wlSeen: l.filter(i => i.type === 'tv' && i.status === 'watchlist').every(i => i.seenSeasons === null),
          stream: l.every(i => Array.isArray(i.streamIds) && i.streamIds.length > 0 && !i.streamSince), alerts: Data.alerts().length };
      });
      ok(st2.seen && st2.wlSeen && st2.stream && st2.alerts === 0, 'seenSeasons + streamIds filled, no alerts after import ' + JSON.stringify(st2));
      ok(!mocks.calls.some(c => c.unhandled), 'no unhandled TMDB paths');
      const stored = await page.evaluate(() => localStorage.getItem('reel.items'));
      ok(!/"cast"|"providers"/.test(stored), 'stored items lean');
      await sleep(700); // let the throttled save flush
      snapshot = await ctx.storageState();

      // add(): existing title -> no duplicate, new -> movie-<id>
      const r = await page.evaluate(async () => {
        const hits = await Data.search('Prisoners');
        const res = hits.find(h => h.title === 'Prisoners');
        const before = Data.items().length;
        const a = Data.add(res, 'watched');
        const extra = (await Data.search('Dune: Part Two'))[0];
        const b = Data.add(extra, 'watchlist');
        const b2 = Data.add(extra, 'watching');
        return { sameId: a.id.startsWith('seed-'), before, after: Data.items().length, bid: b.id, b2: b2.id === b.id && b2.status === 'watching', tr: (await Data.trending()).length };
      });
      ok(r.sameId && r.after === r.before + 1 && /^movie-\d+$/.test(r.bid) && r.b2, 'add() dedupes and uses movie-<id> ' + JSON.stringify(r));
      ok(r.tr > 0, 'trending works');

      // resume: reset matching on half, reload mid-import
      console.log('details / scores');
      const d = await page.evaluate(async () => {
        const it = Data.items().find(i => i.type === 'tv' && i.match === 'ok');
        const d = await Data.details(it.type, it.tmdbId);
        const s = await Data.scores(d.imdbId);
        const s2 = await Data.scores(d.imdbId);
        return { d, s, s2, cached: !!JSON.parse(localStorage.getItem('reel.scores'))[d.imdbId] };
      });
      ok(d.d.providers && d.d.providers.flatrate.length > 0 && d.d.providers.link && d.d.providers.rent.length > 0, 'providers');
      ok(d.d.recs.length > 0 && d.d.recs[0].key && d.d.recs[0].tmdbId, 'recs');
      ok(d.d.trailer && d.d.trailer.key === 'dQw4w9WgXcQ' && d.d.trailer.site === 'YouTube', 'trailer');
      ok(d.d.cast.length > 0 && d.d.creators.length > 0 && d.d.certification === 'TV-MA' && d.d.seasons > 0 && d.d.network, 'cast/creators/cert/seasons');
      ok(d.s && d.s.imdb === '7.9' && d.s.rt === '91%' && d.s.mc === '80' && d.s.imdbVotes === '412,345', 'scores parsed ' + JSON.stringify(d.s));
      ok(d.cached && mocks.count('omdb') === 1, 'scores cached (1 OMDb call)');
      const md = await page.evaluate(async () => { const it = Data.items().find(i => i.type === 'movie' && i.match === 'ok'); return Data.details('movie', it.tmdbId); });
      ok(md.certification === 'R' && md.director.length && md.runtime > 0, 'movie details');
      // details: cast ids, crew, provider ids
      const dd = await page.evaluate(async () => {
        const mv = Data.items().find(i => i.type === 'movie' && i.match === 'ok');
        const tv = Data.items().find(i => i.type === 'tv' && i.match === 'ok');
        return { m: await Data.details('movie', mv.tmdbId), t: await Data.details('tv', tv.tmdbId) };
      });
      ok(dd.m.cast.every(c => c.id > 0) && dd.m.providers.flatrate.every(p => p.id > 0), 'details cast + providers carry ids');
      ok(dd.m.crew.length === 2 && dd.m.crew[0].job === 'Director' && dd.m.crew[1].job === 'Writer' && dd.m.crew.every(c => c.id && c.name) && !dd.m.crew.some(c => /Gaffer/.test(c.name)),
        'movie crew = director + writer ' + JSON.stringify(dd.m.crew));
      ok(dd.t.crew[0].job === 'Creator' && dd.t.crew.length === 3 && 'nextEpisode' in dd.t, 'tv crew starts with creator, nextEpisode present');

      console.log('providers / person');
      const pl = await page.evaluate(async () => { const a = await Data.providerList(); const b = await Data.providerList(); return { a, b }; });
      ok(pl.a.length === 11 && pl.a[0].name === 'Netflix' && pl.a[1].name === 'Peacock' && pl.a.every(p => p.id && p.name && p.logo) && pl.b.length === 11,
        'providerList merged movie+tv, deduped, sorted by region priority ' + pl.a.slice(0, 3).map(p => p.name));
      ok(mocks.count('tmdb:providerlist') === 2, 'providerList cached (2 calls)');
      const actor = dd.m.cast[0].id, exp = personFor(actor);
      const per = await page.evaluate((id) => Data.person(id), actor);
      const expKeys = new Set(exp.combined_credits.cast.map(c => c.media_type + '-' + c.id));
      ok(per.name === exp.name && per.bio && per.born && per.imdbId === exp.imdb_id && per.knownFor === 'Acting' && per.profile, 'person fields');
      ok(per.credits.length === expKeys.size && new Set(per.credits.map(c => c.key)).size === per.credits.length, `person credits deduped (${per.credits.length})`);
      const dup = per.credits.find(c => c.job === 'Producer');
      ok(dup && dup.character && /^as .+ · Producer$/.test(dup.role) && dup.departments.includes('Acting') && dup.departments.includes('Production'), 'cast+crew merged into one credit with role text ' + (dup && dup.role));
      ok(per.credits.every((c, i, a) => !i || (a[i - 1].popularity || 0) >= (c.popularity || 0)) && per.credits.every(c => c.tmdbId && c.type && 'date' in c), 'credits sorted by popularity, result-shaped');
      const per2 = await page.evaluate((id) => Data.person(id).then(p => p.credits.length), actor);
      ok(per2 === per.credits.length && mocks.count('tmdb:person') === 1, 'person cached');
      const dir = await page.evaluate((id) => Data.person(id), dd.m.crew[0].id);
      ok(dir.credits.length > 0 && dir.credits.every(c => c.job === 'Director' && c.role === 'Director'), 'director filmography');

      console.log('alerts');
      {
        const events = [];
        await page.exposeFunction('__alerts', (a) => events.push(a));
        await page.evaluate(() => Data.on('alerts', a => window.__alerts(a)));
        const before = mocks.count('tmdb:details');
        await page.evaluate(() => Data.refreshAlerts());
        ok(mocks.count('tmdb:details') === before, 'refreshAlerts respects the 24h gate (no fetches right after enrich)');
        const items0 = await page.evaluate(() => Data.items());
        const show = items0.find(i => i.type === 'tv' && i.status === 'watched' && i.match === 'ok');
        const show2 = items0.find(i => i.type === 'tv' && i.status === 'watched' && i.match === 'ok' && i.id !== show.id);
        const wlMovie = items0.find(i => i.type === 'movie' && i.status === 'watchlist' && i.match === 'ok');
        mocks.override('tv', show.tmdbId, { seasons: show.seasons + 1 });
        const in3 = await page.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + 3); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); });
        mocks.override('tv', show2.tmdbId, { next_episode_to_air: { air_date: in3, season_number: show2.seasons, episode_number: 5, name: 'Ep 5', runtime: 50 } });
        mocks.override('movie', wlMovie.tmdbId, { providersUS: { link: 'x', flatrate: [], rent: [], buy: [] } });
        let al = await page.evaluate(() => Data.refreshAlerts({ force: true }));
        const sAl = al.find(a => a.kind === 'season'), eAl = al.find(a => a.kind === 'episode');
        ok(al.length === 2 && sAl && sAl.id === `season:${show.id}:${show.seasons + 1}` && sAl.text.includes(`Season ${show.seasons + 1}`) && sAl.at > 0,
          'new-season alert ' + JSON.stringify(al));
        ok(eAl && eAl.itemId === show2.id && /New episode/.test(eAl.text) && eAl.date === in3, 'new-episode alert (within 14 days) ' + (eAl && eAl.text));
        await sleep(500);
        ok(events.length >= 1 && events[events.length - 1].length === 2, "'alerts' event emitted");
        ok(await page.evaluate((id) => Data.get(id).streamIds.length === 0, wlMovie.id), 'streamIds emptied when not streaming');
        // movie becomes streamable
        mocks.override('movie', wlMovie.tmdbId, { providersUS: { link: 'x', flatrate: [{ provider_id: 386, provider_name: 'Peacock', logo_path: '/l.jpg', display_priority: 0 }], rent: [], buy: [] } });
        al = await page.evaluate(() => Data.refreshAlerts({ force: true }));
        const stAl = al.find(a => a.kind === 'streaming');
        ok(stAl && stAl.itemId === wlMovie.id && /streaming on Peacock/.test(stAl.text), 'now-streaming alert ' + (stAl && stAl.text));
        // dismiss sticks across reload
        await page.evaluate((id) => Data.dismissAlert(id), sAl.id);
        ok(!(await page.evaluate(() => Data.alerts())).some(a => a.id === sAl.id), 'dismissed alert gone');
        await sleep(600);
        await page.reload(); await page.waitForFunction(() => window.Data);
        al = await page.evaluate(() => Data.alerts());
        ok(!al.some(a => a.kind === 'season') && al.some(a => a.kind === 'episode') && al.some(a => a.kind === 'streaming'), 'dismissal persists after reload');
        // another season after dismissing -> alert returns with the new count
        mocks.override('tv', show.tmdbId, { seasons: show.seasons + 2 });
        al = await page.evaluate(() => Data.refreshAlerts({ force: true }));
        const s2 = al.find(a => a.kind === 'season');
        ok(s2 && s2.id === `season:${show.id}:${show.seasons + 2}` && /2 new seasons/.test(s2.text), 'later season re-alerts ' + (s2 && s2.text));
        // watching the new season clears it
        await page.evaluate(([id, s]) => Data.patch(id, { progress: { s, e: 1 } }), [show.id, show.seasons + 2]);
        ok(!(await page.evaluate(() => Data.alerts())).some(a => a.kind === 'season'), 'progress into new season clears alert');
        // my services: a watchlist movie streaming on a chosen service alerts (no transition needed)
        const other = (await page.evaluate(() => Data.items())).find(i => i.type === 'movie' && i.status === 'watchlist' && i.id !== wlMovie.id && i.streamIds.length);
        await page.evaluate((p) => Data.setSettings({ myServices: [p, p, 'x'] }), other.streamIds[0]);
        await sleep(100);
        al = await page.evaluate(() => Data.alerts());
        const svc = await page.evaluate(() => Data.settings().myServices);
        ok(svc.length === 1 && al.some(a => a.kind === 'streaming' && a.itemId === other.id && a.providers.includes(other.streamIds[0])), 'myServices streaming alert');
        // status change away from watchlist removes the streaming alert
        await page.evaluate((id) => Data.patch(id, { status: 'watched' }), other.id);
        ok(!(await page.evaluate(() => Data.alerts())).some(a => a.itemId === other.id), 'watched movie drops streaming alert');
        await page.evaluate(() => Data.setSettings({ myServices: [] }));
        mocks.clearOverrides();
        ok(!page._errors.length, 'no page errors ' + page._errors.join('; '));
      }

      const jwt = 'eyJhbGciOiJIUzI1NiJ9.' + 'a'.repeat(80);
      const jr = await page.evaluate(async (k) => { Data.setSettings({ tmdbKey: k }); return (await Data.search('Heat')).length; }, jwt);
      const lastT = mocks.calls.filter(c => c.api === 'tmdb').pop();
      ok(jr > 0 && lastT.key === jwt && !/api_key/.test(lastT.query), 'JWT key sent as Bearer');
      const none = await page.evaluate(async () => { Data.setSettings({ omdbKey: '' }); return Data.scores('tt1234567'); });
      ok(none === null, 'scores null without key');
      await ctx.close();
    }

    console.log('resume');
    {
      // Start an import with slow TMDB, reload part-way, check it continues with the original total.
      const ctx = await browser.newContext();
      const mocks = installMocks(ctx, { tmdbDelay: 60 }); await mocks.ready;
      const page = await ctx.newPage();
      await page.goto(ORIGIN + '/data.html'); await page.waitForFunction(() => window.Data);
      await page.evaluate((k) => Data.setSettings({ tmdbKey: k }), TMDB_KEY);
      await waitFor(() => page.evaluate(() => Data.importState().done > 30), 30000, 'partial');
      await page.reload(); await page.waitForFunction(() => window.Data);
      await sleep(300);
      const s = await page.evaluate(() => Data.importState());
      ok(s.running && s.total === 241 && s.done > 20, 'resumes after reload ' + JSON.stringify(s));
      await waitFor(() => page.evaluate(() => !Data.importState().running && Data.importState().unmatched === 0), 60000, 'resume finish');
      ok((await counts(page)).total === N, 'no duplicates after resume');
      await ctx.close();
    }

    console.log('gist sync');
    {
      const gistStore = createGistStore();
      const L = await newPage({ storage: snapshot, gistStore });
      const P = await newPage({ gistStore });
      await L.page.evaluate((t) => Data.ghConnect(t), GH_TOKEN);
      const j = gistStore.firstJson();
      ok(j && j.version === 1 && Object.keys(j.items).length >= N && j.settings.tmdbKey === TMDB_KEY, 'laptop pushed library + keys');
      await P.page.evaluate((t) => Data.ghConnect(t), GH_TOKEN);
      ok(gistStore.gists.size === 1, 'phone reused gist');
      const pc = await counts(P.page), lc = await counts(L.page);
      ok(pc.total === lc.total && pc.watched === lc.watched, `phone has laptop library, no dupes (${pc.total} vs ${lc.total})`);
      ok(await P.page.evaluate((k) => Data.settings().tmdbKey === k && Data.items().filter(i => i.match === 'ok').length > 200, TMDB_KEY), 'phone adopted key + metadata');
      // laptop edit -> phone
      const id = await L.page.evaluate(() => { const i = Data.items().find(x => x.status === 'watchlist'); Data.patch(i.id, { rating: 4.5, notes: 'from laptop' }); return i.id; });
      try { await waitFor(() => { const g = gistStore.firstJson(); return g.items[id].rating === 4.5; }, 10000, 'auto-sync push'); }
      catch (e) { console.log('    debug L', JSON.stringify(await L.page.evaluate((id) => [Data.syncState(), Data.get(id).rating, Data.settings().gistId], id)), [...gistStore.gists.keys()], JSON.stringify(L.mocks.calls.filter(c => c.api === 'github').map(c => c.method + ' ' + c.path + ' ' + c.t)), JSON.stringify(P.mocks.calls.filter(c => c.api === 'github').map(c => c.method + ' ' + c.path + ' ' + c.t))); throw e; }
      const dbg = await P.page.evaluate(async (id) => { const s = await Data.sync(); return { s, it: Data.get(id) }; }, id);
      if (dbg.it.rating !== 4.5) console.log('    debug', 'P', JSON.stringify(P.mocks.calls.filter(c => c.api === 'github').map(c => c.method + ' ' + c.t)), 'L', JSON.stringify(L.mocks.calls.filter(c => c.api === 'github').map(c => c.method + ' ' + c.t)), JSON.stringify(gistStore.firstJson().items[id].rating), Date.now() % 100000, JSON.stringify(dbg.s), JSON.stringify(dbg.it), JSON.stringify(gistStore.firstJson().items[id]));
      ok(await P.page.evaluate((id) => Data.get(id).rating === 4.5 && Data.get(id).notes === 'from laptop', id), 'phone got laptop edit');
      // concurrent edits on both, different items + delete
      const [a, b] = await Promise.all([
        L.page.evaluate(() => { const i = Data.items().find(x => x.status === 'watched' && x.rating !== 2.5); Data.patch(i.id, { rating: 2.5 }); return i.id; }),
        P.page.evaluate(() => { const l = Data.items().filter(x => x.status === 'watched'); Data.patch(l[5].id, { favorite: true }); Data.remove(l[6].id); return [l[5].id, l[6].id]; }),
      ]);
      await L.page.evaluate(() => Data.sync()); await P.page.evaluate(() => Data.sync()); await L.page.evaluate(() => Data.sync());
      const res = await L.page.evaluate(([a, b, c]) => ({ a: Data.get(a).rating, b: Data.get(b).favorite, c: Data.get(c).deleted, n: Data.items().length }), [a, b[0], b[1]]);
      const resP = await P.page.evaluate(([a]) => ({ a: Data.get(a).rating, n: Data.items().length }), [a]);
      ok(res.a === 2.5 && res.b === true && res.c === true && resP.a === 2.5 && res.n === resP.n, 'both-way merge incl. tombstone ' + JSON.stringify([res, resP]));
      // background metadata refresh must not clobber a newer user edit from the other device
      const L2 = await L.page.evaluate((id) => Data.get(id).updatedAt, id);
      ok(typeof L2 === 'number', 'updatedAt numeric');
      // in-flight guard: many syncs at once -> serial
      const before = Object.values(L.mocks.counts).reduce((s, v) => s + v, 0);
      await L.page.evaluate(() => Promise.all([Data.sync(), Data.sync(), Data.sync()]));
      const st = await L.page.evaluate(() => Data.syncState());
      ok(st.status === 'idle' && st.last > 0, 'syncState idle ' + JSON.stringify(st));
      ok(!L.mocks.count('gh:noauth') && !P.mocks.count('gh:noauth'), 'auth on every GitHub call');
      // bad token
      const Bad = await newPage({ gistStore });
      const err = await Bad.page.evaluate(() => Data.ghConnect('').catch(e => e.message));
      ok(/token/i.test(err), 'empty token rejected');
      await Bad.ctx.close();
      const Bad2ctx = await browser.newContext(); const m2 = installMocks(Bad2ctx, { gistStore, badGhTokens: ['ghp_bad'] }); await m2.ready;
      const bp = await Bad2ctx.newPage(); await bp.goto(ORIGIN + '/data.html'); await bp.waitForFunction(() => window.Data);
      const e2 = await bp.evaluate(() => Data.ghConnect('ghp_bad').catch(e => e.message));
      ok(e2 === 'Token rejected', '401 -> Token rejected (' + e2 + ')');
      await Bad2ctx.close();

      console.log('export / import');
      const txt = await L.page.evaluate(() => Data.exportJSON());
      ok(!txt.includes(GH_TOKEN) && !/gistId/.test(txt), 'export excludes GitHub token/gist');
      const data = JSON.parse(txt);
      const cure = Object.values(data.items).find(i => i.title === 'Cure');
      cure.rating = 4.5; cure.notes = 'imported';
      const F = await newPage();
      const n = await F.page.evaluate((t) => Data.importJSON(t), JSON.stringify(data));
      const fc = await F.page.evaluate(() => { const c = Data.items().filter(i => i.title === 'Cure'); return { n: Data.items().length, c: c.length, r: c[0].rating, notes: c[0].notes, tm: c[0].tmdbId }; });
      const lcount = await L.page.evaluate(() => Data.items().length);
      ok(n > 0 && fc.n >= lcount && // titles removed over there are not removed here
        fc.n - lcount <= 1 && fc.c === 1 && fc.r === 4.5 && fc.notes === 'imported' && fc.tm, 'import roundtrip ' + n + ' ' + JSON.stringify(fc));
      // plain array import
      const n2 = await F.page.evaluate(() => Data.importJSON(JSON.stringify(Data.items().slice(0, 3).map(i => Object.assign({}, i, { rating: 1 })))));
      ok(n2 === 3 && (await F.page.evaluate(() => Data.items().slice(0, 3).every(i => i.rating === 1))), 'plain array import');
      const bad = await F.page.evaluate(() => { try { Data.importJSON('nope'); return 'no error'; } catch (e) { return e.message; } });
      ok(/json/i.test(bad), 'bad file throws');
      for (const p of [L.page, P.page, F.page]) ok(!p._errors.length, 'no page errors ' + p._errors.join('; '));
    }

    console.log('repo sync (zero setup via config.js)');
    {
      const REPO_TOKEN = 'ghp_RepoConfigToken_9876543210';
      const cfg = { tmdbKey: TMDB_KEY, omdbKey: OMDB_KEY, region: 'US',
        sync: { provider: 'github-repo', owner: 'tester', repo: 'reel-data', path: 'reel-library.json', branch: 'main', token: REPO_TOKEN } };
      const repoStore = createRepoStore({ tokens: [REPO_TOKEN] });
      const KEY = repoStore.key('tester', 'reel-data', 'main', 'reel-library.json');
      const settled = (page) => page.evaluate(() => { const s = Data.importState(), y = Data.syncState();
        return !s.running && s.unmatched === 0 && y.status === 'idle' && y.last > 0; });
      // two brand-new devices open the app at the same time — no keys typed, no connect button pressed
      const [A, B] = await Promise.all([newPage({ config: cfg, repoStore }), newPage({ config: cfg, repoStore })]);
      const st0 = await A.page.evaluate(() => [Data.syncState(), Data.hasTmdb(), Data.settings().tmdbKey, Data.configInfo()]);
      ok(st0[0].provider === 'github-repo' && st0[0].auto === true && st0[0].status !== 'off', 'sync on automatically from config ' + JSON.stringify(st0[0]));
      ok(st0[1] === true && st0[2] === '' && st0[3].tmdb && st0[3].sync === 'github-repo' && !JSON.stringify(st0[3]).includes(REPO_TOKEN) && !JSON.stringify(st0[3]).includes(TMDB_KEY),
        'config TMDB key used without copying it into settings; configInfo has no secrets');
      await waitFor(async () => (await settled(A.page)) && (await settled(B.page)), 90000, 'both devices imported + synced');
      for (let i = 0; i < 2; i++) { await A.page.evaluate(() => Data.sync()); await B.page.evaluate(() => Data.sync()); }
      const ca = await counts(A.page), cb = await counts(B.page);
      const rj = repoStore.json(KEY);
      ok(rj && rj.app === 'reel' && Object.keys(rj.items).length === N && Object.keys(rj.items).every(k => /^seed-\d+$/.test(k)), 'repo file holds exactly the seed library (' + (rj && Object.keys(rj.items).length) + ')');
      ok(ca.total === N && cb.total === N && ca.watched === cb.watched && ca.rated === cb.rated, `no duplicates on either device (${ca.total} / ${cb.total})`);
      ok(await B.page.evaluate(() => Data.items().filter(i => i.match === 'ok').length > 200), 'second device has matched metadata');
      ok(repoStore.stats.created === 1, 'file created exactly once (' + repoStore.stats.created + ', conflicts ' + repoStore.stats.conflicts + ', missingSha ' + repoStore.stats.missingSha + ')');
      ok(rj.settings && rj.settings.tmdbKey === '' && !repoStore.read(KEY).includes(REPO_TOKEN), 'config secrets not written into the synced file');

      // a third device that opens later pulls the library BEFORE importing (no re-matching)
      const C = await newPage({ config: cfg, repoStore });
      await waitFor(() => settled(C.page), 30000, 'device C synced');
      const cc = await counts(C.page);
      ok(cc.total === N && cc.watched === ca.watched, 'late device: full library, no duplicates');
      ok(C.mocks.count('tmdb:search') === 0 && C.mocks.count('tmdb:find') === 0, `late device pulled before import (search ${C.mocks.count('tmdb:search')}, find ${C.mocks.count('tmdb:find')})`);

      // edits propagate both ways (incl. UTF-8 notes and a tombstone)
      const NOTE = 'Amélie 🎬 — “great” ✓ 日本語';
      const e1 = await A.page.evaluate((note) => { const i = Data.items().find(x => x.status === 'watchlist'); Data.patch(i.id, { rating: 4.5, notes: note }); return i.id; }, NOTE);
      await waitFor(() => { const j = repoStore.json(KEY); return j.items[e1].rating === 4.5; }, 10000, 'A auto-pushed');
      await C.page.evaluate(() => Data.sync());
      ok(await C.page.evaluate(([id, note]) => Data.get(id).rating === 4.5 && Data.get(id).notes === note, [e1, NOTE]), 'A → C edit (UTF-8 notes intact)');
      const [e2, e3] = await C.page.evaluate(() => { const l = Data.items().filter(x => x.status === 'watched'); Data.patch(l[3].id, { favorite: true, rating: 1.5 }); Data.remove(l[4].id); return [l[3].id, l[4].id]; });
      await waitFor(() => { const j = repoStore.json(KEY); return j.items[e3].deleted === true && j.items[e2].favorite === true; }, 10000, 'C auto-pushed');
      await A.page.evaluate(() => Data.sync());
      const ra = await A.page.evaluate(([a, b]) => ({ fav: Data.get(a).favorite, r: Data.get(a).rating, del: Data.get(b).deleted, n: Data.items().length }), [e2, e3]);
      ok(ra.fav === true && ra.r === 1.5 && ra.del === true && ra.n === N - 1, 'C → A edit + tombstone ' + JSON.stringify(ra));

      // conflict: another device writes between our read and our write -> 409 -> re-read, re-merge, retry
      const other = await A.page.evaluate(() => Data.items().filter(x => x.status === 'watched')[10].id);
      let fired = 0;
      repoStore.onPut = ({ key }) => {
        if (fired++) return;
        repoStore.mutate(key, (j) => { j.items[other].rating = 0.5; j.items[other].notes = 'from phone'; j.items[other].updatedAt = Date.now() + 5; });
      };
      const c0 = repoStore.stats.conflicts;
      const mine = await A.page.evaluate(() => { const i = Data.items().filter(x => x.status === 'watched')[11]; Data.patch(i.id, { rating: 3 }); return i.id; });
      const stc = await A.page.evaluate(() => Data.sync());
      repoStore.onPut = null;
      const rj2 = repoStore.json(KEY);
      ok(repoStore.stats.conflicts === c0 + 1 && stc.status === 'idle', 'stale sha -> 409 -> retried ' + JSON.stringify(stc));
      ok(rj2.items[mine].rating === 3 && rj2.items[other].rating === 0.5 && rj2.items[other].notes === 'from phone', 'both writes survive the conflict');
      ok(await A.page.evaluate((id) => Data.get(id).rating === 0.5, other), 'conflicting remote edit merged locally');
      // permanent contention: gives up after 3 retries with an error, recovers on the next sync
      const p0 = repoStore.stats.puts;
      repoStore.onPut = ({ key }) => repoStore.mutate(key, (j) => { j.updatedAt = Date.now(); });
      const late = await A.page.evaluate(() => { const i = Data.items().filter(x => x.status === 'watched')[12]; Data.patch(i.id, { rating: 2 }); return i.id; });
      const ste = await A.page.evaluate(() => Data.sync());
      ok(ste.status === 'error' && repoStore.stats.puts - p0 === 4, `gives up after 3 retries (${repoStore.stats.puts - p0} PUTs, ${ste.status})`);
      repoStore.onPut = null;
      const str = await A.page.evaluate(() => Data.sync());
      ok(str.status === 'idle' && repoStore.json(KEY).items[late].rating === 2, 'recovers on next sync');
      ok(!A.mocks.count('gh:noauth') && !B.mocks.count('gh:noauth') && !C.mocks.count('gh:noauth'), 'Authorization on every repo call');

      // secrets never persisted, exported or logged
      const ls = await A.page.evaluate(() => Object.keys(localStorage).map(k => localStorage.getItem(k)).join('\n'));
      ok(!ls.includes(REPO_TOKEN) && !ls.includes(TMDB_KEY), 'config secrets not stored in localStorage');
      const exp = await A.page.evaluate(() => Data.exportJSON());
      ok(!exp.includes(REPO_TOKEN) && !exp.includes(TMDB_KEY) && JSON.parse(exp).settings.tmdbKey === '', 'export excludes config secrets');
      ok(![A, B, C].some(d => d.page._console.some(t => t.includes(REPO_TOKEN))), 'token never logged');

      // manual gist token wins over config; disconnecting falls back to the repo
      await A.page.evaluate((t) => Data.ghConnect(t), GH_TOKEN);
      const sg = await A.page.evaluate(() => Data.syncState());
      const gj = A.mocks.gistStore.firstJson();
      ok(sg.provider === 'gist' && sg.status === 'idle' && gj && Object.keys(gj.items).length === N, 'manual gist token wins ' + JSON.stringify(sg));
      const pg = repoStore.stats.puts;
      const gid = await A.page.evaluate(() => { const i = Data.items().filter(x => x.status === 'watched')[13]; Data.patch(i.id, { rating: 4 }); return i.id; });
      await A.page.evaluate(() => Data.sync());
      ok(A.mocks.gistStore.firstJson().items[gid].rating === 4 && repoStore.stats.puts === pg, 'edits go to the gist only while connected');
      await A.page.evaluate(() => Data.ghDisconnect());
      const sd = await A.page.evaluate(() => Data.syncState());
      ok(sd.provider === 'github-repo' && sd.status !== 'off', 'disconnect falls back to repo sync ' + JSON.stringify(sd));
      await waitFor(() => repoStore.json(KEY).items[gid].rating === 4, 10000, 'repo caught up after disconnect');
      ok(true, 'repo caught up after disconnect');

      // fresh device racing another device's first write: 404 -> PUT without sha -> 422 -> retry merges
      const store2 = createRepoStore({ tokens: [REPO_TOKEN] });
      let made = 0;
      store2.onPut = ({ key }) => {
        if (made++) return;
        store2.write(key, JSON.stringify({ version: 1, app: 'reel', settings: {}, items: { 'movie-990001': { id: 'movie-990001', tmdbId: 990001, type: 'movie', title: 'Remote Only', status: 'watched', watchedOn: '2026-01-02', match: 'ok', updatedAt: Date.now(), metaAt: Date.now(), detailsAt: Date.now() } } }));
      };
      const D = await newPage({ config: cfg, repoStore: store2 });
      await waitFor(() => D.page.evaluate(() => Data.syncState().last > 0 && Data.syncState().status === 'idle'), 30000, 'D synced');
      store2.onPut = null;
      const dj = store2.json(KEY);
      ok(store2.stats.missingSha === 1 && dj.items['movie-990001'] && dj.items['seed-0'] && await D.page.evaluate(() => !!Data.get('movie-990001') && Data.items().length === 242), '422 (file created meanwhile) -> merged + retried');

      // files over 1 MB: Contents API omits content -> raw media type
      const store3 = createRepoStore({ tokens: [REPO_TOKEN], largeThreshold: 2000 });
      store3.write(KEY, repoStore.read(KEY));
      const E = await newPage({ config: cfg, repoStore: store3 });
      await waitFor(() => E.page.evaluate(() => Data.syncState().last > 0 && Data.syncState().status === 'idle'), 30000, 'E synced');
      ok(store3.stats.rawGets > 0 && await E.page.evaluate(([id, note]) => Data.get(id).notes === note && Data.items().length === 240, [e1, NOTE]), 'large file read via raw media type (' + store3.stats.rawGets + ' raw GETs)');

      // wrong deploy token: clear error, nothing breaks
      const F = await newPage({ config: Object.assign({}, cfg, { sync: Object.assign({}, cfg.sync, { token: 'ghp_wrong' }) }), repoStore });
      await waitFor(() => F.page.evaluate(() => Data.syncState().status === 'error'), 20000, 'F error');
      const fe = await F.page.evaluate(() => [Data.syncState(), Data.items().length]);
      ok(/not found/i.test(fe[0].error) && fe[1] === N, 'bad repo token -> error state, local library intact (' + fe[0].error + ')');

      // no config -> sync off (placeholder config.js)
      const G = await newPage();
      ok(await G.page.evaluate(() => Data.syncState().status === 'off' && Data.syncState().provider === null && !Data.hasTmdb()), 'placeholder config: sync off, no TMDB');
      for (const d of [A, B, C, D, E, F, G]) { ok(!d.page._errors.length, 'no page errors ' + d.page._errors.join('; ')); await d.ctx.close(); }
    }

    console.log('service worker shell');
    {
      const sw = fs.readFileSync(path.join(APP_DIR, 'sw.js'), 'utf8');
      const shell = (sw.match(/const SHELL = \[([\s\S]*?)\];/) || [])[1] || '';
      const need = ['index.html', 'styles.css', 'config.js', 'seed.js', 'data.js', 'ui-kit.js', 'detail.js', 'detail.css', 'stats.js', 'stats.css', 'person.js', 'person.css', 'app.js', 'manifest.webmanifest'];
      const missing = need.filter(f => !shell.includes("'" + f + "'"));
      ok(!missing.length, 'sw precaches every app file ' + (missing.length ? 'missing ' + missing.join(',') : ''));
      let stamped = true;
      try { require('child_process').execFileSync(process.execPath, [path.join(__dirname, '..', 'tools', 'bump-sw.js'), '--check'], { stdio: 'pipe' }); } catch (e) { stamped = false; }
      ok(stamped, 'sw.js version matches the app files (else: node tools/bump-sw.js)');
      ok(!/github/.test(sw.slice(sw.indexOf("addEventListener('fetch'")).replace(/\/\/.*/g, '').toLowerCase()), 'GitHub is never cached');
      const idx = fs.readFileSync(path.join(APP_DIR, 'index.html'), 'utf8');
      ok(/<script src="config\.js"><\/script>\s*<script src="data\.js">/.test(idx), 'index.html loads config.js right before data.js');
    }
  } catch (e) {
    fail++; console.log('  ✗ ERROR ' + (e.stack || e));
  }
  await browser.close(); srv.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
