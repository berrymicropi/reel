#!/usr/bin/env node
// End-to-end tests for Reel. Usage:
//   node run.js                 # all tests
//   node run.js smoke           # only the harness self-test (no app.js needed)
//   node run.js half sort       # tests whose name contains any of the words (dependencies auto-added)
//   HEADFUL=1 / SLOWMO=100 / PORT=5178 / APP_DIR=/home/user/media-tracker
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '/opt/node22/lib/node_modules/playwright');
const { installMocks, createGistStore, createRepoStore, CATALOG, SEED, providersFor, norm, HARD_DECOYS, solidPng } = require('./mocks');

const APP_DIR = process.env.APP_DIR || path.join(__dirname, '..');
const SHOTS = process.env.SHOTS || path.join(__dirname, 'shots');
const PORT = parseInt(process.env.PORT || '5178', 10);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' };
const LAPTOP = { viewport: { width: 1366, height: 900 } };
const TMDB_KEY = 'test-tmdb-key-0123456789abcdef';
const OMDB_KEY = 'testomdb';
const GH_TOKEN = 'ghp_TestToken0123456789';
const N_WATCHED = SEED.watched.length; // 214
const N_WATCHLIST = SEED.watchlist.length; // 27
const N_TOTAL = N_WATCHED + N_WATCHLIST; // 241
const N_RATED = SEED.rows.filter(r => r[5] > 0).length; // 215
const REPO_TOKEN = 'ghp_RepoConfigToken_9876543210';
const REPO = { owner: 'tester', repo: 'reel-data', path: 'reel-library.json', branch: 'main' };
const REPO_KEY = createRepoStore().key(REPO.owner, REPO.repo, REPO.branch, REPO.path);
// Deploy-time config.js: built-in keys + zero-setup repo sync (what the real deployment ships).
const TEST_CONFIG = { tmdbKey: TMDB_KEY, omdbKey: OMDB_KEY, region: 'US', sync: Object.assign({ provider: 'github-repo', token: REPO_TOKEN }, REPO) };
const EMPTY_CONFIG = { tmdbKey: '', omdbKey: '', region: 'US', sync: { provider: 'github-repo', owner: '', repo: '', path: 'reel-library.json', branch: 'main', token: '' } };

// ---------------------------------------------------------------------------
// Static server (no deps)
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.txt': 'text/plain' };
const localErrors = [];
function startServer() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, ORIGIN);
    if (u.pathname === '/__blank.html') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<!doctype html><title>blank</title><body>harness</body>');
    }
    let p = decodeURIComponent(u.pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.normalize(path.join(APP_DIR, p));
    if (!file.startsWith(APP_DIR)) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, data) => {
      if (err) { localErrors.push(u.pathname); res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(data);
    });
  });
  return new Promise(r => server.listen(PORT, '127.0.0.1', () => r(server)));
}

// ---------------------------------------------------------------------------
// Assertions / helpers
class AssertionError extends Error {}
function assert(cond, msg) { if (!cond) throw new AssertionError(msg); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, { timeout = 10000, interval = 200, message = 'condition' } = {}) {
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < timeout) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(interval);
  }
  throw new AssertionError(`Timed out after ${timeout}ms waiting for ${message}` + (last instanceof Error ? ` (last error: ${last.message})` : ''));
}
const warnings = [];
function warn(msg) { warnings.push(`[${currentTest}] ${msg}`); console.log(`    WARN ${msg}`); }
function info(msg) { console.log(`    · ${msg}`); }
let currentTest = '';
let shotN = 0;
async function shot(page, name) {
  const tag = (page.viewportSize() || {}).width <= 500 ? 'phone' : 'laptop';
  const f = path.join(SHOTS, `${String(++shotN).padStart(2, '0')}-${name}-${tag}.png`);
  try { await page.screenshot({ path: f, fullPage: false }); } catch (e) { warn(`screenshot ${name} failed: ${e.message}`); }
  return f;
}

// --- storage model (tolerant of field names)
async function getItems(page) {
  const raw = await page.evaluate(() => localStorage.getItem('reel.items'));
  if (!raw) return [];
  const obj = JSON.parse(raw);
  const entries = Array.isArray(obj) ? obj.map((v, i) => [v.id || String(i), v]) : Object.entries(obj);
  return entries.filter(([, v]) => v && typeof v === 'object').map(([k, v]) => Object.assign({ _key: k }, v));
}
async function getSettings(page) {
  const raw = await page.evaluate(() => localStorage.getItem('reel.settings'));
  try { return raw ? JSON.parse(raw) : {}; } catch (_) { return {}; }
}
const typeOf = (it) => it.type || it.mediaType || it.media_type || (it.tmdb && it.tmdb.type) || '';
const titleOf = (it) => it.title || it.name || '';
const ratingOf = (it) => (it.rating == null || it.rating === '') ? null : Number(it.rating);
function tmdbIdOf(it) {
  const v = it.tmdbId ?? it.tmdb_id ?? (it.tmdb && (it.tmdb.id ?? it.tmdb)) ?? null;
  if (v != null && v !== '' && typeof v !== 'object') return Number(v);
  const m = String(it._key).match(/^(movie|tv)[-:_](\d+)$/);
  return m ? Number(m[2]) : null;
}
const posterOf = (it) => it.poster || it.posterPath || it.poster_path || (it.tmdb && it.tmdb.poster_path) || '';
const isMatched = (it) => tmdbIdOf(it) != null && !!posterOf(it);
function findByTitle(items, title, status) {
  const n = norm(title);
  return items.filter(it => norm(titleOf(it)) === n && (!status || it.status === status));
}
function deepHas(obj, pred, depth = 0) {
  if (depth > 6 || obj == null) return false;
  if (pred(obj)) return true;
  if (typeof obj === 'object') for (const v of Object.values(obj)) if (deepHas(v, pred, depth + 1)) return true;
  return false;
}
function itemHasString(it, s) { return deepHas(it, v => typeof v === 'string' && v.includes(s)); }
function catalogEntryFor(it) { return CATALOG.byKey.get(typeOf(it) + ':' + tmdbIdOf(it)); }

