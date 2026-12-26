// Realistic / awkward titles, shaped the way the real TMDB API returns them.
const seasons = (y, counts, special) => (special ? [{ id: 1, season_number: 0, episode_count: special, name: 'Specials', air_date: `${y}-01-01` }] : [])
  .concat(counts.map((n, i) => ({ id: 100 + i, season_number: i + 1, episode_count: n, name: `Season ${i + 1}`, air_date: `${y + i}-03-01`, poster_path: null, overview: '' })));
const tvRaw = (y, counts, o = {}) => Object.assign({ seasons: seasons(y, counts, o.special), number_of_seasons: counts.length, number_of_episodes: counts.reduce((a, b) => a + b, 0),
  episode_run_time: [], last_episode_to_air: { runtime: o.rt || 47, air_date: `${y + counts.length - 1}-05-01`, season_number: counts.length, episode_number: counts[counts.length - 1] },
  next_episode_to_air: o.next || null, status: o.status || 'Ended', in_production: o.status === 'Returning Series' });
const noProv = { results: {} };
module.exports = function (make) {
  // unreleased movie, no poster/runtime/score/imdb/providers
  make('Galactic Dawn', 'movie', 2027, { popularity: 250, imdb_id: '', rawSummary: { poster_path: null, vote_average: 0, vote_count: 0, release_date: '2027-07-16' },
    raw: { runtime: 0, status: 'Post Production', imdb_id: null, tagline: '' }, rawSubs: { 'watch/providers': noProv, videos: { results: [] }, recommendations: { results: [] }, similar: { results: [] } } });
  // announced, no date at all
  make('Untitled Heist Sequel', 'movie', 2028, { popularity: 40, rawSummary: { poster_path: null, backdrop_path: null, release_date: '', overview: '', vote_average: 0 },
    raw: { runtime: null, status: 'Planned', imdb_id: null, genres: [] }, rawSubs: { credits: { cast: [], crew: [] }, 'watch/providers': noProv, videos: { results: [] }, recommendations: { results: [] }, similar: { results: [] } } });
  make('Dr. Strangelove or: How I Learned to Stop Worrying and Love the Bomb', 'movie', 1964, { popularity: 60 });
  make('<b>Tom & "Jerry"</b> <img src=x onerror="window.__xss=1">', 'movie', 2021, { popularity: 5 });
  make('千と千尋の神隠し', 'movie', 2001, { popularity: 90, rawSummary: { title: 'Spirited Away', original_title: '千と千尋の神隠し', original_language: 'ja' } });
  make('Amélie', 'movie', 2001, { popularity: 45, rawSummary: { original_title: "Le Fabuleux Destin d'Amélie Poulain" } });
  make('Little Women', 'movie', 2019, { popularity: 50 }); make('Little Women', 'movie', 1994, { popularity: 30 }); make('Little Women', 'movie', 1949, { popularity: 8 });
  make('Breaking Bad', 'tv', 2008, { popularity: 400, seasons: 5, raw: tvRaw(2008, [7, 13, 13, 13, 16], { special: 9 }) });
  make('The Long Runner', 'tv', 1989, { popularity: 120, seasons: 37, raw: tvRaw(1989, Array.from({ length: 37 }, (_, i) => 20 + (i % 5)), { status: 'Returning Series', rt: 22 }) });
  // currently airing: season 2 lists 10 episodes but only 4 have aired; next one is in 3 days
  make('Harbor Lights', 'tv', 2025, { popularity: 180, seasons: 2, raw: tvRaw(2025, [8, 10], { status: 'Returning Series', rt: 55, next: { air_date: '2026-12-29', season_number: 2, episode_number: 5, name: 'Low Tide' } }) });
  // announced series, nothing aired
  make('Tomorrowland Station', 'tv', 2027, { popularity: 70, seasons: 0, rawSummary: { poster_path: null, vote_average: 0, first_air_date: '' }, raw: Object.assign(tvRaw(2027, [], {}), { last_episode_to_air: null, number_of_seasons: 0, number_of_episodes: 0, status: 'In Production' }) });
  // miniseries, one season
  make('The Queen\'s Gambit', 'tv', 2020, { popularity: 88, seasons: 1, raw: tvRaw(2020, [7], { rt: 60 }) });
  make('Short Film', 'movie', 2015, { popularity: 6, raw: { runtime: 12 } });
};
