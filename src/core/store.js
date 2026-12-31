'use strict';
const { UserError } = require('./errors');
const { parseWhen, checkTimezone } = require('./time');

const LIMITS = { movies: 100, suggestionsPerMember: 3 };
const COMPLETE_AFTER = 12 * 3600_000; // after the movie starts
const VOTE_REFRESH = 5_000; // at most one card redraw per this long while votes arrive
const ACTIVE = ['draft', 'suggestions', 'voting', 'closed', 'announced'];
const EDITABLE = ['draft', 'suggestions', 'voting'];

const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

/** "Arrival (2016) https://…" → { title, year, link } */
function parseMovie({ title, year, link }) {
  const name = clean(title);
  if (!name) throw new UserError('A movie needs a title.');
  if (name.length > 90) throw new UserError('Movie titles can be at most 90 characters.');
  const yearText = clean(year);
  const number = yearText ? Number(yearText) : null;
  if (number !== null && !(Number.isInteger(number) && number >= 1888 && number <= 2100)) {
    throw new UserError('The year should be four digits, such as 2016.');
  }
  let url = clean(link) || null;
  if (url) {
    let parsed;
    try { parsed = new URL(url); } catch { /* handled below */ }
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.href.length > 200) {
      throw new UserError('Links must start with http:// or https:// and be under 200 characters.');
    }
    url = parsed.href;
  }
  return { title: name, year: number, link: url };
}

function parseMovieLine(line) {
  let title = line.trim();
  const link = title.match(/\s*(https?:\/\/\S+)\s*$/i)?.[1];
  if (link) title = title.slice(0, title.lastIndexOf(link)).replace(/[\s|–-]+$/, '');
  const year = title.match(/\s*\((\d{4})\)\s*$/)?.[1];
  if (year) title = title.slice(0, title.lastIndexOf('('));
  return parseMovie({ title, year, link });
}

/** Ignores case, accents, punctuation and a leading article, to catch obvious repeats. */
function titleKey(title) {
  const key = title.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, ' and ')
    .replace(/^\s*(the|a|an)\s+/, '').replace(/[^\p{L}\p{N}]+/gu, '');
  return key || title.toLowerCase();
}