// --- DOM helpers
const vis = (page, sel) => page.locator(sel).locator('visible=true').first();
async function gotoTab(page, tab) {
  await vis(page, `[data-tab=${tab}]`).click();
  await sleep(250);
}
async function cardIds(page) {
  // Scroll to load lazily-rendered items, then read data-ids of visible library cards in DOM order.
  let prev = -1;
  for (let i = 0; i < 30; i++) {
    const n = await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight);
      const m = document.getElementById('main'); if (m) m.scrollTop = m.scrollHeight;
      return document.querySelectorAll('#main .card[data-id], #main .row[data-id]').length;
    });
    if (n === prev) break;
    prev = n; await sleep(150);
  }
  const ids = await page.evaluate(() => [...document.querySelectorAll('#main .card[data-id], #main .row[data-id]')]
    .filter(el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden').map(el => el.dataset.id));
  await page.evaluate(() => { window.scrollTo(0, 0); const m = document.getElementById('main'); if (m) m.scrollTop = 0; });
  return ids;
}
async function setFilterText(page, text) {
  const f = page.locator('#filter');
  if (await f.count() && await f.first().isVisible()) { await f.first().fill(text); await sleep(300); return true; }
  return false;
}
async function openItem(page, it) {
  const items = await getItems(page);
  const cur = items.find(x => x._key === it._key) || it;
  await gotoTab(page, cur.status);
  await setFilterText(page, titleOf(cur));
  const card = page.locator(`#main .card[data-id="${cur._key}"], #main .row[data-id="${cur._key}"]`).first();
  await card.waitFor({ state: 'visible', timeout: 8000 }).catch(() => { throw new AssertionError(`card for "${titleOf(cur)}" [data-id=${cur._key}] not visible in ${cur.status} tab`); });
  await card.click();
  await page.locator('.panel.detail').first().waitFor({ state: 'visible', timeout: 8000 });
  await sleep(300);
}
async function closeDetail(page) {
  const btn = vis(page, '.panel.detail .close, #sheet .close');
  if (await btn.count()) await btn.click().catch(() => {});
  else await page.keyboard.press('Escape');
  await page.locator('.panel.detail').first().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => warn('detail panel did not close'));
  await sleep(200);
}
async function closeSheet(page) {
  const btn = vis(page, '#sheet .close');
  if (await btn.count()) await btn.click().catch(() => {}); else await page.keyboard.press('Escape');
  await sleep(300);
}
async function rateByClick(page, value) {
  const idx = Math.ceil(value) - 1;
  const half = value % 1 !== 0;
  for (let attempt = 0; ; attempt++) {
    try {
      const stars = page.locator('.panel.detail .stars .star');
      assert(await stars.count() === 5, `expected 5 .star elements, got ${await stars.count()}`);
      const star = stars.nth(idx);
      await star.scrollIntoViewIfNeeded({ timeout: 3000 });
      await sleep(80);
      const box = await star.boundingBox();
      assert(box, 'star has no bounding box');
      await page.mouse.click(box.x + box.width * (half ? 0.25 : 0.8), box.y + box.height / 2);
      break;
    } catch (e) { if (attempt >= 2 || e instanceof AssertionError) throw e; await sleep(300); }
  }
  await sleep(250);
}
async function rateVal(page) { return (await page.locator('.panel.detail .rate-val').first().innerText()).trim(); }
const ratingText = (v) => new RegExp(String(v).replace('.', '[.,]') + (Number.isInteger(v) ? '(?![.,]5)' : '') + (v % 1 ? '|' + Math.floor(v) + '½' : ''));
async function openSettings(page, { advanced = false } = {}) {
  if (!(await page.locator('#sheet .settings').count())) {
    await vis(page, '#openSettings').click();
    await page.locator('#sheet .settings').first().waitFor({ state: 'visible', timeout: 5000 });
  }
  if (advanced && !(await page.locator('#tmdbKey').first().isVisible())) {
    await page.locator('#sheet .settings details > summary').first().click();
    await page.locator('#tmdbKey').first().waitFor({ state: 'visible', timeout: 5000 });
  }
}
async function openSearch(page) {
  const fab = vis(page, '#fab, #openSearch');
  await fab.click();
  await page.locator('#searchInput').waitFor({ state: 'visible', timeout: 5000 });
}
async function statusCounts(page) {
  const items = await getItems(page);
  const c = { watched: 0, watchlist: 0, watching: 0, total: items.length, movie: 0, tv: 0 };
  for (const it of items) { c[it.status] = (c[it.status] || 0) + 1; if (it.status === 'watched') c[typeOf(it)] = (c[typeOf(it)] || 0) + 1; }
  return c;
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------

let browser;
let snapshot = null; // storageState after the first-run import
const contexts = [];
// config: object served as /config.js (default TEST_CONFIG = built-in keys + repo sync); null = the shipped file.
const FORCE = process.env.DEVICE === 'phone' ? PHONE : process.env.DEVICE === 'laptop' ? LAPTOP : null;
async function newPage(device, { storage, mocks = true, gistStore, repoStore, config = TEST_CONFIG, blockSW = true, tmdbDelay = 0 } = {}) {
  device = FORCE || device;
  const ctx = await browser.newContext(Object.assign({}, device, {
    acceptDownloads: true, serviceWorkers: blockSW ? 'block' : 'allow', storageState: storage || undefined,
  }));
  contexts.push(ctx);
  if (config) {
    await ctx.route(ORIGIN + '/config.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8',
      body: 'window.REEL_CONFIG = ' + JSON.stringify(config) + ';' }));
  }
  await ctx.route(/^https:\/\/([a-z0-9-]+\.)*(youtube-nocookie\.com|youtube\.com|googlevideo\.com)\//, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<body style="background:#000"></body>' }));
  await ctx.route(/^https:\/\/i\.ytimg\.com\//, (route) => route.fulfill({ status: 200, contentType: 'image/png', body: solidPng(60, 60, 70, 48, 36) }));
  const m = mocks ? installMocks(ctx, { tmdbDelay, gistStore, repoStore: repoStore || createRepoStore({ tokens: [REPO_TOKEN] }) }) : null;
  if (m) await m.ready;
  const page = await ctx.newPage();
  page._errors = [];
  page.on('pageerror', e => page._errors.push(e.message));
  page.on('console', msg => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) info(`console.error: ${msg.text().slice(0, 200)}`); });
  page.on('dialog', d => d.accept().catch(() => {}));
  return { ctx, page, mocks: m };
}
async function load(page, url = '/') {
  await page.goto(ORIGIN + url, { waitUntil: 'load' });
  await sleep(400);
}
const itemById = async (page, id) => (await getItems(page)).find(i => i._key === id);
const waitItem = (page, id, pred, message, timeout = 6000) => waitFor(async () => { const x = await itemById(page, id); return x && pred(x); }, { message, timeout });
async function toastText(page) { return (await page.locator('#toast').innerText().catch(() => '')).trim(); }
async function toastVisible(page) { return page.evaluate(() => { const t = document.getElementById('toast'); if (!t) return false; const r = t.getBoundingClientRect(), cs = getComputedStyle(t); return t.classList.contains('on') && r.height > 0 && cs.visibility !== 'hidden' && +cs.opacity > 0.5; }); }
// The detail sheet's scroll container (whatever element actually scrolls).
async function scrollSheet(page, y) {
  return page.evaluate((y) => {
    const els = [document.querySelector('#sheet .panel'), document.querySelector('#sheet'), ...document.querySelectorAll('#sheet .panel *')].filter(Boolean);
    const sc = els.find(el => el.scrollHeight > el.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(el).overflowY));
    if (!sc) return { ok: false };
    sc.scrollTop = y;
    return { ok: true, top: sc.scrollTop, max: sc.scrollHeight - sc.clientHeight, cls: sc.className || sc.id };
  }, y);
}

// ---------------------------------------------------------------------------
// Tests
const tests = [];
const test = (name, fn, o = {}) => tests.push(Object.assign({ name, fn }, o));

test('smoke: harness + mocks respond', async () => {
  const { page, mocks } = await newPage(LAPTOP);
  await load(page, '/__blank.html');
  const r = await page.evaluate(async ({ key, omdb, gh }) => {
    const out = {};
    const j = async (u, o) => { const res = await fetch(u, o); return { status: res.status, body: await res.json().catch(() => null) }; };
    out.noauth = await j('https://api.themoviedb.org/3/search/movie?query=Arrival');
    out.search = await j(`https://api.themoviedb.org/3/search/movie?query=Arrival&year=2016&api_key=${key}`);
    out.bearer = await j('https://api.themoviedb.org/3/search/tv?query=Silo&first_air_date_year=2023', { headers: { Authorization: 'Bearer ' + key } });
    out.multi = await j(`https://api.themoviedb.org/3/search/multi?query=His%20%26%20Hers&api_key=${key}`);
    const id = out.search.body.results[0].id;
    out.details = await j(`https://api.themoviedb.org/3/movie/${id}?api_key=${key}&append_to_response=credits,recommendations,similar,videos,external_ids,watch/providers`);
    const tvId = out.bearer.body.results[0].id;
    out.tv = await j(`https://api.themoviedb.org/3/tv/${tvId}?api_key=${key}&append_to_response=external_ids,watch/providers`);
    out.season = await j(`https://api.themoviedb.org/3/tv/${tvId}/season/1?api_key=${key}`);
    out.trending = await j(`https://api.themoviedb.org/3/trending/all/week?api_key=${key}`);
    out.genres = await j(`https://api.themoviedb.org/3/genre/tv/list?api_key=${key}`);
    out.missing = await j(`https://api.themoviedb.org/3/movie/1?api_key=${key}`);
    out.omdb = await j(`https://www.omdbapi.com/?i=${out.details.body.external_ids.imdb_id}&apikey=${omdb}`);
    out.img = await new Promise(res => { const im = new Image(); im.onload = () => res(im.naturalWidth); im.onerror = () => res(-1); im.src = 'https://image.tmdb.org/t/p/w342/pmovie1.jpg'; });
    const H = { Authorization: 'token ' + gh, 'Content-Type': 'application/json', Accept: 'application/vnd.github+json' };
    out.ghNoAuth = await j('https://api.github.com/gists');
    out.ghCreate = await j('https://api.github.com/gists', { method: 'POST', headers: H, body: JSON.stringify({ description: 'reel', public: false, files: { 'reel.json': { content: '{"v":1}' } } }) });
    const gid = out.ghCreate.body.id;
    out.ghList = await j('https://api.github.com/gists', { headers: H });
    out.ghPatch = await j('https://api.github.com/gists/' + gid, { method: 'PATCH', headers: H, body: JSON.stringify({ files: { 'reel.json': { content: '{"v":2}' } } }) });
    out.ghGet = await j('https://api.github.com/gists/' + gid, { headers: H });
    out.raw = await (await fetch(out.ghGet.body.files['reel.json'].raw_url)).text();
    return out;
  }, { key: TMDB_KEY, omdb: OMDB_KEY, gh: GH_TOKEN });

  assert(r.noauth.status === 401, 'TMDB without key should 401');
  const arrival = CATALOG.expected.watched[SEED.watched.findIndex(s => s[0] === 'Arrival')];
  assert(r.search.status === 200 && r.search.body.results[0].id === arrival.id && r.search.body.results[0].title === 'Arrival', 'search/movie Arrival 2016');
  assert(r.bearer.status === 200 && r.bearer.body.results[0].name === 'Silo', 'search/tv with Bearer auth');
  assert(r.bearer.body.results[0].id === arrival.id, 'Silo tv id deliberately collides with Arrival movie id');
  assert(r.multi.body.results[0].media_type === 'tv' && norm(r.multi.body.results[0].name) === norm('His & Hers'), 'search/multi with &');
  const d = r.details.body;
  assert(d.imdb_id && d.external_ids.imdb_id.startsWith('tt') && d.credits.cast.length && d.recommendations.results.length && d.similar.results.length && d.videos.results.length, 'movie details + appends');
  assert(d['watch/providers'].results.US.flatrate.length && d['watch/providers'].results.US.link, 'watch/providers key present');
  assert(r.tv.body.number_of_seasons >= 1 && r.tv.body.seasons[0].episode_count === 8 && r.tv.body.external_ids.imdb_id, 'tv details');
  assert(r.season.body.episodes.length === 8, 'season endpoint');
  assert(r.trending.body.results.length === 20 && r.trending.body.results[0].media_type, 'trending');
  assert(r.genres.body.genres.length > 5, 'genres');
  assert(r.missing.status === 404, 'unknown id 404');
  assert(r.omdb.body.Response === 'True' && r.omdb.body.imdbRating === '7.9' && r.omdb.body.Ratings[1].Value === '91%', 'omdb');
  assert(r.img > 0, 'image loads');
  assert(r.ghNoAuth.status === 401, 'gist without auth 401');
  assert(r.ghCreate.status === 201 && r.ghList.body.length === 1 && !('content' in r.ghList.body[0].files['reel.json']), 'gist create/list (list omits content like GitHub)');
  assert(r.ghGet.body.files['reel.json'].content === '{"v":2}' && r.raw === '{"v":2}', 'gist patch/get/raw');
  assert(mocks.count('tmdb:search') === 3 && mocks.count('omdb') === 1 && mocks.count('img') === 1, 'call counting: ' + JSON.stringify(mocks.counts));

  // Shared gist store visible from a second context.
  const { page: p2 } = await newPage(PHONE, { gistStore: mocks.gistStore });
  await load(p2, '/__blank.html');
  const n2 = await p2.evaluate(async (gh) => (await (await fetch('https://api.github.com/gists', { headers: { Authorization: 'Bearer ' + gh } })).json()).length, GH_TOKEN);
  assert(n2 === 1, 'gist store shared between contexts');

  // Catalog sanity: every seed title is findable by title+year search.
  for (const [list, arr] of [['watched', SEED.watched], ['watchlist', SEED.watchlist]]) {
    arr.forEach((s, i) => assert(CATALOG.expected[list][i] && CATALOG.expected[list][i].title === s[0], `catalog has ${s[0]}`));
  }
  // App files served.
  const idx = await page.evaluate(async () => (await fetch('/index.html')).status);
  assert(idx === 200, 'index.html served');
  info(`catalog: ${CATALOG.entries.length} titles; seed ${N_WATCHED} watched + ${N_WATCHLIST} watchlist`);
}, { smoke: true });

