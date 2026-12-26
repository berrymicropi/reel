#!/usr/bin/env node
/* What was watched when: runs the real data.js and stats.js without a browser, on a fake clock.
   node tests/history.js [random runs, default 300] */
'use strict';
const vm = require('vm'), fs = require('fs'), path = require('path');
const dir = process.env.APP_DIR || path.join(__dirname, '..');
let clock = 0, passed = 0, failed = 0;
const day = (d) => { clock = Date.parse(d + 'T12:00:00'); };

function app(items) {
  const ls = { 'reel.seeded': '1', 'reel.items': JSON.stringify(items || {}) };
  const win = { addEventListener() {}, SEED: [], REEL_CONFIG: {} };
  const sb = {
    window: win, console: { log() {}, warn() {}, error: console.error },
    document: { visibilityState: 'visible', addEventListener() {}, querySelector: () => null },
    localStorage: { getItem: (k) => (k in ls ? ls[k] : null), setItem: (k, v) => { ls[k] = String(v); }, removeItem: (k) => { delete ls[k]; } },
    sessionStorage: { getItem: () => null, setItem() {} },
    location: { hash: '', search: '', pathname: '/' }, history: { replaceState() {} }, navigator: { userAgent: '' }, matchMedia: () => ({ matches: false }),
    fetch: () => Promise.reject(new Error('offline')), TextEncoder, TextDecoder, AbortController, URL, atob, btoa,
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, __clock: () => clock,
  };
  const ctx = vm.createContext(sb);
  vm.runInContext(`(function(){var R=Date;function F(...a){return new.target?(a.length?new R(...a):new R(__clock())):new R(__clock()).toString();}
    F.now=()=>__clock();F.parse=R.parse;F.UTC=R.UTC;F.prototype=R.prototype;globalThis.Date=F;})()`, ctx);
  vm.runInContext('var UI = window.UI = {fmtRuntime:function(){}}, Data;', ctx);
  vm.runInContext(fs.readFileSync(path.join(dir, 'data.js'), 'utf8'), ctx);
  vm.runInContext('Data = window.Data', ctx);
  vm.runInContext(fs.readFileSync(path.join(dir, 'stats.js'), 'utf8'), ctx);
  return { Data: win.Data, Stats: win.Stats, ls };
}
// a show as it is stored once its details are known
const show = (o) => Object.assign({ id: 's', type: 'tv', title: 'Show', year: 2020, tmdbId: 1, status: 'watchlist', seasonEps: [8, 12], airedSeasons: 2, seasons: 2, episodes: 20,
  epRuntime: 60, ended: true, detailsAt: 1, metaAt: 1, addedAt: 1, updatedAt: 1, lastEp: { date: '2021-01-01', s: 2, e: 12 } }, o);
const years = (a) => {
  const all = a.Data.items(), out = {};
  a.Stats._compute(all, 'all').years.forEach((y) => { const s = a.Stats._compute(all, y); out[y] = `${s.entries.length}t ${s.eps}e ${s.seasons}s`; });
  const s = a.Stats._compute(all, 'all'); out.all = `${s.entries.length}t ${s.eps}e ${s.seasons}s`;
  return out;
};
function eq(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { passed++; console.log('  ✓ ' + name); } else { failed++; console.log(`  ✗ ${name}\n      got  ${g}\n      want ${w}`); }
}
function scene(name, item, run) {
  day('2025-06-01');
  const a = app({ s: show(item) }), D = a.Data;
  const plus = (n) => { for (let i = 0; i < n; i++) D.patch('s', { progress: D.tv('s').next }); };
  try { run(Object.assign(a, { plus, st: (s) => D.patch('s', { status: s }), it: () => D.get('s'), name: (t) => name + ': ' + t })); }
  catch (e) { failed++; console.log(`  ✗ ${name}: ${e.stack}`); }
}