function createStore(db, { now = () => Date.now() } = {}) {
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const tx = (fn) => db.transaction(fn).immediate();

  // ---- message outbox ----
  function touch(guildId, kind, eventId = null) {
    const key = kind === 'dashboard' ? `dashboard:${guildId}` : `${kind}:${eventId}`;
    run(`INSERT INTO messages (key, guild_id, kind, event_id) VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET wanted = wanted + 1, attempts = 0, next_attempt_at = 0`,
    key, guildId, kind, eventId);
  }
  const hasMessage = (key) => Boolean(get('SELECT 1 FROM messages WHERE key = ?', key));

  /** Marks the card (and any announcement) as out of date. */
  function changed(event) {
    touch(event.guild_id, 'dashboard');
    if (hasMessage(`result:${event.id}`)) touch(event.guild_id, 'result', event.id);
  }

  /** For votes: redraw the card soon, batching whatever arrives in the meantime. */
  function touchSoon(guildId) {
    run(`UPDATE messages SET wanted = wanted + 1, next_attempt_at = MAX(next_attempt_at, published_at + ?)
         WHERE key = ?`, VOTE_REFRESH, `dashboard:${guildId}`);
  }

  // ---- lookups ----
  const guild = (guildId) => get('SELECT * FROM guilds WHERE guild_id = ?', guildId);

  function event(guildId, eventId) {
    const row = get('SELECT * FROM events WHERE id = ? AND guild_id = ?', eventId, guildId);
    if (!row) throw new UserError('That movie night no longer exists.');
    return row;
  }

  function inState(row, states, message) {
    if (!states.includes(row.status)) throw new UserError(message);
    return row;
  }

  const movies = (eventId) => all('SELECT * FROM movies WHERE event_id = ? ORDER BY id', eventId);

  function movie(eventId, movieId) {
    const row = get('SELECT * FROM movies WHERE id = ? AND event_id = ?', movieId, eventId);
    if (!row) throw new UserError('That movie is no longer an option.');
    return row;
  }

  function assertNewTitle(eventId, item, exceptId = 0) {
    const key = titleKey(item.title);
    const same = movies(eventId).some((m) => m.id !== exceptId && titleKey(m.title) === key
      && (!m.year || !item.year || m.year === item.year));
    if (same) throw new UserError(`“${item.title}” is already on the list.`);
  }

  function insertMovie(eventId, item, suggestedBy = null) {
    assertNewTitle(eventId, item);
    if (movies(eventId).length >= LIMITS.movies) {
      throw new UserError(`A movie night can have at most ${LIMITS.movies} movies.`);
    }
    run('INSERT INTO movies (event_id, title, year, link, suggested_by) VALUES (?, ?, ?, ?, ?)',
      eventId, item.title, item.year, item.link, suggestedBy);
  }

  function eventFields(input, zone, existing) {
    const name = clean(input.name);
    if (!name) throw new UserError('Give the movie night a name.');
    if (name.length > 80) throw new UserError('Names can be at most 80 characters.');
    const description = String(input.description ?? '').trim().slice(0, 500);
    const startsAt = parseWhen(input.starts, zone, now(), 'Movie time');
    const locked = existing && !EDITABLE.includes(existing.status);
    let closesAt = existing?.closes_at;
    if (!locked) {
      closesAt = clean(input.closes)
        ? parseWhen(input.closes, zone, now(), 'Voting closes')
        : startsAt - 2 * 3600_000;
      if (closesAt <= now()) {
        throw new UserError(clean(input.closes)
          ? 'Voting must close in the future.'
          : 'Voting closes 2 hours before the movie by default, which has passed. Enter a closing time.');
      }
      if (closesAt > startsAt) throw new UserError('Voting must close before the movie starts.');
    } else {
      if (clean(input.closes) && parseWhen(input.closes, zone, now(), 'Voting closes') !== closesAt) {
        throw new UserError('Voting has closed. Use **Reopen voting** to set a new deadline.');
      }
      if (closesAt > startsAt) throw new UserError('The movie can’t start before voting closed.');
    }
    // Forms only hold whole minutes, so an unchanged time must not count as "in the past".
    if (startsAt <= now() && startsAt !== existing?.starts_at) {
      throw new UserError('The movie time must be in the future.');
    }
    return { name, description, startsAt, closesAt };
  }

  function results(eventId) {
    const rows = all(`SELECT m.*, COUNT(v.user_id) AS votes FROM movies m
      LEFT JOIN votes v ON v.movie_id = m.id AND v.event_id = m.event_id
      WHERE m.event_id = ? GROUP BY m.id ORDER BY votes DESC, m.id`, eventId);
    const total = rows.reduce((sum, row) => sum + row.votes, 0);
    const top = total ? rows[0].votes : 0;
    return {
      total,
      rows: rows.map((row) => ({ ...row, percent: total ? Math.round((row.votes / total) * 100) : 0 })),
      winners: rows.filter((row) => top && row.votes === top),
    };
  }

  function closeVoting(row) {
    const done = run("UPDATE events SET status = 'closed' WHERE id = ? AND status = 'voting'", row.id);
    if (!done.changes) return false;
    changed(row);
    return true;
  }

  function complete(row) {
    run("UPDATE events SET status = 'archived' WHERE id = ?", row.id);
    changed(row);
  }

  const activeEvent = (guildId) => get(`SELECT * FROM events WHERE guild_id = ? AND status IN
    ('draft','suggestions','voting','closed','announced')`, guildId);

  /** A simple transition, checked and applied atomically. */
  function move(guildId, eventId, from, to, message) {
    return tx(() => {
      const row = inState(event(guildId, eventId), from, message);
      run('UPDATE events SET status = ? WHERE id = ?', to, row.id);
      changed(row);
    });
  }

  return {
    db,
    now,
    guild,
    event,
    movies,
    movie,
    results,
    changed,
    touch,

    configureGuild(guildId, { channelId, timezone, organiserRoleId }) {
      const zone = checkTimezone(timezone);
      return tx(() => {
        run(`INSERT INTO guilds (guild_id, channel_id, timezone, organiser_role_id) VALUES (?, ?, ?, ?)
             ON CONFLICT(guild_id) DO UPDATE SET channel_id = excluded.channel_id,
               timezone = excluded.timezone, organiser_role_id = excluded.organiser_role_id`,
        guildId, channelId, zone, organiserRoleId ?? null);
        touch(guildId, 'dashboard');
        return guild(guildId);
      });
    },

    activeEvent,

    /** What the card shows: the active night, else the latest one. */
    currentEvent(guildId) {
      return activeEvent(guildId) ?? get('SELECT * FROM events WHERE guild_id = ? ORDER BY id DESC LIMIT 1', guildId);
    },

    pastEvents(guildId) {
      return all(`SELECT * FROM events WHERE guild_id = ? AND status = 'archived' AND cancelled = 0
        ORDER BY starts_at DESC, id DESC`, guildId);
    },

    createEvent(guildId, userId, input) {
      return tx(() => {
        const settings = guild(guildId);
        if (!settings) throw new UserError('Run `/movie-night` to set the bot up first.');
        const active = activeEvent(guildId);
        if (active && active.status !== 'announced') {
          throw new UserError(`“${active.name}” is still active. Announce or cancel it first.`);
        }
        const f = eventFields(input, settings.timezone);
        if (active) complete(active); // the announced night makes way for the next one
        const { lastInsertRowid } = run(`INSERT INTO events
          (guild_id, name, description, starts_at, closes_at, created_by, created_at, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'suggestions')`,
        guildId, f.name, f.description, f.startsAt, f.closesAt, userId, now());
        const row = event(guildId, lastInsertRowid);
        changed(row);
        return row;
      });
    },

    editEvent(guildId, eventId, input) {
      return tx(() => {
        const row = inState(event(guildId, eventId), [...EDITABLE, 'closed', 'announced'],
          'This movie night can no longer be edited.');
        const f = eventFields(input, guild(guildId).timezone, row);
        run('UPDATE events SET name = ?, description = ?, starts_at = ?, closes_at = ? WHERE id = ?',
          f.name, f.description, f.startsAt, f.closesAt, row.id);
        changed(row);
        return event(guildId, eventId);
      });
    },

    openSuggestions(guildId, eventId) {
      if (event(guildId, eventId).closes_at <= now()) {
        throw new UserError('The voting deadline has passed. Edit the details first.');
      }
      move(guildId, eventId, ['draft'], 'suggestions', 'Suggestions can’t be opened right now.');
    },

    closeSuggestions(guildId, eventId) {
      move(guildId, eventId, ['suggestions'], 'draft', 'Suggestions are not open.');
    },

    openVoting(guildId, eventId) {
      return tx(() => {
        const row = inState(event(guildId, eventId), ['draft', 'suggestions'], 'Voting can’t be opened right now.');
        if (row.closes_at <= now()) throw new UserError('The voting deadline has passed. Edit the details first.');
        if (movies(row.id).length < 2) throw new UserError('Add at least 2 movies before opening voting.');
        run("UPDATE events SET status = 'voting' WHERE id = ?", row.id);
        changed(row);
      });
    },

    reopenVoting(guildId, eventId, closes) {
      return tx(() => {
        const row = inState(event(guildId, eventId), ['closed'], 'Only closed voting can be reopened.');
        if (hasMessage(`result:${row.id}`)) throw new UserError('The announcement is already being posted.');
        const closesAt = parseWhen(closes, guild(guildId).timezone, now(), 'Voting closes');
        if (closesAt <= now()) throw new UserError('Voting must close in the future.');
        if (closesAt > row.starts_at) throw new UserError('Voting must close before the movie starts.');
        run("UPDATE events SET status = 'voting', closes_at = ? WHERE id = ?", closesAt, row.id);
        changed(row);
      });
    },

    closeVoting(guildId, eventId) {
      return tx(() => {
        if (!closeVoting(event(guildId, eventId))) throw new UserError('Voting is not open.');
      });
    },

    /** Queues the public announcement, once. */
    announce(guildId, eventId) {
      return tx(() => {
        const row = inState(event(guildId, eventId), ['closed'], 'Results can only be announced once, after voting closes.');
        if (hasMessage(`result:${row.id}`)) throw new UserError('The announcement is already being posted.');
        touch(guildId, 'result', row.id);
        touch(guildId, 'dashboard');
      });
    },

    announcementPending: (eventId) => hasMessage(`result:${eventId}`),

    cancelEvent(guildId, eventId) {
      return tx(() => {
        const row = inState(event(guildId, eventId), [...EDITABLE, 'closed'],
          'This movie night can no longer be cancelled.');
        run("UPDATE events SET status = 'cancelled', cancelled = 1 WHERE id = ?", row.id);
        // An announcement that was never posted must not go out.
        run('DELETE FROM messages WHERE key = ? AND message_id IS NULL AND sending = 0', `result:${row.id}`);
        changed(row);
      });
    },

    completeEvent(guildId, eventId) {
      return tx(() => complete(inState(event(guildId, eventId), ['announced'],
        'Only an announced night can be marked completed.')));
    },

    /** Called by the publisher once the result message is really in Discord. */
    markAnnounced(eventId) {
      const row = get('SELECT * FROM events WHERE id = ?', eventId);
      if (row?.status !== 'closed') return;
      run("UPDATE events SET status = 'announced' WHERE id = ?", eventId);
      touch(row.guild_id, 'dashboard');
    },

    /** Retries a pending announcement, or restores a deleted one. */
    repostResult(guildId, eventId) {
      return tx(() => {
        const row = inState(event(guildId, eventId), ['closed', 'announced'], 'There is no announcement to send.');
        if (!hasMessage(`result:${row.id}`)) throw new UserError('The results haven’t been announced yet.');
        // sending stays set, so an uncertain earlier send is searched for first.
        run('UPDATE messages SET sent = 0, hash = NULL, attempts = 0, next_attempt_at = 0 WHERE key = ?', `result:${row.id}`);
        touch(guildId, 'result', row.id);
      });
    },

    addMovies(guildId, eventId, text) {
      return tx(() => {
        const row = inState(event(guildId, eventId), EDITABLE, 'Movies can’t be changed any more.');
        const lines = String(text).split('\n').filter((line) => line.trim());
        if (!lines.length) throw new UserError('Type at least one movie title.');
        const added = [];
        const skipped = [];
        for (const line of lines) {
          try {
            const item = parseMovieLine(line);
            insertMovie(row.id, item);
            added.push(item.title);
          } catch (error) {
            if (!(error instanceof UserError)) throw error;
            skipped.push(error.message);
          }
        }
        if (added.length) changed(row);
        return { added, skipped };
      });
    },

    editMovie(guildId, eventId, movieId, input) {
      return tx(() => {
        const row = inState(event(guildId, eventId), EDITABLE, 'Movies can’t be changed any more.');
        movie(row.id, movieId);
        const item = parseMovie(input);
        assertNewTitle(row.id, item, Number(movieId));
        run('UPDATE movies SET title = ?, year = ?, link = ? WHERE id = ?', item.title, item.year, item.link, movieId);
        changed(row);
      });
    },

    removeMovie(guildId, eventId, movieId) {
      return tx(() => {
        const row = inState(event(guildId, eventId), EDITABLE, 'Movies can’t be changed any more.');
        movie(row.id, movieId);
        if (row.status === 'voting' && movies(row.id).length <= 2) {
          throw new UserError('Voting needs at least 2 movies. Add another before removing this one.');
        }
        run('DELETE FROM movies WHERE id = ?', movieId);
        changed(row);
      });
    },

    suggest(guildId, eventId, userId, input) {
      return tx(() => {
        const row = inState(event(guildId, eventId), ['suggestions'], 'Suggestions are closed.');
        if (row.closes_at <= now()) throw new UserError('Suggestions are closed.');
        const item = parseMovie(input);
        const mine = movies(row.id).filter((m) => m.suggested_by === userId).length;
        if (mine >= LIMITS.suggestionsPerMember) {
          throw new UserError(`You can suggest up to ${LIMITS.suggestionsPerMember} movies per night.`);
        }
        insertMovie(row.id, item, userId);
        changed(row);
        return item;
      });
    },

    vote(guildId, eventId, userId, movieId) {
      return tx(() => {
        const row = inState(event(guildId, eventId), ['voting'], 'Voting is not open for this movie night.');
        if (row.closes_at <= now()) throw new UserError('Voting has just closed.');
        const choice = movie(row.id, movieId);
        const previous = get('SELECT movie_id FROM votes WHERE event_id = ? AND user_id = ?', row.id, userId);
        run(`INSERT INTO votes (event_id, user_id, movie_id) VALUES (?, ?, ?)
             ON CONFLICT(event_id, user_id) DO UPDATE SET movie_id = excluded.movie_id`, row.id, userId, choice.id);
        if (previous?.movie_id !== choice.id) touchSoon(guildId);
        return { movie: choice, changed: Boolean(previous) };
      });
    },

    myVote(eventId, userId) {
      return get('SELECT movie_id FROM votes WHERE event_id = ? AND user_id = ?', eventId, userId)?.movie_id;
    },

    voterCount(eventId) {
      return get('SELECT COUNT(*) AS n FROM votes WHERE event_id = ?', eventId).n;
    },

    /** Time-based transitions. Safe to run as often as you like. */
    tick() {
      tx(() => {
        all("SELECT * FROM events WHERE status = 'voting' AND closes_at <= ?", now()).forEach(closeVoting);
        all("SELECT * FROM events WHERE status = 'announced' AND starts_at <= ?", now() - COMPLETE_AFTER).forEach(complete);
      });
    },
  };
}

module.exports = { createStore, parseMovie, parseMovieLine, titleKey, LIMITS, EDITABLE, ACTIVE };