test('first run: zero setup (built-in keys) + seed import + repo sync', async () => {
  const repoStore = createRepoStore({ tokens: [REPO_TOKEN] });
  const { page, ctx, mocks } = await newPage(PHONE, { repoStore, tmdbDelay: 40 });
  await load(page);
  await shot(page, 'first-run');
  const before = await getItems(page);
  assert(before.length === N_TOTAL, `seed library present immediately (${before.length}/${N_TOTAL})`);
  // No user action at all: import must start on its own.
  let sawBanner = false;
  const t0 = Date.now();
  let lastMatched = -1, stableSince = Date.now(), shotTaken = false;
  await waitFor(async () => {
    const txt = (await page.locator('#banner').innerText().catch(() => '')).trim();
    if (/\d+\s*\/\s*\d+/.test(txt)) { sawBanner = true; if (!shotTaken) { shotTaken = true; await shot(page, 'import-progress'); } }
    if (/Almost ready/i.test(txt)) throw new AssertionError('banner asks for setup although config.js has keys');
    const items = await getItems(page);
    const matched = items.filter(isMatched).length;
    if (matched !== lastMatched) { lastMatched = matched; stableSince = Date.now(); }
    return matched > 0 && Date.now() - stableSince > 3000 && !txt.match(/\d+\s*\/\s*\d+/);
  }, { timeout: 180000, interval: 500, message: 'seed import to finish' });
  info(`import took ${((Date.now() - t0) / 1000).toFixed(1)}s, TMDB calls: ${JSON.stringify(mocks.counts)}`);
  assert(sawBanner, 'progress text ("n / 241") shown in #banner during import');
  const st = await getSettings(page);
  assert(!JSON.stringify(st).includes(TMDB_KEY), 'built-in key is not copied into reel.settings');

  const items = await getItems(page);
  const c = await statusCounts(page);
  assert(c.watched === N_WATCHED, `expected ${N_WATCHED} watched, got ${c.watched}`);
  assert(c.watchlist === N_WATCHLIST, `expected ${N_WATCHLIST} watchlist, got ${c.watchlist}`);
  assert(c.total === N_TOTAL, `expected ${N_TOTAL} items total (no duplicates), got ${c.total}`);
  const rated = items.filter(it => ratingOf(it) != null);
  assert(rated.length === N_RATED && rated.every(it => Number.isInteger(ratingOf(it)) && ratingOf(it) >= 1 && ratingOf(it) <= 5), `${N_RATED} imported whole-star ratings (got ${rated.length})`);
  assert(items.filter(i => i.status === 'watched').every(i => /^\d{4}-\d\d-\d\d$/.test(i.watchedOn || '')), 'every watched item has a date');
  assert(items.every(i => /^seed-\d+$/.test(i._key)), 'seed ids are stable seed-<n>');
  const his = items.find(i => norm(titleOf(i)) === norm('HIS & HERS'));
  assert(his && typeOf(his) === 'tv', 'HIS & HERS imported as TV');
  const matched = items.filter(isMatched);
  assert(matched.length >= 0.95 * items.length, `mostly matched: ${matched.length}/${items.length}`);
  const wrong = [];
  SEED.rows.forEach((s, i) => {
    const exp = CATALOG.expected.bySeedIndex[i];
    const it = items.find(x => x._key === 'seed-' + i);
    if (!it || tmdbIdOf(it) !== exp.id || typeOf(it) !== exp.type) wrong.push(`${s[0]} -> ${it ? typeOf(it) + ':' + tmdbIdOf(it) : 'missing'} expected ${exp.type}:${exp.id}`);
  });
  if (wrong.length) info('mismatches:\n      ' + wrong.join('\n      '));
  assert(wrong.length <= 3, `${wrong.length} titles matched to the wrong TMDB entry`);
  const arr = findByTitle(items, 'Arrival')[0], silo = findByTitle(items, 'Silo')[0];
  assert(arr && silo && arr._key !== silo._key, 'movie/tv TMDB id collision handled (Arrival vs Silo are separate items)');
  // Zero-config sync pushed the library to the repo.
  await waitFor(() => { const j = repoStore.json(REPO_KEY); return j && j.items && Object.keys(j.items).length === N_TOTAL; }, { message: 'library pushed to the sync repo', timeout: 20000 });
  assert(!repoStore.read(REPO_KEY).includes(REPO_TOKEN) && !repoStore.read(REPO_KEY).includes(TMDB_KEY), 'no secrets in the synced file');
  await gotoTab(page, 'watched');
  await waitFor(() => page.evaluate(() => [...document.querySelectorAll('#main img')].filter(i => i.complete && i.naturalWidth > 0 && /image\.tmdb\.org/.test(i.currentSrc || i.src)).length >= 4),
    { timeout: 8000, message: 'poster images from image.tmdb.org on Watched tab' });
  assert(!(await page.locator('#banner').innerText()).trim(), 'banner is empty after import');
  await shot(page, 'watched-after-import');
  // Details enrichment (seasons, genres, providers) finishes, then sync settles, so the snapshot is quiet.
  await waitFor(() => page.evaluate(() => Data.items().every(i => !i.tmdbId || i.detailsAt)), { timeout: 60000, message: 'details loaded for every matched title' });
  await sleep(500);
  await waitFor(() => page.evaluate(() => Data.syncState().status === 'idle'), { timeout: 15000, message: 'sync idle' });
  snapshot = await ctx.storageState();
}, { provides: 'snapshot' });

test('manual key path: empty config → Settings → Advanced keys', async () => {
  const { page, mocks } = await newPage(LAPTOP, { config: EMPTY_CONFIG });
  await load(page);
  await waitFor(async () => /Almost ready/i.test(await page.locator('#banner').innerText()), { message: 'keyless notice in banner', timeout: 4000 });
  assert((await statusCounts(page)).total === N_TOTAL, 'library usable without keys');
  await gotoTab(page, 'watched');
  assert((await cardIds(page)).length === N_WATCHED, 'watched grid renders keyless');
  await shot(page, 'keyless');
  await openSettings(page, { advanced: true });
  await page.locator('#tmdbKey').first().fill(TMDB_KEY);
  await page.locator('#omdbKey').first().fill(OMDB_KEY);
  await shot(page, 'settings-advanced');
  await page.locator('#saveKeys').first().click();
  await sleep(300);
  const st = await getSettings(page);
  assert(JSON.stringify(st).includes(TMDB_KEY) && JSON.stringify(st).includes(OMDB_KEY), 'keys saved in reel.settings');
  await waitFor(async () => (await getItems(page)).filter(isMatched).length > 50, { message: 'import starts after saving keys', timeout: 30000 });
  assert(!/Almost ready/i.test(await page.locator('#banner').innerText()), 'keyless notice gone');
  assert(mocks.calls.filter(c => c.api === 'tmdb').every(c => c.key === TMDB_KEY), 'TMDB calls use the typed key');
}, { independent: true });