console.log('finishing, rewatching, coming back');
scene('ticked off over New Year', {}, (a) => {
  a.st('watching'); a.plus(15); day('2026-01-10'); a.plus(5); a.st('watched');
  eq(a.name('each year has its own episodes'), years(a), { 2025: '0t 15e 1s', 2026: '1t 5e 1s', all: '1t 20e 2s' });
  day('2027-03-01'); a.Data.startOver('s'); a.plus(3);
  eq(a.name('starting over changes no past year'), years(a), { 2025: '0t 15e 1s', 2026: '1t 5e 1s', 2027: '0t 3e 0s', all: '1t 23e 2s' });
  a.st('watched');
  eq(a.name('finishing the rewatch counts all of it'), [years(a), a.it().watchedOn, a.it().rewatches], [{ 2025: '0t 15e 1s', 2026: '1t 5e 1s', 2027: '1t 20e 2s', all: '1t 40e 4s' }, '2027-03-01', ['2026-01-10']]);
});
scene('place picked, finished next year', {}, (a) => {
  a.st('watching'); a.Data.patch('s', { progress: { s: 2, e: 7 } }); day('2026-01-02'); a.st('watched');
  eq(a.name('stays split'), years(a), { 2025: '0t 15e 1s', 2026: '1t 5e 1s', all: '1t 20e 2s' });
});
scene('watched long ago without a date', { status: 'watched' }, (a) => {
  day('2026-02-01'); a.st('watching'); eq(a.name('rewatch starts at the beginning'), a.it().progress, null); a.plus(3);
  eq(a.name('earlier viewing kept'), years(a), { 2026: '0t 3e 0s', all: '1t 23e 2s' });
  a.st('watched'); eq(a.name('finished again'), years(a), { 2026: '1t 20e 2s', all: '1t 40e 4s' });
});
scene('new season', { status: 'watched', watchedOn: '2025-05-01', ended: false }, (a) => {
  Object.assign(a.it(), { seasonEps: [8, 12, 10], airedSeasons: 3, lastEp: { date: '2026-01-01', s: 3, e: 10 }, seenSeasons: 2 });
  day('2026-02-01'); a.st('watching');
  eq(a.name('continues after what was seen'), [a.it().progress, a.Data.tv('s').left], [{ s: 2, e: 12 }, 10]);
  a.plus(10); a.st('watched');
  eq(a.name('first finish kept'), [years(a), a.it().watchedOn, a.it().rewatches], [{ 2025: '1t 20e 2s', 2026: '1t 10e 1s', all: '1t 30e 3s' }, '2026-02-01', ['2025-05-01']]);
});
scene('marked watched mid-season', { ended: false, lastEp: { date: '2025-05-30', s: 2, e: 4 }, nextEp: { date: '2025-06-06', s: 2, e: 5, name: '' } }, (a) => {
  a.st('watched'); eq(a.name('counts what was out'), years(a).all, '1t 12e 1s');
  Object.assign(a.it(), { lastEp: { date: '2025-08-01', s: 2, e: 12 }, nextEp: null }); day('2026-01-01');
  eq(a.name('does not grow by itself'), years(a).all, '1t 12e 1s');
  a.st('watching'); eq(a.name('continues there'), a.it().progress, { s: 2, e: 4 });
});
scene('to the watchlist and back', { status: 'watched', watchedOn: '2024-05-01' }, (a) => {
  a.st('watchlist'); eq(a.name('2024 stays'), years(a), { 2024: '1t 20e 2s', all: '1t 20e 2s' });
  a.st('watching'); a.st('watched'); eq(a.name('same-day detour adds nothing'), [years(a), a.it().watchedOn], [{ 2024: '1t 20e 2s', all: '1t 20e 2s' }, '2024-05-01']);
});

console.log('wrong taps');
scene('watched by mistake', {}, (a) => {
  a.st('watched'); eq(a.name('counted'), years(a), { 2025: '1t 20e 2s', all: '1t 20e 2s' });
  a.st('watching'); a.plus(2); eq(a.name('taken back completely'), [years(a), a.it().watchedOn], [{ 2025: '0t 2e 0s', all: '0t 2e 0s' }, '']);
});
scene('watched by mistake mid-way', {}, (a) => {
  a.st('watching'); a.plus(5); a.st('watched'); a.st('watching');
  eq(a.name('place kept'), [a.it().progress, years(a).all], [{ s: 1, e: 5 }, '0t 5e 0s']);
});
scene('again by mistake', { status: 'watched', watchedOn: '2024-01-01' }, (a) => {
  a.st('watching'); day('2025-06-20'); a.st('watched'); a.st('watchlist');
  eq(a.name('the earlier date is back'), [a.it().watchedOn, a.it().rewatches, years(a).all], ['2024-01-01', [], '1t 20e 2s']);
});
scene('no date', {}, (a) => {
  a.st('watched'); a.Data.patch('s', { watchedOn: '', rewatches: [] });
  eq(a.name('still counted, in no year'), years(a), { all: '1t 20e 2s' });
  day('2026-01-01'); a.Data.patch('s', { watchedOn: '2023-07-01' });
  eq(a.name('date added later'), years(a), { 2023: '1t 20e 2s', all: '1t 20e 2s' });
});
scene('movie', { type: 'movie', seasonEps: [], runtime: 100 }, (a) => {
  a.st('watched'); day('2026-01-01'); a.st('watchlist'); a.st('watched');
  eq(a.name('seen again later'), [a.it().watchedOn, a.it().rewatches], ['2025-06-01', []]);
  a.st('watchlist'); day('2026-03-01'); a.st('watched');
  eq(a.name('both dates kept'), [a.it().watchedOn, a.it().rewatches], ['2026-03-01', ['2025-06-01']]);
  a.st('watchlist'); eq(a.name('wrong tap undone'), [a.it().watchedOn, a.it().rewatches], ['2025-06-01', []]);
});

