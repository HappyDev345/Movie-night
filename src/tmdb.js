'use strict';
const { UserError } = require('./core/errors');

const API = 'https://api.themoviedb.org/3';
const HOUR = 3600_000;
const ATTRIBUTION = 'This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.';

/**
 * A small TMDB client. `token` may be the long "API Read Access Token" or the
 * short v3 API key. Responses are cached in SQLite; stale copies cover outages.
 */
function createTmdb({ token, db, now = () => Date.now(), fetch = globalThis.fetch, random = Math.random, wait }) {
  const sleep = wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const bearer = Boolean(token && token.length > 40);

  async function request(path, params = {}, ttl = 6 * HOUR) {
    if (!token) throw new Error('No TMDB token is configured.');
    const query = new URLSearchParams(params);
    const key = `${path}?${query}`;
    const cached = db.prepare('SELECT body, fetched_at FROM tmdb_cache WHERE key = ?').get(key);
    if (cached && now() - cached.fetched_at < ttl) return JSON.parse(cached.body);
    if (!bearer) query.set('api_key', token);
    try {
      for (let attempt = 0; ; attempt += 1) {
        const response = await fetch(`${API}${path}?${query}`, {
          headers: { accept: 'application/json', ...(bearer ? { authorization: `Bearer ${token}` } : {}) },
          signal: AbortSignal.timeout(8000),
        });
        if (response.status === 429 && attempt === 0) {
          await sleep(Math.min(5, Number(response.headers.get('retry-after')) || 1) * 1000);
          continue;
        }
        if (!response.ok) throw new Error(`TMDB answered ${response.status}`);
        const body = await response.json();
        db.prepare('INSERT OR REPLACE INTO tmdb_cache (key, body, fetched_at) VALUES (?, ?, ?)')
          .run(key, JSON.stringify(body), now());
        // TMDB's terms limit how long its data may be cached.
        db.prepare('DELETE FROM tmdb_cache WHERE fetched_at < ?').run(now() - 30 * 24 * HOUR);
        return body;
      }
    } catch (error) {
      if (cached) return JSON.parse(cached.body);
      throw error;
    }
  }

  async function posterBase() {
    try {
      const { images } = await request('/configuration', {}, 7 * 24 * HOUR);
      const size = images.poster_sizes.includes('w342') ? 'w342' : images.poster_sizes.at(-1);
      return `${images.secure_base_url}${size}`;
    } catch {
      return null; // movies simply have no poster
    }
  }

  const toMovie = (m, base) => ({
    tmdbId: m.id,
    title: String(m.title).slice(0, 90),
    year: Number(m.release_date?.slice(0, 4)) || null,
    overview: String(m.overview ?? '').slice(0, 600),
    rating: m.vote_count ? Math.round(m.vote_average * 10) / 10 : null,
    link: `https://www.themoviedb.org/movie/${m.id}`,
    posterUrl: base && m.poster_path ? `${base}${m.poster_path}` : null,
  });

  /** Adds genre names; list results only carry ids. Genres are left off if this fails. */
  async function toMovies(list) {
    const base = await posterBase();
    let names = new Map();
    try {
      names = new Map((await request('/genre/movie/list', {}, 7 * 24 * HOUR)).genres.map((g) => [g.id, g.name]));
    } catch { /* not essential */ }
    return list.map((m) => ({
      ...toMovie(m, base),
      genres: (m.genres?.map((g) => g.name) ?? m.genre_ids?.map((id) => names.get(id)) ?? []).filter(Boolean).join(', ') || null,
    }));
  }

  const shuffle = (list) => {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };

  return {
    enabled: Boolean(token),

    /**
     * A varied handful: trending, popular and well-loved films, different genres first.
     * `exclude` is avoided where possible, `never` always. Filters narrow the search.
     */
    async picks(exclude = new Set(), count = 5, { never = new Set(), genre, decade, runtime } = {}) {
      const page = 1 + Math.floor(random() * 5);
      const discover = { sort_by: 'vote_average.desc', include_adult: 'false', page: String(page) };
      const filtered = genre || decade || runtime;
      const narrow = {
        ...(genre ? { with_genres: String(genre) } : {}),
        ...(decade ? { 'primary_release_date.gte': `${decade}-01-01`, 'primary_release_date.lte': `${decade + 9}-12-31` } : {}),
        ...(runtime ? { 'with_runtime.lte': String(runtime) } : {}),
      };
      const sources = await Promise.allSettled(filtered ? [
        request('/discover/movie', { ...discover, ...narrow, page: '1', 'vote_count.gte': '500' }, 24 * HOUR),
        request('/discover/movie', { ...discover, ...narrow, sort_by: 'popularity.desc', 'vote_count.gte': '100' }, 24 * HOUR),
      ] : [
        request('/trending/movie/week'),
        request('/movie/popular'),
        request('/discover/movie', { ...discover, 'vote_count.gte': '3000' }, 24 * HOUR),
      ]);
      const today = new Date(now()).toISOString().slice(0, 10);
      if (sources.every((s) => s.status === 'rejected')) throw new Error('TMDB could not be reached.');
      const pools = sources.map((s) => shuffle((s.value?.results ?? []).filter((m) => !m.adult && m.title && !never.has(m.id)
        && m.overview && m.poster_path && m.release_date && m.release_date <= today)));
      // Nothing left is a normal answer when asking for more; not for a first batch.
      if (!never.size && !filtered && !pools.some((pool) => pool.length)) throw new Error('TMDB returned nothing usable.');

      const chosen = new Map();
      const genres = new Set();
      // Strict pass first, then allow repeated genres, then recently offered films.
      for (const [freshOnly, newGenre] of [[true, true], [true, false], [false, false]]) {
        for (let i = 0; chosen.size < count && i < 20; i += 1) {
          for (const pool of pools) {
            const m = pool[i];
            if (!m || chosen.size >= count || chosen.has(m.id)) continue;
            if (freshOnly && exclude.has(m.id)) continue;
            if (newGenre && genres.has(m.genre_ids?.[0])) continue;
            chosen.set(m.id, m);
            genres.add(m.genre_ids?.[0]);
          }
        }
      }
      return toMovies([...chosen.values()]);
    },

    async genres() {
      return (await request('/genre/movie/list', {}, 7 * 24 * HOUR)).genres.slice(0, 24);
    },

    async search(title, year) {
      const body = await request('/search/movie', {
        query: title, include_adult: 'false', ...(year ? { year: String(year) } : {}),
      }, HOUR);
      return toMovies(body.results.filter((m) => !m.adult && m.title).slice(0, 5));
    },

    async movie(id) {
      const m = await request(`/movie/${Number(id)}`, {}, 24 * HOUR);
      if (m.adult) throw new UserError('Adult titles can’t be suggested.');
      return (await toMovies([m]))[0];
    },
  };
}

/** The movie id from a themoviedb.org link, or null. */
const tmdbIdFrom = (link) => Number(String(link ?? '').match(/themoviedb\.org\/movie\/(\d+)/i)?.[1]) || null;

module.exports = { createTmdb, tmdbIdFrom, ATTRIBUTION };