test('watched tab: Movies / TV filters, list view, text filter, unrated chip', async () => {
  const { page } = await newPage(LAPTOP, { storage: snapshot });
  await load(page);
  await gotoTab(page, 'watched');
  const c = await statusCounts(page);
  const all = await cardIds(page);
  assert(all.length === N_WATCHED, `All: expected ${N_WATCHED} cards, got ${all.length}`);
  await vis(page, '[data-type=movie]').click(); await sleep(300);
  const movies = await cardIds(page);
  await vis(page, '[data-type=tv]').click(); await sleep(300);
  const tv = await cardIds(page);
  await shot(page, 'filter-tv');
  info(`movies ${movies.length} / tv ${tv.length} (storage: ${c.movie}/${c.tv})`);
  assert(movies.length === c.movie, `Movies filter: expected ${c.movie}, got ${movies.length}`);
  assert(tv.length === c.tv, `TV filter: expected ${c.tv}, got ${tv.length}`);
  const segTxt = await page.locator('[data-type=movie]').first().innerText();
  assert(segTxt.includes(String(c.movie)), `Movies segment shows its count (${segTxt})`);
  const items = await getItems(page);
  const byKey = Object.fromEntries(items.map(i => [i._key, i]));
  assert(movies.every(id => typeOf(byKey[id] || {}) === 'movie'), 'Movies filter only shows movies');
  assert(tv.every(id => typeOf(byKey[id] || {}) === 'tv'), 'TV filter only shows TV');
  const badge = await page.evaluate(() => [...document.querySelectorAll('#main .card[data-id]')].filter(e => e.getClientRects().length).slice(0, 20)
    .every(e => /\bTV\b/i.test((e.querySelector('.badge') || {}).textContent || '')));
  assert(badge, 'TV cards show a .badge "TV"');
  await vis(page, '[data-view=list]').click(); await sleep(300);
  assert(await page.locator('#main .row[data-id]').count() === tv.length, 'list view renders .row items');
  await vis(page, '[data-view=grid]').click(); await sleep(200);
  await vis(page, '[data-type=all]').click(); await sleep(200);
  assert(await setFilterText(page, 'Hunger Games'), '#filter present');
  const ids = await cardIds(page);
  assert(ids.length >= 2 && ids.every(id => /hunger games/i.test(titleOf(byKey[id] || {}))), `text filter "Hunger Games" -> ${ids.length}`);
  await setFilterText(page, '');
  // All imported watched titles are rated → "Unrated" chip shows an empty state.
  await vis(page, '[data-chip=unrated]').click(); await sleep(300);
  assert((await cardIds(page)).length === 0, 'unrated chip: 0 (every watched title has a rating)');
  assert(/Nothing matches/i.test(await page.locator('#main').innerText()), 'empty state when the chip filters everything out');
  await shot(page, 'unrated-empty');
  await vis(page, '[data-chip=unrated]').click(); await sleep(200);
});

test('half-star rating (click + keyboard)', async () => {
  const { page } = await newPage(PHONE, { storage: snapshot });
  await load(page);
  const arrival = findByTitle(await getItems(page), 'Arrival', 'watched')[0];
  assert(arrival && ratingOf(arrival) === 4, 'Arrival imported with 4 stars');
  await openItem(page, arrival);
  assert(ratingText(4).test(await rateVal(page)), `.rate-val shows imported 4 (got "${await rateVal(page)}")`);
  await rateByClick(page, 3.5);
  assert(ratingText(3.5).test(await rateVal(page)), `.rate-val shows 3.5 (got "${await rateVal(page)}")`);
  await waitItem(page, arrival._key, x => ratingOf(x) === 3.5, 'stored rating 3.5');
  await rateByClick(page, 5);
  await waitItem(page, arrival._key, x => ratingOf(x) === 5, 'stored rating 5 (right half of 5th star)');
  await rateByClick(page, 0.5);
  await waitItem(page, arrival._key, x => ratingOf(x) === 0.5, 'stored rating 0.5 (left half of 1st star)');
  await rateByClick(page, 3.5);
  await page.locator('.panel.detail .stars').first().focus();
  await page.keyboard.press('ArrowRight');
  await waitItem(page, arrival._key, x => ratingOf(x) === 4, 'ArrowRight -> 4');
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft');
  await waitItem(page, arrival._key, x => ratingOf(x) === 3, 'ArrowLeft x2 -> 3');
  assert(await page.locator('.panel.detail').count() === 1, 'arrow keys did not close/alter the sheet');
  await rateByClick(page, 3.5);
  await waitItem(page, arrival._key, x => ratingOf(x) === 3.5, 'back to 3.5');
  await shot(page, 'detail-rated-3.5');
  await closeDetail(page);
  // Grid card shows the half star.
  const under = await page.locator(`#main .card[data-id="${arrival._key}"] .meta`).first().innerText().catch(() => '');
  const lbl = await page.locator(`#main .card[data-id="${arrival._key}"] .meta .mini-stars`).first().getAttribute('aria-label').catch(() => '');
  const halves = await page.locator(`#main .card[data-id="${arrival._key}"] .meta .mini-stars .hs`).count();
  assert(lbl === '3.5 out of 5 stars' && halves === 1 && /^★★★★$/.test(under.split('\n')[0].trim()), `card shows 3 stars + a half star (got "${under}", ${lbl}, halves ${halves})`);
  await page.reload(); await sleep(500);
  await openItem(page, arrival);
  assert(ratingText(3.5).test(await rateVal(page)), `after reload .rate-val shows 3.5 (got "${await rateVal(page)}")`);
  // Escape closes the sheet.
  await page.keyboard.press('Escape');
  await page.locator('.panel.detail').first().waitFor({ state: 'hidden', timeout: 3000 });
  assert(!(await page.evaluate(() => document.documentElement.style.overflow)), 'page scroll unlocked after Escape');
});

test('sort by rating desc, unrated last; clear rating', async () => {
  const { page } = await newPage(LAPTOP, { storage: snapshot });
  await load(page);
  const items = await getItems(page);
  const plan = [['Split', 2.5], ['Arrival', 4.5], ['The Departed', 0.5]];
  const keys = {};
  for (const [title, v] of plan) {
    const it = findByTitle(items, title, 'watched')[0];
    assert(it, `${title} in library`);
    keys[title] = it._key;
    await openItem(page, it);
    await rateByClick(page, v);
    await waitItem(page, it._key, x => ratingOf(x) === v, `${title} rated ${v}`);
    await closeDetail(page);
  }
  // Clear the rating of Stand by Me → becomes unrated.
  const sbm = findByTitle(items, 'Stand by Me', 'watched')[0];
  keys['Stand by Me'] = sbm._key;
  await openItem(page, sbm);
  await vis(page, '.panel.detail [data-act=clear]').click();
  await waitItem(page, sbm._key, x => ratingOf(x) == null || ratingOf(x) === 0, 'Stand by Me rating cleared');
  assert(/clear/i.test(await toastText(page)), 'toast after clearing rating');
  await closeDetail(page);
  await gotoTab(page, 'watched');
  await setFilterText(page, '');
  await page.locator('#sort').first().selectOption('rating');
  await sleep(400);
  const ids = await cardIds(page);
  const now = Object.fromEntries((await getItems(page)).map(i => [i._key, ratingOf(i)]));
  await shot(page, 'sort-rating');
  const seq = ids.map(id => now[id] == null || now[id] === 0 ? -1 : now[id]);
  assert(seq.every((v, i) => i === 0 || seq[i - 1] >= v), 'ratings non-increasing: ' + seq.join(','));
  assert(ids[ids.length - 1] === keys['Stand by Me'], 'unrated title is last');
  assert(ids[ids.length - 2] === keys['The Departed'], '0.5-star title right before the unrated one');
  const ia = ids.indexOf(keys.Arrival);
  assert(seq[ia - 1] === 5 && seq[ia + 1] === 4, 'Arrival (4.5) sits between the 5s and the 4s');
  const is = ids.indexOf(keys.Split);
  assert(seq[is - 1] === 3 && seq[is + 1] === 2, 'Split (2.5) sits between the 3s and the 2s');
  // Ascending flip keeps unrated last.
  await vis(page, '#dirBtn').click(); await sleep(300);
  const asc = await cardIds(page);
  assert(asc[0] === keys['The Departed'] && asc[asc.length - 1] === keys['Stand by Me'], 'ascending: lowest first, unrated still last');
  await vis(page, '#dirBtn').click(); await sleep(200);
  // Unrated chip now shows exactly that one.
  await vis(page, '[data-chip=unrated]').click(); await sleep(300);
  const un = await cardIds(page);
  assert(un.length === 1 && un[0] === keys['Stand by Me'], `unrated chip shows the cleared title (got ${un.length})`);
  await vis(page, '[data-chip=unrated]').click(); await sleep(200);
  for (const opt of ['title', 'year', 'added', 'watched']) {
    await page.locator('#sort').first().selectOption(opt); await sleep(250);
    const list = await cardIds(page);
    assert(list.length === N_WATCHED, `sort "${opt}" keeps ${N_WATCHED} cards (got ${list.length})`);
    if (opt === 'title') {
      const t = list.slice(0, 30).map(id => norm(titleOf((items.find(i => i._key === id)) || {})).replace(/^(the|a|an) /, ''));
      const sorted = [...t].sort((a, b) => a.localeCompare(b));
      if (JSON.stringify(t) !== JSON.stringify(sorted)) warn('title sort order not alphabetical (ignoring leading articles): ' + t.slice(0, 6).join(' | '));
    }
    if (opt === 'watched') {
      const d = list.map(id => (items.find(i => i._key === id) || {}).watchedOn || '');
      assert(d.every((v, i) => i === 0 || d[i - 1] >= v), 'date-watched sort is newest first');
    }
  }
  await page.locator('#sort').first().selectOption('rating');
  await vis(page, '[data-type=movie]').click(); await sleep(300);
  const mids = await cardIds(page);
  const items2 = Object.fromEntries((await getItems(page)).map(i => [i._key, i]));
  assert(mids.every(id => typeOf(items2[id]) === 'movie') && mids[mids.length - 1] === keys['Stand by Me'], 'Movies + rating sort combine');
});

