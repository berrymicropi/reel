/* Reel — built-in configuration, filled in at deploy time so the app works with zero setup on every device.
 * Values typed in Settings (advanced) override these. Leave a value empty to disable that feature by default.
 *   tmdbKey  TMDB v3 API key or v4 read token (search, posters, details, trailers, streaming info)
 *   omdbKey  OMDb key (IMDb / Rotten Tomatoes / Metacritic scores)
 *   region   watch-provider region (ISO 3166-1, e.g. 'US')
 *   sync     library sync through a private GitHub repo (Contents API). With owner + repo + token set,
 *            sync is on automatically on every device. token = fine-grained PAT limited to that one repo,
 *            permission "Contents: read and write".
 */
window.REEL_CONFIG = {
  tmdbKey: 'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiIwMDA1Y2E0ODgyMjZiMTU3YTVjNDM1OTIwOGNlNzIwZSIsIm5iZiI6MTc5NzgzMDU3Mi45NzcsInN1YiI6IjZiMjhiN2FjNjI2OGU2NWI4YWM5NDNhNyIsInNjb3BlcyI6WyJhcGlfcmVhZCJdLCJ2ZXJzaW9uIjoxfQ.Ax5h4LIb8KZWZrSH5_4aie9FAObdYTK6YgjS3c1X4CI',
  omdbKey: '12d89ab1',
  region: 'US',
  sync: {
    provider: 'github-repo',
    owner: 'berrymicropi',
    repo: 'reel-data',
    path: 'reel-library.json',
    branch: 'main',
    token: '' // never committed: each device gets it once from a private setup link (#connect=...)
  }
};