scene('taken back with an older date added', { type: 'movie', seasonEps: [], runtime: 100 }, (a) => {
  a.st('watched'); a.Data.patch('s', { rewatches: ['2023-01-01'] }); a.st('watching');
  eq(a.name('the older date moves up'), [a.it().watchedOn, a.it().rewatches], ['2023-01-01', []]);
});

console.log('dates');
scene('changing a date', {}, (a) => {
  a.st('watching'); a.plus(15); day('2026-01-02'); a.st('watched');
  a.Data.patch('s', { watchedOn: '2025-12-30' }); eq(a.name('its episodes move along'), years(a), { 2025: '1t 20e 2s', all: '1t 20e 2s' });
  a.Data.patch('s', { rewatches: ['2024-01-01'] }); eq(a.name('an extra viewing is a whole one'), years(a), { 2024: '1t 20e 2s', 2025: '1t 20e 2s', all: '1t 40e 4s' });
  a.Data.patch('s', { rewatches: [] }); eq(a.name('and goes away again'), years(a), { 2025: '1t 20e 2s', all: '1t 20e 2s' });
});
scene('stepping back', {}, (a) => {
  a.st('watching'); a.plus(10); day('2026-01-01'); a.plus(4); a.Data.patch('s', { progress: { s: 2, e: 0 } });
  eq(a.name('newest episodes go first'), years(a), { 2025: '0t 8e 1s', all: '0t 8e 1s' });
});
scene('nothing out yet', { seasonEps: [8], airedSeasons: 0, lastEp: null, ended: false }, (a) => {
  a.st('watching'); eq(a.name('no episode to tick off'), [a.Data.tv('s').next, a.Data.tv('s').left], [null, 0]);
});

console.log('saved by the previous version');
scene('mid-show', { status: 'watching', progress: { s: 2, e: 4 }, startedOn: '2024-11-01', epLog: { '2025-01': 5 } }, (a) => {
  const before = years(a); a.plus(1); a.Data.patch('s', { rating: 4 });
  eq(a.name('same totals, plus the new episode'), [before.all, years(a).all], ['0t 17e 1s', '0t 18e 1s']);
});

// (Saying "this is where I am" for the first time counts for the year the show was started, so that one is left out.)
// Whatever is tapped, a year that is over keeps its numbers, and the total never goes below zero.
const runs = +process.argv[2] || 300;
let bad = 0;
for (let seed = 1; seed <= runs && bad < 3; seed++) {
  let s = seed * 7919; const R = () => ((s = Math.imul(s ^ (s >>> 15), 2246822519) + 0x6D2B79F5 | 0) >>> 0) / 4294967296, pick = (x) => x[Math.floor(R() * x.length)];
  const log = []; clock = Date.parse('2024-02-01T12:00:00');
  const a = app({ s: show({ ended: R() < .5, status: pick(['watchlist', 'watched']), watchedOn: '' }) }), D = a.Data;
  let past = {}, y = 2024;
  for (let k = 0; k < 40; k++) {
    clock += (1 + Math.floor(R() * 40)) * 864e5;
    const ny = new Date(clock).getFullYear();
    if (ny !== y) { past = years(a); delete past.all; delete past[ny]; y = ny; }
    const op = pick(['+', '+', '+', 'pick', 'watchlist', 'watching', 'watched', 'over', 'stop', 'rate']), it = D.get('s');
    if (op === '+') { const nx = it.status === 'watching' && D.tv('s').next; if (nx) D.patch('s', { progress: nx }); else continue; }
    else if (op === 'pick') { if (it.status !== 'watching' || (!it.progress && +it.startedOn.slice(0, 4) !== y)) continue; const all = []; it.seasonEps.forEach((n, i) => { for (let e = 1; e <= n; e++) all.push({ s: i + 1, e }); }); const left = all.slice(D.tv('s').done); if (left.length) D.patch('s', { progress: pick(left) }); }
    else if (op === 'over') { if (it.status !== 'watching') continue; D.startOver('s'); }
    else if (op === 'stop') { if (it.status !== 'watching') continue; D.patch('s', { stopped: !it.stopped }); }
    else if (op === 'rate') D.patch('s', { rating: 3 });
    else if (it.status !== op) D.patch('s', { status: op }); else continue;
    log.push(new Date(clock).toISOString().slice(0, 10) + ' ' + op);
    const now = years(a), wrong = Object.keys(past).filter((p) => now[p] !== past[p]);
    if (wrong.length || /-/.test(Object.values(now).join())) { bad++; console.log(`  ✗ seed ${seed}: ${wrong.map((p) => `${p}: ${past[p]} -> ${now[p]}`)}\n      ${log.slice(-12).join(', ')}\n      ${JSON.stringify(D.get('s').epLog)} fin ${JSON.stringify(D.get('s').fin)} base ${D.get('s').base}`); break; }
  }
}
if (bad) failed += bad; else { passed++; console.log(`  ✓ ${runs} random histories: past years never change`); }
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