test('date watched + notes + rewatch persist after reload', async () => {
  const { page } = await newPage(PHONE, { storage: snapshot });
  await load(page);
  const it = findByTitle(await getItems(page), 'Manchester by the Sea', 'watched')[0];
  assert(it, 'Manchester by the Sea in library');
  await openItem(page, it);
  assert(await page.locator('#watchedOn').inputValue() === '2026-03-19', 'imported watched date shown');
  await page.locator('#watchedOn').fill('2026-11-03');
  await page.locator('#watchedOn').dispatchEvent('change');
  const note = 'Devastating. Casey Affleck is incredible — rewatch in winter.';
  await page.locator('#notes').click();
  await page.locator('#notes').fill(note);
  await sleep(1300); // autosave (debounced) without blur
  await waitItem(page, it._key, x => x.notes === note, 'notes autosaved to storage', 5000);
  await waitItem(page, it._key, x => x.watchedOn === '2026-11-03', 'date stored');
  // Rewatch: an earlier date goes to rewatches, a later one becomes the latest watch.
  await page.locator('#rewatchOn').fill('2025-01-05');
  await vis(page, '.panel.detail [data-act=rewatch]').click();
  await waitItem(page, it._key, x => (x.rewatches || []).includes('2025-01-05') && x.watchedOn === '2026-11-03', 'earlier rewatch logged');
  assert(/rewatch/i.test(await toastText(page)), 'rewatch toast');
  await page.locator('.panel.detail .diary li').first().waitFor({ state: 'visible', timeout: 3000 });
  await shot(page, 'detail-date-notes-rewatch');
  await page.reload(); await sleep(500);
  await openItem(page, it);
  assert(await page.locator('#watchedOn').inputValue() === '2026-11-03', `date persisted (got ${await page.locator('#watchedOn').inputValue()})`);
  assert(await page.locator('#notes').inputValue() === note, 'notes persisted');
  assert(await page.locator('.panel.detail .diary li').count() === 1, 'rewatch persisted');
  await page.locator('#watchedOn').fill('');
  await page.locator('#watchedOn').dispatchEvent('change');
  await sleep(500);
  await closeDetail(page);
  await page.reload(); await sleep(400);
  await openItem(page, it);
  assert(await page.locator('#watchedOn').inputValue() === '2025-01-05', 'clearing the latest watch leaves the earlier one as the latest');
  assert(await page.locator('.panel.detail .diary li').count() === 0, 'and it is no longer listed twice');
  await page.locator('#watchedOn').fill('');
  await page.locator('#watchedOn').press('Enter');
  await waitItem(page, it._key, x => x.watchedOn === '' && !x.rewatches.length, 'the only date can be cleared');
  await page.locator('#favBtn').click(); await sleep(300);
  await closeDetail(page);
  await setFilterText(page, '');
  await vis(page, '[data-chip=fav]').click(); await sleep(300);
  const ids = await cardIds(page);
  assert(ids.length === 1 && ids[0] === it._key, `fav chip shows only the favourite (got ${ids.length})`);
  await vis(page, '[data-chip=fav]').click(); await sleep(200);
});

test('status: Watchlist → Watching → Watched with undo toast', async () => {
  const { page } = await newPage(PHONE, { storage: snapshot });
  await load(page);
  const it = findByTitle(await getItems(page), 'Wind River', 'watchlist')[0];
  assert(it, 'Wind River on watchlist');
  await openItem(page, it);
  await page.locator('.panel.detail [data-status=watching]').first().click();
  await waitItem(page, it._key, x => x.status === 'watching', 'status watching');
  await waitFor(() => toastVisible(page), { message: 'status toast visible', timeout: 2000 });
  assert(/watching/i.test(await toastText(page)) && await page.locator('#toastUndo').isVisible(), 'toast with Undo');
  await page.locator('#toastUndo').click();
  await waitItem(page, it._key, x => x.status === 'watchlist', 'undo restores watchlist');
  await page.locator('.panel.detail [data-status=watching]').first().click();
  await waitItem(page, it._key, x => x.status === 'watching' && /^\d{4}-/.test(x.startedOn || ''), 'status watching again (startedOn filled)');
  await closeDetail(page);
  await gotoTab(page, 'watching');
  await setFilterText(page, '');
  assert((await cardIds(page)).includes(it._key), 'Wind River in Watching tab');
  await gotoTab(page, 'watchlist');
  assert(!(await cardIds(page)).includes(it._key), 'Wind River no longer in Watchlist');
  await openItem(page, Object.assign({}, it, { status: 'watching' }));
  await page.locator('.panel.detail [data-status=watched]').first().click();
  await waitItem(page, it._key, x => x.status === 'watched' && x.watchedOn, 'status watched with a date');
  await closeDetail(page);
  // Toast must not sit under/over the bottom nav or FAB on the phone.
  const geo = await page.evaluate(() => {
    const t = document.getElementById('toast').getBoundingClientRect(), n = document.getElementById('bottomNav').getBoundingClientRect();
    return { tb: t.bottom, nt: n.top, vis: getComputedStyle(document.getElementById('bottomNav')).display !== 'none' };
  });
  if (geo.vis) assert(geo.tb <= geo.nt + 1, `toast clears the bottom nav (${geo.tb} vs ${geo.nt})`);
  await gotoTab(page, 'watched');
  await setFilterText(page, 'Wind River');
  assert((await cardIds(page)).includes(it._key), 'Wind River in Watched tab');
  const c = await statusCounts(page);
  assert(c.watched === N_WATCHED + 1 && c.watchlist === N_WATCHLIST - 1 && c.total === N_TOTAL, 'counts updated, no duplicate: ' + JSON.stringify(c));
});

test('watching: TV progress +1 episode', async () => {
  const { page } = await newPage(PHONE, { storage: snapshot });
  await load(page);
  const tv = findByTitle(await getItems(page), 'The Night Of', 'watchlist')[0];
  assert(tv, 'The Night Of on watchlist');
  await openItem(page, tv);
  await page.locator('.panel.detail [data-status=watching]').first().click();
  await waitItem(page, tv._key, x => x.status === 'watching', 'watching');
  await vis(page, '.panel.detail [data-act=nextep]').click();
  await waitItem(page, tv._key, x => x.progress && x.progress.s === 1 && x.progress.e === 1, 'S1E1 from detail');
  await closeDetail(page);
  await gotoTab(page, 'watching');
  await vis(page, `#main [data-plus1="${tv._key}"]`).click();
  await waitItem(page, tv._key, x => x.progress && x.progress.e === 2, 'S1E2 from card +1');
  assert(await page.locator('.panel.detail').count() === 0, '+1 on a card does not open the detail sheet');
  await sleep(400);
  await shot(page, 'watching-progress');
});

test('episodes: stop, resume, wrong tap taken back, start over', async () => {
  const { page } = await newPage(PHONE, { storage: snapshot });
  await load(page);
  const tv = findByTitle(await getItems(page), 'The Night Of', 'watchlist')[0], k = tv._key, d = '.panel.detail ';
  await openItem(page, tv);
  await vis(page, d + '[data-status=watching]').click();
  await vis(page, d + '[data-act=nextep]').click();
  await waitItem(page, k, x => x.progress && x.progress.e === 1, 'S1E1');
  await sleep(700); // a second tap this soon after +1 is taken for a double tap
  await vis(page, d + '[data-status=watched]').click();
  await waitItem(page, k, x => x.status === 'watched' && x.watchedOn, 'watched today');
  await vis(page, d + '[data-status=watching]').click();
  await waitItem(page, k, x => x.status === 'watching' && !x.watchedOn && x.progress && x.progress.e === 1, 'the wrong tap left nothing behind');
  await vis(page, d + '[data-act=progToggle]').click();
  await vis(page, d + '[data-act=stop]').click();
  await waitItem(page, k, x => x.stopped, 'stopped');
  await vis(page, d + '[data-act=resume]').click();
  await waitItem(page, k, x => !x.stopped && x.progress.e === 1, 'resumed in the same place');
  await vis(page, d + '[data-act=startover]').click();
  await waitItem(page, k, x => !x.progress && x.status === 'watching', 'started over');
  await page.locator('#toastUndo').click();
  await waitItem(page, k, x => x.progress && x.progress.e === 1, 'Undo puts the place back');
});

test('search finds people; the filter understands months', async () => {
  const { page } = await newPage(LAPTOP, { storage: snapshot });
  await load(page);
  const actor = await page.evaluate(() => Data.search('Actor').then(r => (r.filter(x => x.type === 'person')[0] || {}).title));
  assert(actor, 'the mock has people');
  await openSearch(page);
  await page.locator('#searchInput').fill(actor);
  await page.locator('.res[data-key^=person]').first().locator('.open').click();
  await page.locator('.panel.person h2').waitFor({ timeout: 8000 });
  await page.keyboard.press('Escape');
  await page.locator('#searchInput').waitFor({ timeout: 4000 });
  assert(await page.locator('#searchInput').inputValue() === actor, 'closing the person leads back to the results');
  await page.keyboard.press('Escape');
  await gotoTab(page, 'watched');
  const want = await page.evaluate(() => { const m = {}; Data.items().forEach(i => { if (i.status === 'watched' && i.watchedOn) { const k = i.watchedOn.slice(0, 7); m[k] = (m[k] || 0) + 1; } }); return Object.entries(m).sort((a, b) => b[1] - a[1])[0]; });
  const [y, mo] = want[0].split('-'), name = new Date(+y, +mo - 1, 1).toLocaleDateString('en-US', { month: 'long' });
  await page.locator('#filter').fill(name + ' ' + y);
  await waitFor(async () => await page.locator('#libList .card').count() === want[1], { message: `${want[1]} titles for ${name} ${y}` });
});

