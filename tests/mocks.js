// Network mocks for the Reel e2e tests: TMDB v3, TMDB images, OMDb and a fake GitHub Gist API.
// installMocks(pageOrContext, opts) -> { counts, calls, reset() }
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const vm = require('vm');

const APP_DIR = process.env.APP_DIR || path.join(__dirname, '..');

// ---------------------------------------------------------------------------
// Seed loading
function loadSeed() {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(APP_DIR, 'seed.js'), 'utf8'), sandbox);
  const w = sandbox.window;
  if (Array.isArray(w.SEED)) {
    // Current seed format: one list of [title, type, yearHint, runtime, status, rating, dateAdded, dateWatched, notes].
    // Split into the legacy watched/watchlist lists; `index` is the row's position in window.SEED (item id seed-<index>).
    const out = { watched: [], watchlist: [], rows: w.SEED };
    w.SEED.forEach((r, index) => {
      const row = [r[0], r[1], r[2]];
      row.index = index;
      row.imdbId = /^tt\d+$/.test(r[9] || '') ? r[9] : '';
      (r[4] === 'watched' ? out.watched : out.watchlist).push(row);
    });
    return out;
  }
  return { watched: w.SEED_WATCHED || [], watchlist: w.SEED_WATCHLIST || [], rows: null };
}
const SEED = loadSeed();