test('restore: going back to a backup, and undoing that', async () => {
  const { page } = await newPage(LAPTOP, { storage: snapshot });
  await load(page);
  const it = (await getItems(page)).find(i => i.status === 'watched' && i.rating);
  const file = await page.evaluate(() => Data.exportJSON());
  await page.evaluate(id => { Data.patch(id, { rating: 0.5, notes: 'changed since' }); }, it.id);
  await page.locator('#openSettings').click();
  await page.locator('#importFile').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(file) });
  await page.locator('[data-restore=replace]').click();
  await waitItem(page, it._key, x => x.rating === it.rating && !/changed since/.test(x.notes), 'back to the backup');
  await page.locator('#toastUndo').click();
  await waitItem(page, it._key, x => x.rating === 0.5 && x.notes === 'changed since', 'Undo brings the change back');
});

test('search + quick add', async () => {
  const { page, mocks } = await newPage(PHONE, { storage: snapshot });
  await load(page);
  const target = CATALOG.entries.find(e => e.extra && e.type === 'tv');
  const target2 = CATALOG.entries.find(e => e.extra && e.type === 'movie');
  await openSearch(page);
  await page.locator('.res[data-key]').first().waitFor({ state: 'visible', timeout: 8000 }); // trending
  await page.locator('#searchInput').fill(target.title);
  await waitFor(() => mocks.count('tmdb:search') >= 1, { message: 'search request', timeout: 4000 });
  await sleep(300);
  const res = page.locator('.res[data-key]').filter({ hasText: target.title });
  await res.first().waitFor({ state: 'visible', timeout: 8000 });
  await shot(page, 'search-results');
  assert(mocks.count('tmdb:search') >= 1, 'search hit TMDB');
  await res.first().locator('[data-quick=watchlist]').click();
  await waitFor(async () => findByTitle(await getItems(page), target.title, 'watchlist').some(i => tmdbIdOf(i) === target.id && typeOf(i) === 'tv'), { message: `${target.title} added to watchlist` });
  await waitFor(async () => (await toastText(page)).length > 0, { message: 'toast after quick add', timeout: 3000 });
  await page.locator('#searchInput').fill(target2.title);
  const res2 = page.locator('.res[data-key]').filter({ hasText: target2.title });
  await res2.first().waitFor({ state: 'visible', timeout: 8000 });
  await res2.first().locator('[data-quick=watched]').click();
  await waitFor(async () => findByTitle(await getItems(page), target2.title, 'watched').some(i => tmdbIdOf(i) === target2.id), { message: `${target2.title} added to watched` });
  await page.locator('#searchInput').fill('Arrival');
  const res3 = page.locator('.res[data-key]').filter({ hasText: 'Arrival' }).filter({ hasNotText: 'Behind' }).filter({ hasText: 'Watched' });
  await res3.first().waitFor({ state: 'visible', timeout: 8000 });
  await res3.first().locator('[data-quick=watched]').click().catch(() => {});
  await sleep(600);
  const arr = findByTitle(await getItems(page), 'Arrival');
  assert(arr.length === 1, `no duplicate when quick-adding an existing title (got ${arr.length} Arrival items)`);
  await page.locator('#searchInput').fill(target.title);
  await res.first().waitFor({ state: 'visible', timeout: 8000 });
  await res.first().locator('.open').click({ position: { x: 20, y: 20 } });
  await page.locator('.panel.detail').first().waitFor({ state: 'visible', timeout: 5000 });
  await page.keyboard.press('Escape'); // back to the search it came from
  await res.first().waitFor({ state: 'visible', timeout: 3000 });
  assert(await page.locator('#searchInput').inputValue() === target.title, 'search text is still there');
  await page.keyboard.press('Escape');
  await page.locator('#sheet').waitFor({ state: 'hidden', timeout: 3000 });
  const c = await statusCounts(page);
  assert(c.total === N_TOTAL + 2, 'two new items in library: ' + JSON.stringify(c));
});

test('detail: providers, trailer, recs, scores, cast → person → title → back', async () => {
  for (const device of [LAPTOP, PHONE]) {
    const { page, mocks } = await newPage(device, { storage: snapshot });
    await load(page);
    for (const title of ['Arrival', 'The Bear']) {
      const it = findByTitle(await getItems(page), title)[0];
      assert(it, `${title} in library`);
      const entry = catalogEntryFor(it);
      assert(entry, `${title} matched to a catalog entry`);
      await openItem(page, it);
      const prov = providersFor(entry);
      await waitFor(async () => (await page.locator('.panel.detail .providers').first().innerText().catch(() => '')).includes(prov.flatrate[0].provider_name) ||
        (await page.locator(`.panel.detail .providers img[alt*="${prov.flatrate[0].provider_name}"], .panel.detail .providers [title*="${prov.flatrate[0].provider_name}"]`).count()) > 0,
      { message: `.providers shows ${prov.flatrate[0].provider_name}`, timeout: 8000 });
      await waitFor(async () => (await page.locator('.panel.detail .recs .card').count()) >= 3, { message: '.recs has ≥3 cards', timeout: 8000 });
      await waitFor(async () => { const s = await page.locator('.panel.detail .scores').first().innerText(); return /IMDb/i.test(s) && s.includes('7.9') && s.includes('91%'); },
        { message: '.scores shows IMDb 7.9 and RT 91%', timeout: 8000 });
      assert(mocks.calls.some(c => c.api === 'omdb' && c.query.includes(entry.imdb_id)), 'OMDb queried by imdb id');
      await shot(page, `detail-${norm(title).replace(/ /g, '-')}`);
      // Sheet scrolls on its own (page behind stays put).
      const sc = await scrollSheet(page, 600);
      assert(sc.ok && sc.top > 0, 'detail sheet scrolls: ' + JSON.stringify(sc));
      await sleep(200);
      await shot(page, `detail-${norm(title).replace(/ /g, '-')}-scrolled`);
      await scrollSheet(page, 0);
      if (title === 'Arrival') {
        // Trailer
        const tr = vis(page, '.panel.detail [data-act=trailer]');
        await tr.scrollIntoViewIfNeeded(); await tr.click();
        await page.locator('.panel.detail .trailer iframe').first().waitFor({ state: 'attached', timeout: 3000 });
        const src = await page.locator('.panel.detail .trailer iframe').first().getAttribute('src');
        assert(/youtube(-nocookie)?\.com\/embed\/dQw4w9WgXcQ/.test(src), 'trailer iframe embeds the YouTube key: ' + src);
        // Recommendation opens its detail; back returns.
        const rec = page.locator('.panel.detail .recs .card').first();
        await rec.scrollIntoViewIfNeeded();
        const recTitle = (await rec.locator('.t').innerText()).trim();
        await rec.click();
        await waitFor(async () => (await page.locator('.panel.detail h1, .panel.detail h2').first().innerText().catch(() => '')).includes(recTitle), { message: 'recommendation detail opened', timeout: 4000 });
        assert(await page.locator('.panel.detail .trailer iframe').count() === 0, 'trailer iframe removed when navigating away');
        await vis(page, '.panel.detail [data-act=back]').click();
        await waitFor(async () => (await page.locator('.panel.detail').first().innerText()).includes('Arrival'), { message: 'back to Arrival', timeout: 4000 });
        // Cast → person → title → back → back
        const cast = page.locator('.panel.detail .cast-p').first();
        await cast.waitFor({ state: 'visible', timeout: 5000 });
        await cast.scrollIntoViewIfNeeded();
        const castName = (await cast.getAttribute('aria-label')).split(' as ')[0];
        await cast.click();
        await page.locator('.panel.person').first().waitFor({ state: 'visible', timeout: 5000 });
        await waitFor(async () => (await page.locator('.panel.person').innerText()).includes(castName), { message: 'person page shows ' + castName, timeout: 5000 });
        await waitFor(async () => (await page.locator('.panel.person .card').count()) >= 2 && !(await page.locator('.panel.person .skeleton').count()), { message: 'filmography loaded', timeout: 5000 });
        await shot(page, 'person');
        const pcard = page.locator('.panel.person .card[data-key]').first();
        const ptitle = (await pcard.locator('.t').innerText()).trim();
        await pcard.scrollIntoViewIfNeeded();
        await pcard.click();
        await page.locator('.panel.detail').first().waitFor({ state: 'visible', timeout: 5000 });
        await waitFor(async () => (await page.locator('.panel.detail').first().innerText()).includes(ptitle), { message: 'title from filmography opened', timeout: 4000 });
        await vis(page, '.panel.detail [data-act=back]').click();
        await page.locator('.panel.person').first().waitFor({ state: 'visible', timeout: 4000 });
        await vis(page, '.panel.person [aria-label=Back]').click();
        await page.locator('.panel.detail').first().waitFor({ state: 'visible', timeout: 4000 });
        await waitFor(async () => (await page.locator('.panel.detail').first().innerText()).includes('Arrival'), { message: 'back to Arrival from person', timeout: 4000 });
        assert(await page.locator('.panel.detail [data-act=back]').count() === 0, 'no back button at the root of the history');
      }
      await closeDetail(page);
      assert(await page.locator('#sheet').isHidden(), 'sheet hidden after close');
    }
    const unhandled = mocks.calls.filter(c => c.unhandled).map(c => c.path);
    if (unhandled.length) warn('app called unmocked TMDB endpoints: ' + [...new Set(unhandled)].join(', '));
  }
});