// ---------------------------------------------------------------------------
// Deterministic helpers
function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function norm(s) {
  return String(s || '').toLowerCase().replace(/&/g, ' and ').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

const MOVIE_GENRES = [[28, 'Action'], [12, 'Adventure'], [16, 'Animation'], [35, 'Comedy'], [80, 'Crime'], [99, 'Documentary'],
  [18, 'Drama'], [10751, 'Family'], [14, 'Fantasy'], [36, 'History'], [27, 'Horror'], [10402, 'Music'], [9648, 'Mystery'],
  [10749, 'Romance'], [878, 'Science Fiction'], [53, 'Thriller'], [10752, 'War'], [37, 'Western']];
const TV_GENRES = [[10759, 'Action & Adventure'], [16, 'Animation'], [35, 'Comedy'], [80, 'Crime'], [99, 'Documentary'],
  [18, 'Drama'], [10751, 'Family'], [9648, 'Mystery'], [10764, 'Reality'], [10765, 'Sci-Fi & Fantasy'], [10768, 'War & Politics']];
const PROVIDERS = [[8, 'Netflix'], [15, 'Hulu'], [1899, 'Max'], [337, 'Disney Plus'], [350, 'Apple TV+'], [9, 'Amazon Prime Video'],
  [386, 'Peacock'], [531, 'Paramount Plus']];
const STORES = [[2, 'Apple TV'], [3, 'Google Play Movies'], [10, 'Amazon Video']];
const DEFAULT_SEED_YEAR = 2024; // used for seed entries with no year/type ('Nocturne', 'Furious')

// Titles whose decoy (same title, same type, different year) is MORE popular than the real one.
// An app that ignores the seed year when matching will pick the wrong one for these.
const HARD_DECOYS = new Set(['Him', 'Obsession', 'Split', 'Steal', 'Friendship', 'Ballerina', 'Survivor', 'Paradise']);

const EXTRAS_ALL = [
  ['Dune: Part Two', 'movie', 2024], ['Shogun', 'tv', 2024], ['Past Lives', 'movie', 2023], ['Sicario', 'movie', 2015],
  ['True Detective', 'tv', 2014], ['Blade Runner 2049', 'movie', 2017], ['Succession', 'tv', 2018], ['Mare of Easttown', 'tv', 2021],
  ['The Prestige', 'movie', 2006], ['Mindhunter', 'tv', 2017], ['Heat', 'movie', 1995], ['Se7en', 'movie', 1995],
  ['Ozark', 'tv', 2017], ['Better Call Saul', 'tv', 2015], ['Gone Girl', 'movie', 2014], ['Interstellar', 'movie', 2014],
  ['Chernobyl', 'tv', 2019], ['Arcane', 'tv', 2021], ['Whiplash', 'movie', 2014], ['The Night Manager', 'tv', 2016],
];
// Extras are titles NOT in the seed (used for search / quick-add tests and recommendations).
const SEED_TITLES = new Set([...SEED.watched, ...SEED.watchlist].map(x => norm(x[0])));
const EXTRAS = EXTRAS_ALL.filter(x => !SEED_TITLES.has(norm(x[0])));

// ---------------------------------------------------------------------------
// Catalog
function buildCatalog() {
  const entries = [];
  const expected = { watched: [], watchlist: [] }; // seed index -> expected catalog entry
  let movieN = 0, tvN = 0;
  const nextId = (type) => type === 'tv' ? 60000 + 7 * (tvN++) : 10000 + 7 * (movieN++);

  function make(title, type, year, extra) {
    const id = nextId(type);
    const h = hash(type + ':' + title + ':' + year);
    const genres = type === 'tv' ? TV_GENRES : MOVIE_GENRES;
    const g1 = genres[h % genres.length][0], g2 = genres[(h >>> 5) % genres.length][0];
    const e = Object.assign({
      id, type, title, year,
      popularity: 20 + (h % 400) / 4,
      vote_average: Math.round((5.5 + (h % 35) / 10) * 10) / 10,
      vote_count: 200 + (h % 9000),
      genre_ids: g1 === g2 ? [g1] : [g1, g2],
      imdb_id: 'tt9' + String(h % 100000000).padStart(8, '0'), // 9 digits: never collides with a real (seed) IMDb id
      month: 1 + (h % 12), day: 1 + ((h >>> 4) % 28),
      runtime: 85 + (h % 70),
      seasons: type === 'tv' ? 1 + (h % 5) : 0,
      decoy: false,
    }, extra || {});
    entries.push(e);
    return e;
  }

  const seedLists = [['watched', SEED.watched], ['watchlist', SEED.watchlist]];
  for (const [listName, list] of seedLists) {
    list.forEach((row, i) => {
      const [title, type, year] = row;
      const t = type || 'movie';
      const y = year || DEFAULT_SEED_YEAR;
      // The real entry carries the seed row's IMDb id, so /find/{imdb_id} resolves seed rows to it.
      const real = make(title, t, y, row.imdbId ? { seed: listName, imdb_id: row.imdbId } : { seed: listName });
      expected[listName][i] = real;
      const hard = HARD_DECOYS.has(title);
      if (hard) real.popularity = 15;
      // Decoys: same title, different year (and sometimes a different type).
      if (hard) make(title, t, y - 9, { decoy: true, popularity: 140 });
      else if (i % 4 === 0) make(title, t, y - 12, { decoy: true, popularity: 3 });
      if (i % 9 === 3) make(title, t === 'tv' ? 'movie' : 'tv', y - 20, { decoy: true, popularity: real.popularity + 30 });
      if (!type) make(title, 'movie', 2011, { decoy: true, popularity: 2 }); // year-less seed: decoy is far less popular
      // A "near match" title that contains the seed title.
      if (i % 11 === 5) make(title + ': Behind the Scenes', t, y, { decoy: true, popularity: 1 });
    });
  }
  for (const [title, type, year] of EXTRAS) make(title, type, year, { extra: true, popularity: 300 });

  // Real TMDB ids collide across movie/tv: force one deliberate collision (Arrival movie id == Silo tv id).
  const arrival = entries.find(e => e.title === 'Arrival' && e.type === 'movie' && !e.decoy);
  const silo = entries.find(e => e.title === 'Silo' && e.type === 'tv' && !e.decoy);
  if (arrival && silo) silo.id = arrival.id;

  if (process.env.QA_EDGE === '1') { try { require('./edge')(make); } catch (e) { console.error('edge', e); } }
  const byKey = new Map(entries.map(e => [e.type + ':' + e.id, e]));
  // expected.bySeedIndex[i] = catalog entry for window.SEED[i] (item id 'seed-<i>')
  expected.bySeedIndex = [];
  for (const listName of ['watched', 'watchlist']) SEED[listName].forEach((row, i) => {
    if (row.index !== undefined) expected.bySeedIndex[row.index] = expected[listName][i];
  });
  return { entries, expected, byKey };
}
const CATALOG = buildCatalog();

function genreName(type, id) {
  const list = type === 'tv' ? TV_GENRES : MOVIE_GENRES;
  const g = list.find(x => x[0] === id) || MOVIE_GENRES.find(x => x[0] === id);
  return g ? g[1] : 'Drama';
}
const dateOf = (e) => `${e.year}-${String(e.month).padStart(2, '0')}-${String(e.day).padStart(2, '0')}`;

function summary(e, withMediaType) {
  const base = {
    id: e.id, adult: false, original_language: 'en', overview: `${e.title} — a ${e.type === 'tv' ? 'series' : 'film'} from ${e.year}.`,
    poster_path: `/p${e.type}${e.id}.jpg`, backdrop_path: `/b${e.type}${e.id}.jpg`,
    popularity: e.popularity, vote_average: e.vote_average, vote_count: e.vote_count, genre_ids: e.genre_ids,
  };
  if (e.type === 'tv') Object.assign(base, { name: e.title, original_name: e.title, first_air_date: dateOf(e), origin_country: ['US'] });
  else Object.assign(base, { title: e.title, original_title: e.title, release_date: dateOf(e), video: false });
  if (withMediaType) base.media_type = e.type;
  if (e.rawSummary) Object.assign(base, e.rawSummary);
  return base;
}

function providersFor(e) {
  if (e.providersUS) return e.providersUS; // per-test override (mocks.override)
  const h = hash('prov:' + e.type + e.id);
  const pick = (arr, n, salt) => {
    const out = [];
    for (let k = 0; out.length < n && k < arr.length * 2; k++) {
      const p = arr[(h + salt + k * 3) % arr.length];
      if (!out.includes(p)) out.push(p);
    }
    return out;
  };
  const toObj = (p, i) => ({ provider_id: p[0], provider_name: p[1], logo_path: `/logo${p[0]}.jpg`, display_priority: i });
  return {
    link: `https://www.themoviedb.org/${e.type}/${e.id}/watch?locale=US`,
    flatrate: pick(PROVIDERS, 1 + (h % 2), 0).map(toObj),
    rent: pick(STORES, 2, 1).map(toObj),
    buy: pick(STORES, 3, 2).map(toObj),
  };
}

function recsFor(e, salt) {
  const pool = CATALOG.entries.filter(x => !x.decoy && !(x.type === e.type && x.id === e.id));
  const h = hash(salt + e.type + e.id);
  const out = [];
  for (let k = 0; out.length < 8 && k < 40; k++) {
    const c = pool[(h + k * 13) % pool.length];
    if (!out.includes(c)) out.push(c);
  }
  return { page: 1, results: out.map(x => summary(x, true)), total_pages: 1, total_results: out.length };
}

// People: cast/crew ids are derived from the title so /person/{id} can list a consistent filmography.
const actorId = (e, i) => 900 + ((e.id + i) % 50);       // name `Actor ${(e.id + i) % 50}`
const directorId = (e) => 1000 + (e.id % 40);             // name `Director ${e.id % 40}`
const writerId = (e) => 2000 + (e.id % 30);               // name `Writer ${e.id % 30}`
const creatorId = (e) => 3000 + (e.id % 97);              // name `Showrunner ${e.id % 97}`
function personFor(id) {
  const real = CATALOG.entries.filter(e => !e.decoy);
  let name, dept, cast = [], crew = [];
  const credit = (e, extra) => Object.assign(summary(e, true), { credit_id: 'c' + id + e.type + e.id }, extra);
  if (id >= 900 && id < 950) {
    const k = id - 900; name = `Actor ${k}`; dept = 'Acting';
    real.forEach(e => { for (let i = 0; i < 6; i++) if (actorId(e, i) === id) cast.push(credit(e, { character: `Character ${i + 1}`, order: i })); });
    // first credit also produced by them -> must be merged into one entry
    if (cast[0]) crew.push(credit(CATALOG.byKey.get(cast[0].media_type + ':' + cast[0].id), { job: 'Producer', department: 'Production' }));
  } else if (id >= 1000 && id < 1040) {
    name = `Director ${id - 1000}`; dept = 'Directing';
    real.forEach(e => { if (directorId(e) === id) crew.push(credit(e, { job: 'Director', department: 'Directing' })); });
  } else if (id >= 2000 && id < 2030) {
    name = `Writer ${id - 2000}`; dept = 'Writing';
    real.forEach(e => { if (writerId(e) === id) crew.push(credit(e, { job: 'Screenplay', department: 'Writing' })); });
  } else if (id >= 3000 && id < 3097) {
    name = `Showrunner ${id - 3000}`; dept = 'Writing';
    real.forEach(e => { if (e.type === 'tv' && creatorId(e) === id) crew.push(credit(e, { job: 'Creator', department: 'Writing' })); });
  } else return null;
  return {
    id, name, also_known_as: [], biography: `${name} is a mock person.`, birthday: '1970-01-0' + (1 + id % 9), deathday: null,
    place_of_birth: 'Testville, USA', known_for_department: dept, profile_path: `/a${id}.jpg`, popularity: 10, imdb_id: 'nm' + String(id).padStart(7, '0'),
    combined_credits: { id, cast, crew }, external_ids: { id, imdb_id: 'nm' + String(id).padStart(7, '0') },
  };
}

function searchPeople(q) {
  q = norm(q);
  if (q.length < 3) return [];
  const ids = [...Array(50).keys()].map(i => 900 + i).concat([...Array(40).keys()].map(i => 1000 + i));
  return ids.map(personFor).filter(p => norm(p.name).startsWith(q)).slice(0, 5).map(p => ({ id: p.id, media_type: 'person', name: p.name, original_name: p.name,
    profile_path: p.profile_path, known_for_department: p.known_for_department, popularity: p.popularity, adult: false,
    known_for: p.combined_credits.cast.concat(p.combined_credits.crew).slice(0, 3) }));
}

function details(e, append) {
  const d = summary(e, false);
  delete d.genre_ids;
  d.genres = e.genre_ids.map(id => ({ id, name: genreName(e.type, id) }));
  d.status = e.type === 'tv' ? 'Returning Series' : 'Released';
  d.tagline = `The ${e.type === 'tv' ? 'series' : 'film'} everyone is talking about.`;
  d.homepage = '';
  if (e.type === 'tv') {
    Object.assign(d, {
      number_of_seasons: e.seasons, number_of_episodes: e.seasons * 8, episode_run_time: [50], in_production: true,
      last_air_date: `${e.year + e.seasons - 1}-06-01`, created_by: [{ id: creatorId(e), name: 'Showrunner ' + (e.id % 97) }],
      networks: [{ id: 213, name: 'Netflix', logo_path: '/net213.png' }],
      last_episode_to_air: e.next_episode_to_air
        ? { air_date: '2026-01-01', season_number: e.next_episode_to_air.season_number, episode_number: e.next_episode_to_air.episode_number - 1 || 1, runtime: 50 }
        : { air_date: '2026-01-01', season_number: e.seasons, episode_number: 8, runtime: 50 },
      seasons: Array.from({ length: e.seasons }, (_, i) => ({
        id: e.id * 10 + i + 1, season_number: i + 1, episode_count: 8, name: `Season ${i + 1}`,
        air_date: `${Math.min(e.year + i, 2025)}-03-01`, poster_path: `/s${e.id}_${i + 1}.jpg`, overview: '',
      })),
      next_episode_to_air: e.next_episode_to_air || null,
    });
  } else {
    Object.assign(d, { runtime: e.runtime, imdb_id: e.imdb_id, budget: 0, revenue: 0 });
  }
  const subs = {
    credits: () => ({
      id: e.id,
      cast: Array.from({ length: 6 }, (_, i) => ({ id: actorId(e, i), name: `Actor ${(e.id + i) % 50}`, character: `Character ${i + 1}`,
        profile_path: `/a${actorId(e, i)}.jpg`, order: i, known_for_department: 'Acting' })),
      crew: [{ id: directorId(e), name: `Director ${e.id % 40}`, job: 'Director', department: 'Directing' },
        { id: writerId(e), name: `Writer ${e.id % 30}`, job: 'Screenplay', department: 'Writing' },
        { id: 7777, name: 'Gaffer Person', job: 'Gaffer', department: 'Lighting' }],
    }),
    recommendations: () => recsFor(e, 'rec'),
    similar: () => recsFor(e, 'sim'),
    videos: () => ({ id: e.id, results: [{ iso_639_1: 'en', key: 'dQw4w9WgXcQ', name: 'Official Trailer', site: 'YouTube', type: 'Trailer', official: true, size: 1080 }] }),
    external_ids: () => ({ id: e.id, imdb_id: e.imdb_id, tvdb_id: e.type === 'tv' ? e.id + 3 : null, facebook_id: null, instagram_id: null, twitter_id: null }),
    'watch/providers': () => ({ id: e.id, results: { US: providersFor(e), GB: providersFor(Object.assign({}, e, { id: e.id + 1 })) } }),
    release_dates: () => ({ id: e.id, results: [{ iso_3166_1: 'US', release_dates: [{ certification: 'R', type: 3, release_date: dateOf(e) + 'T00:00:00.000Z' }] }] }),
    content_ratings: () => ({ id: e.id, results: [{ iso_3166_1: 'US', rating: 'TV-MA' }] }),
    keywords: () => ({ id: e.id, keywords: [], results: [] }),
    images: () => ({ id: e.id, backdrops: [], posters: [], logos: [] }),
  };
  if (e.raw) Object.assign(d, e.raw);
  if (e.rawSubs) for (const k of Object.keys(e.rawSubs)) subs[k] = () => e.rawSubs[k];
  for (const a of append) if (subs[a]) d[a] = subs[a]();
  // whole seasons: every episode has its length; as on the real thing
  for (const a of append) {
    const m = /^season\/(\d+)$/.exec(a), s = m && (d.seasons || []).find(x => x.season_number === +m[1]);
    const len = (d.last_episode_to_air && d.last_episode_to_air.runtime) || (d.episode_run_time || [])[0];
    if (s && s.episode_count && len) d[a] = { season_number: s.season_number, episodes: Array.from({ length: s.episode_count }, (_, i) => ({ episode_number: i + 1, runtime: len, air_date: s.air_date })) };
  }
  return { d, subs };
}

function search(type, q, params) {
  const nq = norm(q);
  if (!nq) return [];
  const tokens = nq.split(' ');
  const yearRaw = type === 'tv' ? (params.get('first_air_date_year') || params.get('year'))
    : (params.get('primary_release_year') || params.get('year'));
  const year = yearRaw ? parseInt(yearRaw, 10) : 0;
  let res = CATALOG.entries.filter(e => {
    if (type !== 'multi' && e.type !== type) return false;
    const nt = norm(e.title);
    return nt.includes(nq) || tokens.every(t => nt.split(' ').includes(t));
  });
  if (year && type !== 'multi') res = res.filter(e => e.year === year);
  // TMDB ranks mostly by popularity, with exact title matches lifted a little.
  res.sort((a, b) => {
    const ea = norm(a.title) === nq ? 1 : 0, eb = norm(b.title) === nq ? 1 : 0;
    return (b.popularity + eb * 1000) - (a.popularity + ea * 1000);
  });
  return res;
}

// ---------------------------------------------------------------------------
// PNG generation (solid colour, cached by colour)
const CRC_TABLE = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
const pngCache = new Map();
function solidPng(r, g, b, w = 40, h = 60) {
  const key = `${r},${g},${b},${w},${h}`;
  if (pngCache.has(key)) return pngCache.get(key);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b; }
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  pngCache.set(key, png);
  return png;
}