test('new-season alert', async () => {
  // Pretend Silo's details were last refreshed long ago so the background refresh picks it up on boot.
  const storage = JSON.parse(JSON.stringify(snapshot));
  const ls = storage.origins.find(o => o.origin === ORIGIN).localStorage.find(e => e.name === 'reel.items');
  const all = JSON.parse(ls.value);
  const silo = Object.values(all).find(i => i.title === 'Silo');
  assert(silo && silo.seasons && silo.status === 'watched', 'Silo watched with known seasons');
  silo.detailsAt = 1;
  ls.value = JSON.stringify(all);
  const { page, mocks } = await newPage(PHONE, { storage });
  mocks.override('tv', silo.tmdbId, { seasons: silo.seasons + 1 });
  await load(page);
  await gotoTab(page, 'watched');
  await waitFor(async () => (await page.locator('#main .alerts .alert').filter({ hasText: 'Silo' }).count()) > 0, { message: 'new-season alert in Watched tab', timeout: 20000 });
  const txt = await page.locator('#main .alerts .alert').filter({ hasText: 'Silo' }).first().innerText();
  assert(/season/i.test(txt), 'alert text mentions the season: ' + txt);
  await shot(page, 'alert-new-season');
  await page.locator('#main .alerts .alert').filter({ hasText: 'Silo' }).first().locator('.alert-open').click();
  await page.locator('.panel.detail').first().waitFor({ state: 'visible', timeout: 4000 });
  await closeDetail(page);
  await page.locator('#main .alerts .alert').filter({ hasText: 'Silo' }).first().locator('[data-dismiss]').click();
  await sleep(400);
  assert(await page.locator('#main .alerts .alert').filter({ hasText: 'Silo' }).count() === 0, 'alert dismissed');
  await page.reload(); await sleep(800);
  assert(await page.locator('#main .alerts .alert').filter({ hasText: 'Silo' }).count() === 0, 'dismissed alert stays gone after reload');
});

test('stats tab renders', async () => {
  for (const device of [PHONE, LAPTOP]) {
    const { page } = await newPage(device, { storage: snapshot });
    await load(page);
    await gotoTab(page, 'stats');
    await waitFor(async () => (await page.locator('#main').innerText()).trim().length > 40, { message: 'stats content' });
    const txt = await page.locator('#main').innerText();
    const c = await statusCounts(page);
    assert([String(N_WATCHED), String(c.movie), String(c.tv)].some(n => new RegExp(`\\b${n}\\b`).test(txt)), `stats mention watched totals (${N_WATCHED} / ${c.movie} / ${c.tv})`);
    assert(!/NaN|undefined|\[object Object\]|Infinity/.test(txt), 'no NaN/undefined in stats');
    // Sticky period bar must stick right under the header, not under/over it.
    const sticky = await page.evaluate(async () => {
      const bar = [...document.querySelectorAll('#main *')].find(el => getComputedStyle(el).position === 'sticky');
      if (!bar) return null;
      window.scrollTo(0, 1500); await new Promise(r => setTimeout(r, 300));
      const hb = document.querySelector('header.top').getBoundingClientRect().bottom, bt = bar.getBoundingClientRect().top;
      window.scrollTo(0, 0);
      return { hb, bt };
    });
    if (sticky) assert(Math.abs(sticky.bt - sticky.hb) <= 2, `sticky stats bar sits under the header (bar top ${sticky.bt}, header bottom ${sticky.hb})`);
    await shot(page, 'stats');
  }
});

test('export JSON + import into a fresh device', async () => {
  const { page } = await newPage(LAPTOP, { storage: snapshot });
  await load(page);
  await openSettings(page);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.locator('#exportBtn').first().click()]);
  const file = path.join(os.tmpdir(), 'reel-export-' + Date.now() + '.json');
  await dl.saveAs(file);
  info(`exported ${dl.suggestedFilename()} (${fs.statSync(file).size} bytes)`);
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = Array.isArray(data) ? data : Array.isArray(data.items) ? data.items : data.items ? Object.values(data.items) : Object.values(data);
  const titled = list.filter(x => x && typeof x === 'object' && titleOf(x));
  assert(titled.length === N_TOTAL, `export has ${N_TOTAL} items (got ${titled.length})`);
  const raw = JSON.stringify(data);
  assert(!raw.includes(REPO_TOKEN) && !raw.includes(TMDB_KEY), 'export does not leak built-in secrets');
  const cure = titled.find(x => norm(titleOf(x)) === 'cure');
  assert(cure, 'Cure in export');
  cure.rating = 4.5; cure.notes = 'from backup'; cure.updatedAt = Date.now() + 60000;
  fs.writeFileSync(file, JSON.stringify(data));
  const { page: p2 } = await newPage(PHONE, { config: EMPTY_CONFIG });
  await load(p2);
  await openSettings(p2);
  await p2.locator('#importFile').first().setInputFiles(file);
  await p2.locator('[data-restore=replace]').waitFor({ state: 'visible', timeout: 8000 }); // it differs from what's here, so it asks first
  await shot(p2, 'restore-choice');
  await p2.locator('[data-restore=replace]').click();
  await waitFor(async () => { const x = findByTitle(await getItems(p2), 'Cure'); return x.length === 1 && ratingOf(x[0]) === 4.5 && x[0].notes === 'from backup'; },
    { message: 'imported rating + notes applied', timeout: 10000 });
  const c = await statusCounts(p2);
  assert(c.total === N_TOTAL && c.watched === N_WATCHED, 'no duplicates after import ' + JSON.stringify(c));
  assert((await getItems(p2)).filter(isMatched).length > 200, 'imported metadata (posters) came along');
  assert(/back to that backup/i.test(await toastText(p2)), 'restore toast');
  await sleep(300);
  await gotoTab(p2, 'watched');
  assert((await cardIds(p2)).length === N_WATCHED, 'imported library renders');
});

test('two-device sync via zero-config repo', async () => {
  const repoStore = createRepoStore({ tokens: [REPO_TOKEN] });
  const L = await newPage(LAPTOP, { storage: snapshot, repoStore });
  await load(L.page);
  await waitFor(() => { const j = repoStore.json(REPO_KEY); return j && j.items && Object.keys(j.items).length === N_TOTAL; }, { message: 'laptop pushed library to the repo', timeout: 20000 });
  // Brand-new phone: no keys, no token typed — pulls the library on its own.
  const P = await newPage(PHONE, { repoStore });
  await load(P.page);
  await waitFor(async () => { const it = await getItems(P.page); return it.length === N_TOTAL && it.filter(isMatched).length > 200; }, { message: 'phone pulled the matched library', timeout: 20000 });
  assert(P.mocks.count('tmdb:find') + P.mocks.count('tmdb:search') < 10, `phone pulled before importing (find ${P.mocks.count('tmdb:find')}, search ${P.mocks.count('tmdb:search')})`);
  await openSettings(P.page);
  assert(/Syncing automatically/i.test(await P.page.locator('#sheet .settings').innerText()), 'settings shows automatic sync');
  await shot(P.page, 'settings');
  await closeSheet(P.page);
  // Laptop change -> phone.
  const silo = findByTitle(await getItems(L.page), 'Silo')[0];
  await openItem(L.page, silo);
  await rateByClick(L.page, 4.5);
  await L.page.locator('#notes').fill('Synced from laptop');
  await sleep(1200);
  await closeDetail(L.page);
  await waitFor(() => { const j = repoStore.json(REPO_KEY); const s = j && j.items[silo._key]; return s && Number(s.rating) === 4.5 && s.notes === 'Synced from laptop'; },
    { message: 'laptop change pushed to the repo', timeout: 25000 });
  await P.page.reload(); await sleep(500);
  await waitItem(P.page, silo._key, s => ratingOf(s) === 4.5 && s.notes === 'Synced from laptop', 'phone shows laptop rating + note after reload', 20000);
  // Phone change -> laptop.
  const wr = findByTitle(await getItems(P.page), 'Wind River')[0];
  await openItem(P.page, wr);
  await P.page.locator('.panel.detail [data-status=watched]').first().click();
  await sleep(500);
  await closeDetail(P.page);
  await waitFor(() => { const j = repoStore.json(REPO_KEY); return j && j.items[wr._key] && j.items[wr._key].status === 'watched'; }, { message: 'phone change pushed to the repo', timeout: 25000 });
  await L.page.reload(); await sleep(500);
  await waitItem(L.page, wr._key, x => x.status === 'watched', 'laptop shows phone status change', 20000);
  assert(ratingOf(await itemById(L.page, silo._key)) === 4.5, 'laptop kept its own change after pulling');
  assert((await statusCounts(L.page)).total === N_TOTAL && (await statusCounts(P.page)).total === N_TOTAL, 'no duplicates on either device');
  assert(repoStore.stats.created === 1, 'repo file created once');
});