// ---------------------------------------------------------------------------
// Fake GitHub Gist store (share one instance between browser contexts)
function createGistStore() {
  let seq = 1;
  const gists = new Map();
  const tokens = new Set();
  return {
    gists, tokens,
    create(body, owner) {
      const id = 'g' + (1000 + seq++).toString(16) + 'abcdef';
      const g = { id, owner, description: body.description || '', public: !!body.public, files: {}, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), version: 1 };
      for (const [name, f] of Object.entries(body.files || {})) if (f && typeof f.content === 'string') g.files[name] = { filename: name, content: f.content };
      gists.set(id, g);
      return g;
    },
    patch(id, body) {
      const g = gists.get(id);
      if (!g) return null;
      if (typeof body.description === 'string') g.description = body.description;
      for (const [name, f] of Object.entries(body.files || {})) {
        if (f === null) { delete g.files[name]; continue; }
        const newName = f.filename || name;
        const content = typeof f.content === 'string' ? f.content : (g.files[name] && g.files[name].content) || '';
        if (newName !== name) delete g.files[name];
        g.files[newName] = { filename: newName, content };
      }
      g.updated_at = new Date(Date.now() + g.version).toISOString();
      g.version++;
      return g;
    },
    // Convenience for tests: parsed JSON of the first .json file in the first gist (or null).
    firstJson() {
      for (const g of gists.values()) for (const f of Object.values(g.files)) {
        try { return JSON.parse(f.content); } catch (_) { /* keep looking */ }
      }
      return null;
    },
  };
}

// ---------------------------------------------------------------------------
// Fake GitHub Contents API for private-repo sync (share one instance between browser contexts).
//   files: Map('owner/repo@branch:path' -> {content: Buffer, sha})
//   tokens: if non-empty, only these tokens may access repos (others get 404 like a private repo)
//   largeThreshold: files bigger than this come back without inline content (GitHub: 1 MB)
//   onPut(info): test hook called before a PUT is applied (simulate another device writing first)
function createRepoStore(opts = {}) {
  const files = new Map();
  let seq = 0;
  const store = {
    files, tokens: new Set(opts.tokens || []), largeThreshold: opts.largeThreshold || 1024 * 1024, onPut: null,
    stats: { gets: 0, rawGets: 0, puts: 0, conflicts: 0, created: 0, missingSha: 0, notFound: 0 },
    key: (owner, repo, branch, path) => `${owner}/${repo}@${branch}:${path}`,
    newSha(buf) { return crypto.createHash('sha1').update(String(++seq)).update(buf).digest('hex'); },
    write(key, text) {
      const content = Buffer.from(text, 'utf8');
      const f = { content, sha: store.newSha(content) };
      files.set(key, f); return f;
    },
    read(key) { const f = files.get(key); return f ? f.content.toString('utf8') : null; },
    json(key) { const t = key ? store.read(key) : (files.size ? [...files.values()][0].content.toString('utf8') : null); try { return t ? JSON.parse(t) : null; } catch (_) { return null; } },
    // Another device edits the stored document (parsed JSON -> mutated JSON), new sha.
    mutate(key, fn) { const j = store.json(key); fn(j); return store.write(key, JSON.stringify(j)); },
  };
  return store;
}
function repoFileJson(store, owner, repo, path, f) {
  const name = path.split('/').pop();
  const big = f.content.length > store.largeThreshold;
  const b64 = f.content.toString('base64').replace(/(.{60})/g, '$1\n');
  return {
    type: 'file', name, path, sha: f.sha, size: f.content.length,
    encoding: big ? 'none' : 'base64', content: big ? '' : b64,
    url: `https://api.github.com/repos/${owner}/${repo}/contents/${path}`,
    download_url: `https://raw.githubusercontent.com/${owner}/${repo}/main/${path}?token=X`,
  };
}