test('PWA: manifest + offline reload via service worker', async () => {
  const { page, ctx } = await newPage(PHONE, { blockSW: false, mocks: false, config: null });
  await load(page);
  const m = await page.evaluate(async () => { const r = await fetch('manifest.webmanifest'); return r.ok ? r.json().catch(() => 'bad json') : r.status; });
  assert(typeof m === 'object', `manifest.webmanifest usable: ${m}`);
  assert(m.name && m.start_url && /standalone|fullscreen/.test(m.display || '') && (m.icons || []).length, 'manifest has name/start_url/display/icons');
  for (const ic of m.icons || []) {
    const st = await page.evaluate(async (src) => (await fetch(src)).status, ic.src);
    assert(st === 200, `manifest icon ${ic.src} -> ${st}`);
  }
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload(); await sleep(600);
  await waitFor(() => page.evaluate(() => !!navigator.serviceWorker.controller), { message: 'page controlled by SW', timeout: 8000 });
  await sleep(800);
  await ctx.setOffline(true);
  await page.reload({ waitUntil: 'load' }); await sleep(800);
  await gotoTab(page, 'watched');
  const n = (await cardIds(page)).length;
  assert(n === N_WATCHED, `offline reload renders the library (${n} cards)`);
  assert(await page.evaluate(() => !!window.Data && !!window.Detail && !!window.Stats && !!window.Person), 'all modules loaded offline');
  await gotoTab(page, 'stats');
  assert((await page.locator('#main').innerText()).length > 40, 'stats offline');
  await ctx.setOffline(false);
}, { independent: true });

test('screenshot tour (both viewports)', async () => {
  for (const device of [PHONE, LAPTOP]) {
    const { page } = await newPage(device, { storage: snapshot });
    await load(page);
    // Put a TV show and a movie in progress.
    await page.evaluate(() => {
      const tv = Data.items().find(i => i.title === 'The Night Of'); const mv = Data.items().find(i => i.title === 'Oldboy'); const tv2 = Data.items().find(i => i.title === 'Industry');
      Data.patch(tv.id, { status: 'watching', progress: { s: 1, e: 3 } });
      Data.patch(tv2.id, { status: 'watching', progress: { s: 2, e: 5 } });
      Data.patch(mv.id, { status: 'watching' });
    });
    await sleep(400);
    for (const tab of ['watchlist', 'watching', 'watched', 'stats']) {
      await gotoTab(page, tab); await sleep(400); await shot(page, 'tour-' + tab);
      const ov = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert(ov <= 0, `${tab}: page overflows horizontally by ${ov}px`);
    }
    await gotoTab(page, 'watched');
    await vis(page, '[data-view=list]').click(); await sleep(400); await shot(page, 'tour-list');
    await vis(page, '[data-view=grid]').click(); await sleep(200);
    await openSearch(page); await page.locator('#searchInput').fill('the'); await sleep(1000); await shot(page, 'tour-search');
    await closeSheet(page);
    await openSettings(page); await sleep(600); await shot(page, 'tour-settings');
    await scrollSheet(page, 2000); await sleep(200); await shot(page, 'tour-settings-bottom');
    await closeSheet(page);
    const tv = findByTitle(await getItems(page), 'The Night Of')[0];
    await openItem(page, tv); await sleep(800); await shot(page, 'tour-detail-tv');
    await scrollSheet(page, 500); await sleep(200); await shot(page, 'tour-detail-tv-2');
    await closeDetail(page);
  }
}, { soft: true });


test('private setup link connects sync on a new device (no token in the public config)', async () => {
  const repoStore = createRepoStore({ tokens: [REPO_TOKEN] });
  const L = await newPage(LAPTOP, { storage: snapshot, repoStore });
  await load(L.page);
  await waitFor(() => { const j = repoStore.json(REPO_KEY); return j && j.items && Object.keys(j.items).length === N_TOTAL; }, { message: 'laptop pushed library', timeout: 20000 });
  const noTok = JSON.parse(JSON.stringify(TEST_CONFIG)); noTok.sync.token = '';
  // Phone without the link: not syncing, settings offers to connect.
  const P = await newPage(PHONE, { repoStore, config: noTok });
  await load(P.page);
  await openSettings(P.page);
  assert(/isn.t syncing yet/i.test(await P.page.locator('#sheet .settings').innerText()), 'settings explains how to connect');
  await closeSheet(P.page);
  // Open the setup link: token is stored, hash removed, library pulled.
  const b64 = Buffer.from(REPO_TOKEN).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
  const P2 = await newPage(PHONE, { repoStore, config: noTok });
  await load(P2.page, '/#connect=' + b64);
  await waitFor(async () => (await getItems(P2.page)).filter(isMatched).length > 200, { message: 'phone pulled library via setup link', timeout: 20000 });
  const h = await P2.page.evaluate(() => location.hash);
  assert(!/connect/.test(h), 'token removed from address bar, got ' + h);
  assert(await P2.page.evaluate(() => localStorage.getItem('reel.syncToken')) === REPO_TOKEN, 'token kept on device');
  await P2.page.reload(); await sleep(800);
  await openSettings(P2.page);
  assert(/Syncing automatically/i.test(await P2.page.locator('#sheet .settings').innerText()), 'still syncing after reload');
  // iOS Safari (PHONE uses an iPhone UA): the token stays in the URL as ?connect= and the manifest is dropped,
  // so Add to Home Screen saves a launch URL that carries it.
  const u = await P2.page.evaluate(() => location.href);
  assert(new URL(u).searchParams.get('connect') === b64, 'iOS keeps ?connect in the URL for Add to Home Screen, got ' + u);
  assert(await P2.page.evaluate(() => !document.querySelector('link[rel=manifest]')), 'manifest removed on iOS so the page URL is saved');
  // Home Screen app: separate (empty) storage, launched at that URL in standalone mode.
  const H = await newPage(PHONE, { repoStore, config: noTok });
  await H.page.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { get: () => true }); });
  await load(H.page, '/?connect=' + b64);
  await waitFor(async () => (await getItems(H.page)).filter(isMatched).length > 200, { message: 'home-screen app pulled library', timeout: 20000 });
  assert(!/connect/.test(await H.page.evaluate(() => location.href)), 'standalone app strips the token from its URL');
  // Paste path on the first phone.
  await openSettings(P.page);
  await P.page.locator('#syncToken').fill(REPO_TOKEN);
  await P.page.locator('#syncTokenSave').click();
  await waitFor(async () => (await getItems(P.page)).filter(isMatched).length > 200, { message: 'pasted token syncs', timeout: 20000 });
});

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const f of fs.readdirSync(SHOTS)) if (f.endsWith('.png')) fs.unlinkSync(path.join(SHOTS, f));
  const words = process.argv.slice(2).map(s => s.toLowerCase());
  let selected = words.length ? tests.filter(t => words.some(w => t.name.toLowerCase().includes(w))) : tests;
  if (selected.some(t => !t.smoke && !t.provides && !t.independent) && !selected.some(t => t.provides)) selected = [tests.find(t => t.provides), ...selected];
  selected = tests.filter(t => selected.includes(t)); // keep declared order

  const server = await startServer();
  browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: !process.env.HEADFUL,
    slowMo: parseInt(process.env.SLOWMO || '0', 10), args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const results = [];
  for (const t of selected) {
    currentTest = t.name;
    console.log(`\n▶ ${t.name}`);
    const t0 = Date.now();
    let status = 'PASS', err = null;
    if (!t.smoke && !t.provides && !t.independent && !snapshot) { status = t.soft ? 'WARN' : 'SKIP'; err = 'first-run import failed, no library snapshot'; }
    else {
      try {
        await t.fn();
      } catch (e) { status = t.soft ? 'WARN' : 'FAIL'; err = e instanceof AssertionError ? e.message : (e.stack || String(e)).split('\n').slice(0, 4).join('\n'); }
      const pageErrors = [];
      for (const ctx of contexts) for (const p of ctx.pages()) pageErrors.push(...(p._errors || []));
      if (pageErrors.length && status === 'PASS') { status = t.soft ? 'WARN' : 'FAIL'; err = 'uncaught page errors: ' + [...new Set(pageErrors)].slice(0, 5).join(' | '); }
      if (status !== 'PASS') for (const ctx of contexts) for (const p of ctx.pages()) await shot(p, 'failure-' + t.name.split(':')[0].replace(/\W+/g, '-')).catch(() => {});
    }
    while (contexts.length) await contexts.pop().close().catch(() => {});
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`${status === 'PASS' ? '✔' : status === 'WARN' ? '!' : '✘'} ${status} ${t.name} (${secs}s)${err ? '\n    ' + err.replace(/\n/g, '\n    ') : ''}`);
    results.push({ name: t.name, status, err });
  }
  await browser.close();
  server.close();
  const missing = [...new Set(localErrors)].filter(p => p !== '/favicon.ico');
  if (missing.length) console.log(`\nLocal 404s: ${missing.join(', ')}`);
  if (warnings.length) console.log(`\nWarnings:\n  ${warnings.join('\n  ')}`);
  const fails = results.filter(r => r.status === 'FAIL' || r.status === 'SKIP');
  console.log(`\n${results.filter(r => r.status === 'PASS').length} passed, ${fails.length} failed/skipped, ${results.filter(r => r.status === 'WARN').length} soft warnings. Screenshots: ${SHOTS}`);
  process.exit(fails.length ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(2); });