function gistJson(g, withContent) {
  const files = {};
  for (const [name, f] of Object.entries(g.files)) {
    files[name] = {
      filename: name, type: name.endsWith('.json') ? 'application/json' : 'text/plain', language: name.endsWith('.json') ? 'JSON' : 'Text',
      raw_url: `https://gist.githubusercontent.com/tester/${g.id}/raw/${g.version}/${encodeURIComponent(name)}`,
      size: Buffer.byteLength(f.content), truncated: false,
    };
    if (withContent) files[name].content = f.content;
  }
  return {
    url: `https://api.github.com/gists/${g.id}`, id: g.id, node_id: 'G_' + g.id, html_url: `https://gist.github.com/${g.id}`,
    files, public: g.public, created_at: g.created_at, updated_at: g.updated_at, description: g.description,
    comments: 0, owner: { login: 'tester', id: 1 }, truncated: false,
    history: [{ version: String(g.version), committed_at: g.updated_at }],
  };
}

// ---------------------------------------------------------------------------
function installMocks(target, opts = {}) {
  const gistStore = opts.gistStore || createGistStore();
  const repoStore = opts.repoStore || createRepoStore();
  const counts = {};
  const calls = [];
  const bump = (k) => { counts[k] = (counts[k] || 0) + 1; };
  const delay = opts.tmdbDelay || 0;
  // Per-installation catalog overrides: override('tv', id, { seasons: 4, next_episode_to_air: {...}, providersUS: {...} })
  const overrides = new Map();

  const corsHeaders = (req) => ({
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
    'access-control-allow-headers': (req.headers()['access-control-request-headers']) || 'Authorization, Content-Type, Accept, X-GitHub-Api-Version, If-None-Match',
    'access-control-expose-headers': 'ETag, Link, X-RateLimit-Remaining',
    'access-control-max-age': '600',
  });
  const json = (route, status, body) => route.fulfill({
    status, contentType: 'application/json; charset=utf-8', headers: corsHeaders(route.request()), body: JSON.stringify(body),
  });
  const preflight = (route) => route.fulfill({ status: 204, headers: corsHeaders(route.request()), body: '' });

  // ---- TMDB API
  const tmdb = async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return preflight(route);
    const u = new URL(req.url());
    const p = u.pathname.replace(/^\/3/, '').replace(/\/+$/, '');
    const auth = req.headers()['authorization'] || '';
    const apiKey = u.searchParams.get('api_key') || (auth.startsWith('Bearer ') ? auth.slice(7) : '');
    calls.push({ api: 'tmdb', method: req.method(), path: p, query: u.search, key: apiKey });
    if (delay) await new Promise(r => setTimeout(r, delay));
    if (!apiKey) { bump('tmdb:noauth'); return json(route, 401, { success: false, status_code: 7, status_message: 'Invalid API key: You must be granted a valid key.' }); }
    if (opts.badTmdbKeys && opts.badTmdbKeys.includes(apiKey)) { bump('tmdb:badkey'); return json(route, 401, { success: false, status_code: 7, status_message: 'Invalid API key: You must be granted a valid key.' }); }

    let m;
    if ((m = p.match(/^\/search\/(movie|tv|multi)$/))) {
      bump('tmdb:search'); bump('tmdb:search/' + m[1]);
      const all = search(m[1], u.searchParams.get('query') || '', u.searchParams);
      const page = parseInt(u.searchParams.get('page') || '1', 10);
      const slice = all.slice((page - 1) * 20, page * 20);
      const people = m[1] === 'multi' && page === 1 ? searchPeople(u.searchParams.get('query') || '') : []; // the real one mixes people in
      return json(route, 200, { page, results: people.concat(slice.map(e => summary(e, m[1] === 'multi'))), total_pages: Math.max(1, Math.ceil(all.length / 20)), total_results: all.length });
    }
    if ((m = p.match(/^\/(movie|tv)\/(\d+)(?:\/(.+))?$/))) {
      const [, type, idStr, sub] = m;
      const e0 = CATALOG.byKey.get(type + ':' + idStr);
      const e = e0 && overrides.has(type + ':' + idStr) ? Object.assign({}, e0, overrides.get(type + ':' + idStr)) : e0;
      if (!e) { bump('tmdb:404'); return json(route, 404, { success: false, status_code: 34, status_message: 'The resource you requested could not be found.' }); }
      const seasonM = sub && sub.match(/^season\/(\d+)$/);
      if (seasonM && type === 'tv') {
        bump('tmdb:season');
        const n = parseInt(seasonM[1], 10);
        if (n < 1 || n > e.seasons) return json(route, 404, { success: false, status_code: 34, status_message: 'Not found' });
        return json(route, 200, { id: e.id * 10 + n, season_number: n, name: `Season ${n}`, air_date: `${e.year + n - 1}-03-01`,
          episodes: Array.from({ length: 8 }, (_, i) => ({ id: e.id * 1000 + n * 10 + i, episode_number: i + 1, season_number: n,
            name: `Episode ${i + 1}`, air_date: `${e.year + n - 1}-03-${String(1 + i * 7).padStart(2, '0')}`, runtime: 50, overview: '', still_path: `/e${e.id}_${n}_${i}.jpg`, vote_average: 7.5 })) });
      }
      const append = (u.searchParams.get('append_to_response') || '').split(',').map(s => s.trim()).filter(Boolean);
      const { d, subs } = details(e, append);
      if (sub) {
        bump('tmdb:sub/' + sub);
        if (!subs[sub]) return json(route, 404, { success: false, status_code: 34, status_message: 'Not found' });
        return json(route, 200, subs[sub]());
      }
      bump('tmdb:details'); bump('tmdb:details/' + type);
      return json(route, 200, d);
    }
    if ((m = p.match(/^\/trending\/(all|movie|tv)\/(day|week)$/))) {
      bump('tmdb:trending');
      const list = CATALOG.entries.filter(e => !e.decoy && (m[1] === 'all' || e.type === m[1])).sort((a, b) => b.popularity - a.popularity).slice(0, 20);
      return json(route, 200, { page: 1, results: list.map(e => summary(e, true)), total_pages: 1, total_results: list.length });
    }
    if ((m = p.match(/^\/genre\/(movie|tv)\/list$/))) {
      bump('tmdb:genres');
      return json(route, 200, { genres: (m[1] === 'tv' ? TV_GENRES : MOVIE_GENRES).map(([id, name]) => ({ id, name })) });
    }
    if ((m = p.match(/^\/find\/(tt\d+)$/))) {
      bump('tmdb:find');
      const hits = CATALOG.entries.filter(e => e.imdb_id === m[1]);
      return json(route, 200, { movie_results: hits.filter(e => e.type === 'movie').map(e => summary(e, true)), tv_results: hits.filter(e => e.type === 'tv').map(e => summary(e, true)), person_results: [] });
    }
    if ((m = p.match(/^\/person\/(\d+)$/))) {
      bump('tmdb:person');
      const per = personFor(parseInt(m[1], 10));
      if (!per) return json(route, 404, { success: false, status_code: 34, status_message: 'The resource you requested could not be found.' });
      const append = (u.searchParams.get('append_to_response') || '').split(',');
      if (!append.includes('combined_credits')) delete per.combined_credits;
      if (!append.includes('external_ids')) delete per.external_ids;
      return json(route, 200, per);
    }
    if (p === '/authentication') { bump('tmdb:auth'); return json(route, 200, { success: true, status_code: 1, status_message: 'Success.' }); }
    if (p === '/configuration') {
      bump('tmdb:configuration');
      return json(route, 200, { images: { secure_base_url: 'https://image.tmdb.org/t/p/', base_url: 'http://image.tmdb.org/t/p/', poster_sizes: ['w92', 'w154', 'w185', 'w342', 'w500', 'w780', 'original'], backdrop_sizes: ['w300', 'w780', 'w1280', 'original'], logo_sizes: ['w45', 'w92', 'w154', 'original'], profile_sizes: ['w45', 'w185', 'original'] } });
    }
    if ((m = p.match(/^\/watch\/providers\/(movie|tv)$/))) {
      bump('tmdb:providerlist');
      const region = u.searchParams.get('watch_region') || 'US';
      // movie and tv lists overlap but differ (tv lacks the stores, Peacock listed first) to exercise merging
      const list = m[1] === 'tv' ? [PROVIDERS[6]].concat(PROVIDERS.filter((x, i) => i !== 6)) : PROVIDERS.concat(STORES);
      return json(route, 200, { results: list.map(([id, name], i) => ({ provider_id: id, provider_name: name, logo_path: `/logo${id}.jpg`, display_priority: i + 5, display_priorities: { [region]: i } })) });
    }
    if ((m = p.match(/^\/discover\/(movie|tv)$/))) {
      bump('tmdb:discover');
      const list = CATALOG.entries.filter(e => !e.decoy && e.type === m[1]).slice(0, 20);
      return json(route, 200, { page: 1, results: list.map(e => summary(e, false)), total_pages: 1, total_results: list.length });
    }
    bump('tmdb:unhandled');
    calls[calls.length - 1].unhandled = true;
    return json(route, 404, { success: false, status_code: 34, status_message: 'The resource you requested could not be found. (mock: unhandled ' + p + ')' });
  };

  // ---- TMDB images
  const images = (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return preflight(route);
    bump('img');
    const h = hash(new URL(req.url()).pathname);
    const big = /\/(w780|w1280|original)\//.test(req.url());
    return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*', 'cache-control': 'max-age=86400' },
      body: solidPng(40 + (h % 180), 40 + ((h >>> 8) % 180), 60 + ((h >>> 16) % 180), big ? 120 : 40, big ? 68 : 60) });
  };

  // ---- OMDb
  const omdb = (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return preflight(route);
    const u = new URL(req.url());
    calls.push({ api: 'omdb', method: req.method(), query: u.search });
    bump('omdb');
    if (!u.searchParams.get('apikey')) return json(route, 401, { Response: 'False', Error: 'No API key provided.' });
    const i = u.searchParams.get('i');
    const t = u.searchParams.get('t');
    let e = null;
    if (i) e = CATALOG.entries.find(x => x.imdb_id === i) || { title: 'Unknown', year: 2020, type: 'movie', imdb_id: i };
    else if (t) e = search('multi', t, u.searchParams)[0];
    if (!e) return json(route, 200, { Response: 'False', Error: 'Movie not found!' });
    bump(i ? 'omdb:byId' : 'omdb:byTitle');
    return json(route, 200, {
      Title: e.title, Year: String(e.year), Rated: 'R', Runtime: '118 min', Genre: 'Drama', Director: 'N/A',
      Type: e.type === 'tv' ? 'series' : 'movie', imdbID: e.imdb_id, imdbRating: '7.9', imdbVotes: '412,345', Metascore: '80',
      Ratings: [{ Source: 'Internet Movie Database', Value: '7.9/10' }, { Source: 'Rotten Tomatoes', Value: '91%' }, { Source: 'Metacritic', Value: '80/100' }],
      Response: 'True',
    });
  };

  // ---- GitHub
  const github = async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return preflight(route);
    const u = new URL(req.url());
    const p = u.pathname.replace(/\/+$/, '');
    const auth = req.headers()['authorization'] || '';
    const token = auth.replace(/^(token|Bearer)\s+/i, '').trim();
    calls.push({ api: 'github', method: req.method(), path: p, hasAuth: !!token, t: Date.now() % 100000 });
    bump('gh:' + req.method() + ' ' + p.replace(/\/gists\/[^/]+/, '/gists/:id'));
    if (!token) { bump('gh:noauth'); return json(route, 401, { message: 'Requires authentication', documentation_url: 'https://docs.github.com/rest' }); }
    if (opts.badGhTokens && opts.badGhTokens.includes(token)) return json(route, 401, { message: 'Bad credentials' });
    gistStore.tokens.add(token);
    let body = null;
    try { body = req.postData() ? JSON.parse(req.postData()) : null; } catch (_) { return json(route, 400, { message: 'Problems parsing JSON' }); }
    let m;
    if (p === '/user') return json(route, 200, { login: 'tester', id: 1, name: 'Test User' });
    if ((m = p.match(/^\/repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/))) {
      const owner = decodeURIComponent(m[1]), repo = decodeURIComponent(m[2]);
      const fpath = m[3].split('/').map(decodeURIComponent).join('/');
      if (repoStore.tokens.size && !repoStore.tokens.has(token)) { repoStore.stats.notFound++; return json(route, 404, { message: 'Not Found' }); }
      const branch = req.method() === 'GET' ? (u.searchParams.get('ref') || 'main') : ((body && body.branch) || 'main');
      const key = repoStore.key(owner, repo, branch, fpath);
      if (req.method() === 'GET') {
        const f = repoStore.files.get(key);
        if (!f) { repoStore.stats.notFound++; return json(route, 404, { message: 'Not Found', documentation_url: 'https://docs.github.com/rest/repos/contents#get-repository-content' }); }
        const accept = req.headers()['accept'] || '';
        if (/application\/vnd\.github\.raw/.test(accept)) {
          repoStore.stats.rawGets++;
          return route.fulfill({ status: 200, contentType: 'application/vnd.github.raw; charset=utf-8', headers: corsHeaders(req), body: f.content });
        }
        repoStore.stats.gets++;
        return json(route, 200, repoFileJson(repoStore, owner, repo, fpath, f));
      }
      if (req.method() === 'PUT') {
        if (!body || typeof body.content !== 'string' || !body.message) return json(route, 422, { message: 'Invalid request.\n\n"content", "message" wasn\'t supplied.' });
        repoStore.stats.puts++;
        if (repoStore.onPut) { try { repoStore.onPut({ key, owner, repo, branch, path: fpath, body }); } catch (_) { /* test hook */ } }
        const cur = repoStore.files.get(key);
        if (cur && !body.sha) { repoStore.stats.missingSha++; return json(route, 422, { message: 'Invalid request.\n\n"sha" wasn\'t supplied.' }); }
        if (cur && body.sha !== cur.sha) { repoStore.stats.conflicts++; return json(route, 409, { message: `${fpath} does not match ${body.sha}` }); }
        if (!cur && body.sha) { repoStore.stats.conflicts++; return json(route, 422, { message: 'Invalid request.\n\n"sha" does not match.' }); }
        let text;
        try { text = Buffer.from(body.content, 'base64').toString('utf8'); } catch (_) { return json(route, 422, { message: 'content is not valid Base64' }); }
        const f = repoStore.write(key, text);
        if (!cur) repoStore.stats.created++;
        return json(route, cur ? 200 : 201, { content: repoFileJson(repoStore, owner, repo, fpath, f), commit: { sha: crypto.randomBytes(20).toString('hex'), message: body.message } });
      }
    }
    if (p === '/gists' && req.method() === 'GET') {
      const list = [...gistStore.gists.values()].filter(g => g.owner === token).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      return json(route, 200, list.map(g => gistJson(g, false)));
    }
    if (p === '/gists' && req.method() === 'POST') {
      if (!body || !body.files || !Object.keys(body.files).length) return json(route, 422, { message: 'Validation Failed', errors: [{ resource: 'Gist', code: 'missing_field', field: 'files' }] });
      const g = gistStore.create(body, token);
      return json(route, 201, gistJson(g, true));
    }
    if ((m = p.match(/^\/gists\/([^/]+)$/))) {
      const g = gistStore.gists.get(m[1]);
      if (!g || g.owner !== token) return json(route, 404, { message: 'Not Found' });
      if (req.method() === 'GET') return json(route, 200, gistJson(g, true));
      if (req.method() === 'PATCH') return json(route, 200, gistJson(gistStore.patch(m[1], body || {}), true));
      if (req.method() === 'DELETE') { gistStore.gists.delete(m[1]); return route.fulfill({ status: 204, headers: corsHeaders(req), body: '' }); }
    }
    bump('gh:unhandled');
    return json(route, 404, { message: 'Not Found (mock)' });
  };
  const gistRaw = (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return preflight(route);
    const parts = new URL(req.url()).pathname.split('/'); // /tester/{id}/raw/{ver}/{file}
    const g = gistStore.gists.get(parts[2]);
    const f = g && g.files[decodeURIComponent(parts[5] || '')];
    bump('gh:raw');
    if (!f) return route.fulfill({ status: 404, headers: corsHeaders(req), body: 'Not found' });
    return route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', headers: corsHeaders(req), body: f.content });
  };

  const ready = Promise.all([
    target.route('https://api.themoviedb.org/**', tmdb),
    target.route('https://image.tmdb.org/**', images),
    target.route(/^https?:\/\/(www\.)?omdbapi\.com\//, omdb),
    target.route('https://api.github.com/**', github),
    target.route('https://gist.githubusercontent.com/**', gistRaw),
  ]);

  return {
    ready, counts, calls, gistStore, repoStore,
    override(type, id, fields) { const k = type + ':' + id; overrides.set(k, Object.assign({}, overrides.get(k) || {}, fields)); },
    clearOverrides() { overrides.clear(); },
    count: (k) => counts[k] || 0,
    reset() { for (const k of Object.keys(counts)) delete counts[k]; calls.length = 0; },
  };
}

module.exports = { EXTRAS, installMocks, createGistStore, createRepoStore, CATALOG, SEED, providersFor, personFor, norm, search, HARD_DECOYS, solidPng, PROVIDERS };
