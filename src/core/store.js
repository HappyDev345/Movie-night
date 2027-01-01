'use strict';
const { randomInt } = require('node:crypto');
const { UserError } = require('./errors');
const { parseWhen, checkTimezone } = require('./time');
const { plan, runoffEnd, HOUR, MIN_NOTICE } = require('./schedule');

// Defaults and the allowed range for the per-server settings.
const RESPONSES = ['going', 'maybe', 'no'];
const DAY = 24 * HOUR;
const RECS_COOLDOWN = 30_000;
const LIMITS = { total: 15, perMember: 3, botPicks: 5, maxTotal: 100, maxPerMember: 10, maxBotPicks: 20 };
const VOTE_REFRESH = 5_000; // at most one card redraw per this long while votes arrive
const ACTIVE = ['scheduled', 'collecting_suggestions', 'voting', 'runoff', 'winner_announced'];
const SUGGESTING = ['scheduled', 'collecting_suggestions'];
const EDITABLE = [...SUGGESTING, 'voting', 'runoff'];
const ACTIVE_SQL = ACTIVE.map((s) => `'${s}'`).join(',');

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

/** "24h, 1h, 10m" (or plain minutes) → [1440, 60, 10] */
function parseReminders(text) {
  if (/^\s*(none|off)\s*$/i.test(text)) return [];
  const minutes = String(text).split(',').map((part) => {
    const match = part.trim().match(/^(\d{1,5})\s*(m|h|d)?$/i);
    const value = match && Number(match[1]) * { m: 1, h: 60, d: 1440 }[(match[2] ?? 'm').toLowerCase()];
    if (!value || value > 14 * 1440) throw new UserError('Reminders look like `24h, 1h, 10m` (or `none`).');
    return value;
  });
  if (minutes.length > 5) throw new UserError('Use at most 5 reminders.');
  return [...new Set(minutes)].sort((a, b) => b - a);
}

function createStore(db, { now = () => Date.now(), random = randomInt } = {}) {
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const tx = (fn) => db.transaction(fn).immediate();

  // ---- message outbox ----
  const keyFor = (guildId, kind, eventId) => (kind === 'dashboard' ? `dashboard:${guildId}` : `${kind}:${eventId}`);
  function touch(guildId, kind, eventId = null, key = keyFor(guildId, kind, eventId)) {
    run(`INSERT INTO messages (key, guild_id, kind, event_id) VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET wanted = wanted + 1, attempts = 0, next_attempt_at = 0`,
    key, guildId, kind, eventId);
  }
  const message = (key) => get('SELECT * FROM messages WHERE key = ?', key);

  /** Marks the card (and any announcement) as out of date. */
  function changed(row) {
    touch(row.guild_id, 'dashboard');
    if (message(`result:${row.id}`)) touch(row.guild_id, 'result', row.id);
  }

  function touchSoon(guildId, key = `dashboard:${guildId}`) {
    run(`UPDATE messages SET wanted = wanted + 1, next_attempt_at = MAX(next_attempt_at, published_at + ?)
         WHERE key = ?`, VOTE_REFRESH, key);
  }

  // ---- lookups ----
  const guild = (guildId) => get('SELECT * FROM guilds WHERE guild_id = ?', guildId);
  const byId = (eventId) => get('SELECT * FROM events WHERE id = ?', eventId);

  function event(guildId, eventId) {
    const row = get('SELECT * FROM events WHERE id = ? AND guild_id = ?', eventId, guildId);
    if (!row) throw new UserError('That movie night no longer exists.');
    return row;
  }

  function inState(row, states, text) {
    if (!states.includes(row.status)) throw new UserError(text);
    return row;
  }

  const activeEvent = (guildId) => get(`SELECT * FROM events WHERE guild_id = ? AND status IN (${ACTIVE_SQL})`, guildId);
  const movies = (eventId) => all('SELECT * FROM movies WHERE event_id = ? ORDER BY id', eventId);

  const totalLimit = (eventId) => guild(byId(eventId).guild_id).total_limit;

  /** One check for every way a movie gets added: TMDB, members and organisers. */
  function assertRoom(eventId) {
    const limit = totalLimit(eventId);
    const count = movies(eventId).length;
    if (count >= limit) {
      throw new UserError(`The suggestion limit has been reached: ${count} of ${limit} movies are on the list.`);
    }
  }

  function movie(eventId, movieId) {
    const row = get('SELECT * FROM movies WHERE id = ? AND event_id = ?', movieId, eventId);
    if (!row) throw new UserError('That movie is no longer an option.');
    return row;
  }

  function findDuplicate(eventId, item, exceptId = 0) {
    const key = titleKey(item.title);
    // Two TMDB films are the same only if their ids match; titles are for hand-typed entries.
    return movies(eventId).find((m) => m.id !== exceptId && (item.tmdbId && m.tmdb_id ? m.tmdb_id === item.tmdbId
      : titleKey(m.title) === key && (!m.year || !item.year || m.year === item.year)));
  }

  function insertMovie(eventId, item, source, userId = null) {
    if (findDuplicate(eventId, item)) throw new UserError(`“${item.title}” has already been suggested for this movie night.`);
    assertRoom(eventId);
    run(`INSERT INTO movies (event_id, title, year, link, source, suggested_by, tmdb_id, overview, poster_url, rating, genres)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, eventId, item.title, item.year ?? null, item.link ?? null, source,
    userId, item.tmdbId ?? null, item.overview ?? null, item.posterUrl ?? null, item.rating ?? null, item.genres ?? null);
    if (item.tmdbId) run('INSERT OR IGNORE INTO offered (event_id, tmdb_id) VALUES (?, ?)', eventId, item.tmdbId);
  }

  /** Vote totals for the main round or the runoff. */
  function results(eventId, round = 'main') {
    const table = round === 'runoff' ? 'runoff_votes' : 'votes';
    const rows = all(`SELECT m.*, COUNT(v.user_id) AS votes FROM movies m
      LEFT JOIN ${table} v ON v.movie_id = m.id AND v.event_id = m.event_id
      WHERE m.event_id = ? ${round === 'runoff' ? 'AND m.in_runoff = 1' : ''}
      GROUP BY m.id ORDER BY votes DESC, m.id`, eventId);
    const total = rows.reduce((sum, row) => sum + row.votes, 0);
    const top = rows.length ? rows[0].votes : 0;
    return {
      total,
      round,
      rows: rows.map((row) => ({ ...row, percent: total ? Math.round((row.votes / total) * 100) : 0 })),
      leaders: rows.filter((row) => row.votes === top), // everyone, if nobody voted
    };
  }
  const roundOf = (row) => (row.status === 'runoff' || get('SELECT 1 FROM movies WHERE event_id = ? AND in_runoff = 1', row.id)
    ? 'runoff' : 'main');

  // ---- transitions ----
  function setState(row, fields) {
    const names = Object.keys(fields);
    run(`UPDATE events SET ${names.map((n) => `${n} = ?`).join(', ')} WHERE id = ?`, ...names.map((n) => fields[n]), row.id);
    changed(row);
  }

  /** Turns an already posted message into a "this no longer applies" note, so a new one can be posted. */
  function retract(row, kind) {
    const old = message(`${kind}:${row.id}`);
    if (!old) return;
    if (!old.message_id && !old.sending) return void run('DELETE FROM messages WHERE key = ?', old.key);
    const key = `retracted:${row.id}:${kind}:${now()}`;
    run(`UPDATE messages SET key = ?, kind = 'retracted', hash = NULL, wanted = wanted + 1, attempts = 0,
         next_attempt_at = 0 WHERE key = ?`, key, old.key);
  }

  /** Marking a night completed opens ratings, once, if it has actually happened. */
  function finish(row) {
    const days = guild(row.guild_id).rating_days;
    const until = row.starts_at + days * DAY;
    const rate = days > 0 && row.winner_movie_id && now() >= row.starts_at && now() < until;
    setState(row, { status: 'completed', rating_until: rate ? until : null });
    if (rate) touch(row.guild_id, 'rating', row.id);
  }

  function ratingSummary(eventId) {
    const { n, average } = get('SELECT COUNT(*) AS n, AVG(stars) AS average FROM ratings WHERE event_id = ?', eventId);
    return { count: n, average: n ? Math.round(average * 10) / 10 : null };
  }

  function attendanceCounts(eventId) {
    const counts = { going: 0, maybe: 0, no: 0 };
    for (const r of all('SELECT response, COUNT(*) AS n FROM attendance WHERE event_id = ? GROUP BY response', eventId)) {
      counts[r.response] = r.n;
    }
    return counts;
  }

  /** Is this member allowed to change the suggestion list right now? */
  function suggesting(guildId, eventId) {
    const row = inState(event(guildId, eventId), SUGGESTING, 'Suggestions are closed.');
    if (row.opens_at <= now()) throw new UserError('Suggestions are closed.');
    return row;
  }

  function ownMovie(row, userId, movieId) {
    const target = movie(row.id, movieId);
    if (target.suggested_by !== userId) throw new UserError('You can only change your own suggestions.');
    return target;
  }

  function declare(row, movieId, method) {
    setState(row, { status: 'winner_announced', winner_movie_id: movieId, decided_by: method });
    touch(row.guild_id, 'result', row.id);
  }

  function recordTie(row, round, ids, winnerId, method) {
    run('INSERT INTO ties (event_id, round, movie_ids, winner_id, method, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      row.id, round, JSON.stringify(ids), winnerId, method, now());
  }

  function cancel(row, note) {
    setState(row, { status: 'cancelled', note });
    run("DELETE FROM messages WHERE event_id = ? AND kind = 'moved' AND message_id IS NULL", row.id);
    // Anything not yet posted must not go out. Anything already posted is rewritten.
    run("DELETE FROM messages WHERE event_id = ? AND message_id IS NULL AND sending = 0", row.id);
    for (const post of all('SELECT key, kind FROM messages WHERE event_id = ?', row.id)) {
      touch(row.guild_id, post.kind, row.id, post.key);
    }
    touch(row.guild_id, 'cancelled', row.id);
  }

  /** Ends the current round: a winner, a runoff, or (for a tied runoff) a random pick. */
  function closeRound(row) {
    const round = row.status === 'runoff' ? 'runoff' : 'main';
    const { leaders } = results(row.id, round);
    const ids = leaders.map((m) => m.id);
    if (!ids.length) return cancel(row, 'There were no movies left to choose from.');
    if (ids.length === 1) return declare(row, ids[0], round === 'runoff' ? 'runoff' : 'vote');
    if (round === 'main' && now() < row.starts_at) {
      recordTie(row, round, ids, null, 'runoff');
      for (const id of ids) run('UPDATE movies SET in_runoff = 1 WHERE id = ?', id);
      setState(row, { status: 'runoff', runoff_ends_at: runoffEnd(row.starts_at, now()) });
      return touch(row.guild_id, 'runoff', row.id);
    }
    const winner = ids[random(ids.length)];
    recordTie(row, round, ids, winner, 'random');
    return declare(row, winner, 'random');
  }

  function startVoting(row) {
    let closesAt = row.closes_at;
    // Opening late (the bot was off): still give people a chance.
    if (closesAt <= now()) closesAt = now() + Math.min(HOUR, Math.max(60_000, Math.round((row.starts_at - now()) / 2)));
    setState(row, { status: 'voting', opens_at: now(), closes_at: closesAt });
    touch(row.guild_id, 'voting', row.id);
  }

  /** One due transition for an event. Returns true if something moved. */
  function step(row) {
    const t = now();
    // Suggestions close at the deadline, however many movies there are.
    if (row.status === 'collecting_suggestions' && t >= row.opens_at) {
      const list = movies(row.id);
      if (!list.length) cancel(row, 'Nobody suggested a movie in time.');
      else if (list.length === 1) declare(row, list[0].id, 'only');
      else if (t < row.starts_at) startVoting(row);
      else declare(row, list[random(list.length)].id, 'random'); // offline until after the start
      return true;
    }
    if (row.status === 'voting' && t >= row.closes_at) { closeRound(row); return true; }
    if (row.status === 'runoff' && t >= row.runoff_ends_at) { closeRound(row); return true; }
    if (row.status === 'winner_announced' && t >= row.starts_at + row.duration_min * 60_000) {
      finish(row);
      return true;
    }
    return false;
  }

  /** Queues the reminder that has just come due, once per start time. */
  function queueReminders(row) {
    const t = now();
    if (!ACTIVE.includes(row.status) || row.status === 'scheduled' || t >= row.starts_at) return;
    const due = JSON.parse(`[${guild(row.guild_id).reminders}]`).filter((m) => row.starts_at - m * 60_000 <= t);
    due.sort((a, b) => a - b).forEach((minutes, index) => {
      const key = `reminder:${row.id}:${minutes}:${row.starts_at / 60_000}`;
      if (message(key)) return;
      touch(row.guild_id, 'reminder', row.id, key);
      // Only the latest is worth sending, and none that were already past when scheduled.
      if (index > 0 || row.starts_at - minutes * 60_000 < row.reminders_from) {
        run('UPDATE messages SET sent = wanted WHERE key = ?', key);
      }
    });
  }

  function timing(input, zone) {
    const date = clean(input.date);
    const time = clean(input.time);
    if (!date || !time) throw new UserError('Enter both a date and a start time.');
    const startsAt = parseWhen(`${date} ${time}`, zone, now(), 'Start');
    if (startsAt <= now()) throw new UserError('That time is in the past.');
    if (startsAt - now() < MIN_NOTICE) throw new UserError('Please give at least 1 hour’s notice.');
    if (startsAt - now() > 365 * 24 * HOUR) throw new UserError('That is more than a year away.');
    return startsAt;
  }

  /** With sticky on, the card can live in a busier channel than the announcements. */
  const cardChannel = (settings) => (settings.sticky_enabled && settings.sticky_channel_id) || settings.channel_id;

  return {
    cardChannel,
    /** Asks for the card to be posted afresh at the bottom of its channel. */
    repostCard(guildId) {
      return run(`UPDATE messages SET hash = 'repost', wanted = wanted + 1,
        next_attempt_at = CASE WHEN attempts = 0 THEN 0 ELSE next_attempt_at END
        WHERE key = ? AND message_id IS NOT NULL`, `dashboard:${guildId}`).changes > 0;
    },

    db, now, guild, event, byId, totalLimit, ratingSummary, attendanceCounts, touchSoon, movies, movie, results, roundOf, changed, touch, activeEvent, findDuplicate,

    currentEvent(guildId) {
      return activeEvent(guildId) ?? get('SELECT * FROM events WHERE guild_id = ? ORDER BY id DESC LIMIT 1', guildId);
    },
    pastEvents(guildId) {
      return all("SELECT * FROM events WHERE guild_id = ? AND status = 'completed' ORDER BY starts_at DESC, id DESC", guildId);
    },

    /** Only the settings passed are changed. */
    configureGuild(guildId, input) {
      return tx(() => {
        const old = guild(guildId);
        const pick = (value, column, fallback) => (value !== undefined && value !== null ? value : old?.[column] ?? fallback);
        const zone = checkTimezone(pick(input.timezone, 'timezone', 'UTC'));
        const duration = pick(input.durationMin, 'duration_min', 150);
        const limit = pick(input.suggestionLimit, 'suggestion_limit', LIMITS.perMember);
        const total = pick(input.totalLimit, 'total_limit', LIMITS.total);
        if (!(total >= 2 && total <= LIMITS.maxTotal)) throw new UserError(`The total limit must be 2 to ${LIMITS.maxTotal}.`);
        if (!(duration >= 30 && duration <= 720)) throw new UserError('Duration must be 30 to 720 minutes.');
        if (!(limit >= 1 && limit <= LIMITS.maxPerMember)) {
          throw new UserError(`The per-member limit must be 1 to ${LIMITS.maxPerMember}.`);
        }
        const reminders = input.reminders == null ? old?.reminders ?? '1440,60,10' : parseReminders(input.reminders).join(',');
        const picks = pick(input.botPicks, 'bot_picks', LIMITS.botPicks);
        if (!(picks >= 0 && picks <= LIMITS.maxBotPicks)) throw new UserError(`I can suggest 0 to ${LIMITS.maxBotPicks} movies.`);
        const role = input.organiserRoleId === undefined ? old?.organiser_role_id ?? null : input.organiserRoleId;
        run(`INSERT INTO guilds (guild_id, channel_id, timezone, organiser_role_id, voice_channel_id, duration_min,
               reminders, suggestion_limit, statuses) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(guild_id) DO UPDATE SET channel_id = excluded.channel_id, timezone = excluded.timezone,
               organiser_role_id = excluded.organiser_role_id, voice_channel_id = excluded.voice_channel_id,
               duration_min = excluded.duration_min, reminders = excluded.reminders,
               suggestion_limit = excluded.suggestion_limit, statuses = excluded.statuses`,
        guildId, pick(input.channelId, 'channel_id'), zone, role, pick(input.voiceChannelId, 'voice_channel_id', null),
        duration, reminders, limit, Number(pick(input.statuses, 'statuses', 1)));
        run('UPDATE guilds SET total_limit = ?, bot_picks = ? WHERE guild_id = ?', total, picks, guildId);
        const every = pick(input.stickyEvery, 'sticky_every', 5);
        const cooldown = pick(input.stickyCooldown, 'sticky_cooldown_min', 5);
        const ratingDays = pick(input.ratingDays, 'rating_days', 7);
        if (!(every >= 2 && every <= 100)) throw new UserError('The sticky message count must be 2 to 100.');
        if (!(cooldown >= 1 && cooldown <= 1440)) throw new UserError('The sticky cooldown must be 1 to 1440 minutes.');
        if (!(ratingDays >= 0 && ratingDays <= 30)) throw new UserError('The rating period must be 0 to 30 days.');
        run(`UPDATE guilds SET sticky_enabled = ?, sticky_channel_id = ?, sticky_every = ?, sticky_cooldown_min = ?,
             rating_days = ? WHERE guild_id = ?`, Number(pick(input.stickyEnabled, 'sticky_enabled', 0)),
        pick(input.stickyChannelId, 'sticky_channel_id', null), every, cooldown, ratingDays, guildId);
        // A newly chosen voice channel applies to the active night.
        run(`UPDATE events SET discord_hash = NULL, discord_next_at = 0, discord_attempts = 0
             WHERE guild_id = ? AND status IN (${ACTIVE_SQL})`, guildId);
        touch(guildId, 'dashboard');
        return guild(guildId);
      });
    },

    createEvent(guildId, userId, input) {
      return tx(() => {
        const settings = guild(guildId);
        if (!settings) throw new UserError('Run `/movie-night-setup` first.');
        if (activeEvent(guildId)) throw new UserError('A movie night is already active. Cancel it or wait for it to finish.');
        const startsAt = timing(input, settings.timezone);
        const { opensAt, closesAt } = plan(startsAt, now());
        const { lastInsertRowid } = run(`INSERT INTO events (guild_id, name, starts_at, duration_min, opens_at,
          closes_at, reminders_from, created_by, created_at) VALUES (?, 'Movie Night', ?, ?, ?, ?, ?, ?, ?)`,
        guildId, startsAt, settings.duration_min, opensAt, closesAt, now(), userId, now());
        const row = byId(lastInsertRowid);
        changed(row);
        // A new night gets a fresh card at the bottom of the channel.
        run("UPDATE messages SET hash = 'repost' WHERE key = ? AND message_id IS NOT NULL", `dashboard:${guildId}`);
        return row;
      });
    },

    editEvent(guildId, eventId, input) {
      return tx(() => {
        const row = inState(event(guildId, eventId), ACTIVE, 'This movie night can no longer be edited.');
        const name = clean(input.name) || 'Movie Night';
        if (name.length > 60) throw new UserError('Names can be at most 60 characters.');
        const zone = guild(guildId).timezone;
        const typed = clean(input.date) && clean(input.time) && parseWhen(`${input.date} ${input.time}`, zone, now(), 'Start');
        const fields = { name };
        if (typed !== row.starts_at) {
          const startsAt = timing(input, zone);
          const next = plan(startsAt, now());
          Object.assign(fields, { starts_at: startsAt, reminders_from: now() });
          if (SUGGESTING.includes(row.status)) Object.assign(fields, { opens_at: next.opensAt, closes_at: next.closesAt });
          if (row.status === 'voting') fields.closes_at = next.closesAt;
        }
        setState(row, fields);
        if (fields.starts_at) {
          run("DELETE FROM messages WHERE event_id = ? AND kind = 'reminder' AND message_id IS NULL AND sending = 0", row.id);
          run("DELETE FROM messages WHERE event_id = ? AND kind = 'moved' AND message_id IS NULL AND sending = 0", row.id);
          touch(guildId, 'moved', row.id, `moved:${row.id}:${now()}`);
        }
        return byId(row.id);
      });
    },

    /** TMDB picks arrive (or don't): suggestions open either way. */
    seed(eventId, picks, note = null, wanted = true) {
      return tx(() => {
        const row = byId(eventId);
        if (!row || !SUGGESTING.includes(row.status)) return;
        for (const pick of picks) {
          try { insertMovie(row.id, pick, 'tmdb'); } catch (error) { if (!(error instanceof UserError)) throw error; }
        }
        const failed = wanted && !picks.length;
        setState(row, {
          status: 'collecting_suggestions',
          note: failed ? note : null,
          seeded: Number(!failed || row.seed_attempts >= 2),
          seed_attempts: row.seed_attempts + 1,
          seed_next_at: now() + 5 * 60_000,
        });
      });
    },

    needingPicks: () => all(`SELECT * FROM events WHERE seeded = 0 AND seed_next_at <= ? AND (status = 'scheduled'
      OR (status = 'collecting_suggestions' AND opens_at > ?))`, now(), now()),

    /** TMDB ids from this server's last few nights. */
    recentTmdbIds: (guildId) => new Set(all(`SELECT tmdb_id FROM movies WHERE tmdb_id IS NOT NULL AND event_id IN
      (SELECT id FROM events WHERE guild_id = ? ORDER BY id DESC LIMIT 6)`, guildId).map((r) => r.tmdb_id)),

    openVoting(guildId, eventId) {
      return tx(() => {
        const row = inState(event(guildId, eventId), SUGGESTING, 'Voting can’t be opened right now.');
        if (movies(row.id).length < 2) throw new UserError('At least 2 movies are needed to vote.');
        startVoting(row);
      });
    },

    closeVoting(guildId, eventId) {
      return tx(() => closeRound(inState(event(guildId, eventId), ['voting', 'runoff'], 'Voting is not open.')));
    },

    cancelEvent(guildId, eventId) {
      return tx(() => cancel(inState(event(guildId, eventId), ACTIVE, 'This movie night can no longer be cancelled.'), null));
    },

    completeEvent(guildId, eventId) {
      return tx(() => finish(inState(event(guildId, eventId), ['winner_announced'],
        'Only a night with a winner can be completed.')));
    },

    extendSuggestions(guildId, eventId, text) {
      return tx(() => {
        const row = inState(event(guildId, eventId), SUGGESTING, 'Suggestions can only be extended while they are open.');
        const opensAt = parseWhen(text, guild(guildId).timezone, now(), 'Suggestions close');
        if (opensAt <= now() || opensAt <= row.opens_at) throw new UserError('Pick a time later than the current deadline.');
        if (opensAt >= row.starts_at) throw new UserError('Suggestions must close before the movie starts.');
        const closesAt = row.closes_at > opensAt ? row.closes_at : opensAt + Math.round((row.starts_at - opensAt) / 2);
        setState(row, { opens_at: opensAt, closes_at: closesAt });
      });
    },

    extendVoting(guildId, eventId, text) {
      return tx(() => {
        const row = inState(event(guildId, eventId), ['voting', 'runoff'], 'Voting is not open.');
        const column = row.status === 'runoff' ? 'runoff_ends_at' : 'closes_at';
        const end = parseWhen(text, guild(guildId).timezone, now(), 'Voting closes');
        if (row[column] <= now()) throw new UserError('Voting has just closed.');
        if (end <= row[column]) throw new UserError('Pick a time later than the current deadline.');
        if (end > row.starts_at) throw new UserError('Voting must close before the movie starts.');
        setState(row, { [column]: end });
      });
    },

    reopenVoting(guildId, eventId, text) {
      return tx(() => {
        const row = inState(event(guildId, eventId), ['winner_announced'], 'Voting can only be reopened after a winner.');
        const end = parseWhen(text, guild(guildId).timezone, now(), 'Voting closes');
        if (end <= now() || end > row.starts_at) {
          throw new UserError('Voting must close in the future, and before the movie starts.');
        }
        if (movies(row.id).length < 2) throw new UserError('At least 2 movies are needed to vote.');
        ['result', 'runoff', 'voting'].forEach((kind) => retract(row, kind));
        run('DELETE FROM runoff_votes WHERE event_id = ?', row.id);
        run('UPDATE movies SET in_runoff = 0 WHERE event_id = ?', row.id);
        setState(row, { status: 'voting', closes_at: end, runoff_ends_at: null, winner_movie_id: null, decided_by: null });
        touch(guildId, 'voting', row.id);
      });
    },

    // ---- members ----
    mySuggestions(eventId, userId) {
      return all('SELECT * FROM movies WHERE event_id = ? AND suggested_by = ? ORDER BY id', eventId, userId);
    },

    removeOwn(guildId, eventId, userId, movieId) {
      return tx(() => {
        const row = suggesting(guildId, eventId);
        const target = ownMovie(row, userId, movieId);
        run('DELETE FROM movies WHERE id = ?', target.id);
        changed(row);
        return target;
      });
    },

    checkOwn: (guildId, eventId, userId, movieId) => ownMovie(suggesting(guildId, eventId), userId, movieId),

    /** Swaps one of your own in a single step, so your place can't be taken in between. */
    replaceOwn(guildId, eventId, userId, movieId, item) {
      return tx(() => {
        const row = suggesting(guildId, eventId);
        const target = ownMovie(row, userId, movieId);
        run('DELETE FROM movies WHERE id = ?', target.id);
        insertMovie(row.id, item, 'member', userId); // throwing here restores the old one
        changed(row);
        return item;
      });
    },

    /** Choosing your current answer again removes it. */
    rsvp(guildId, eventId, userId, response) {
      return tx(() => {
        const row = inState(event(guildId, eventId), ACTIVE, 'Attendance is closed for this night.');
        if (row.starts_at <= now()) throw new UserError('Movie night has already started.');
        if (!RESPONSES.includes(response)) throw new UserError('Unknown response.');
        const old = get('SELECT response FROM attendance WHERE event_id = ? AND user_id = ?', row.id, userId)?.response;
        if (old === response) run('DELETE FROM attendance WHERE event_id = ? AND user_id = ?', row.id, userId);
        else {
          run(`INSERT INTO attendance (event_id, user_id, response) VALUES (?, ?, ?)
               ON CONFLICT(event_id, user_id) DO UPDATE SET response = excluded.response`, row.id, userId, response);
        }
        touchSoon(guildId);
        return old === response ? null : response;
      });
    },

    attendees: (eventId) => all('SELECT * FROM attendance WHERE event_id = ? ORDER BY rowid', eventId),

    canRate(guildId, eventId) {
      const row = inState(event(guildId, eventId), ['completed'], 'Ratings open after the movie night.');
      if (!(row.rating_until > now())) throw new UserError('Ratings for this night are closed.');
      return row;
    },

    rate(guildId, eventId, userId, stars) {
      return tx(() => {
        const row = this.canRate(guildId, eventId);
        if (![1, 2, 3, 4, 5].includes(stars)) throw new UserError('Ratings are 1 to 5 stars.');
        run(`INSERT INTO ratings (event_id, user_id, stars) VALUES (?, ?, ?)
             ON CONFLICT(event_id, user_id) DO UPDATE SET stars = excluded.stars`, row.id, userId, stars);
        touchSoon(guildId, `rating:${row.id}`);
      });
    },

    review(guildId, eventId, userId, text) {
      return tx(() => {
        const row = this.canRate(guildId, eventId);
        const done = run('UPDATE ratings SET review = ? WHERE event_id = ? AND user_id = ?',
          clean(text).slice(0, 300) || null, row.id, userId);
        if (!done.changes) throw new UserError('Give a star rating first.');
      });
    },

    myRating: (eventId, userId) => get('SELECT * FROM ratings WHERE event_id = ? AND user_id = ?', eventId, userId),
    reviews: (eventId) => all('SELECT stars, review FROM ratings WHERE event_id = ? AND review IS NOT NULL ORDER BY random()', eventId),

    // ---- recommendations ----
    /** Reserves a request for more TMDB films: how many, and which to leave out. */
    startRecommendations(guildId, eventId) {
      return tx(() => {
        const row = suggesting(guildId, eventId);
        assertRoom(row.id);
        if (now() - row.recs_at < RECS_COOLDOWN) throw new UserError('Please wait a moment before asking again.');
        run('UPDATE events SET recs_at = ? WHERE id = ?', now(), row.id);
        const settings = guild(guildId);
        const never = new Set(all('SELECT tmdb_id FROM offered WHERE event_id = ?', row.id).map((r) => r.tmdb_id));
        return { count: Math.min(settings.bot_picks || 5, settings.total_limit - movies(row.id).length), never };
      });
    },

    addRecommendations(guildId, eventId, picks) {
      return tx(() => {
        const row = suggesting(guildId, eventId);
        const added = [];
        for (const item of picks) {
          try { insertMovie(row.id, item, 'tmdb'); added.push(item.title); } catch (error) {
            if (!(error instanceof UserError)) throw error;
          }
        }
        if (added.length) changed(row);
        return added;
      });
    },

    // ---- history ----
    nightSummary(row) {
      const main = results(row.id);
      return { winner: movies(row.id).find((m) => m.id === row.winner_movie_id), votes: main.total, ...ratingSummary(row.id) };
    },

    stats(guildId) {
      const done = "e.guild_id = ? AND e.status = 'completed'";
      const genres = {};
      for (const r of all(`SELECT m.genres FROM events e JOIN movies m ON m.id = e.winner_movie_id
        WHERE ${done} AND m.genres IS NOT NULL`, guildId)) {
        for (const g of r.genres.split(', ')) genres[g] = (genres[g] ?? 0) + 1;
      }
      const suggested = {};
      for (const m of all(`SELECT m.title, m.year, m.tmdb_id FROM movies m JOIN events e ON e.id = m.event_id
        WHERE e.guild_id = ? AND e.status != 'cancelled' AND m.source != 'tmdb'`, guildId)) {
        const key = m.tmdb_id ?? `${titleKey(m.title)}:${m.year}`;
        suggested[key] = { title: m.title, count: (suggested[key]?.count ?? 0) + 1 };
      }
      return {
        nights: get(`SELECT COUNT(*) AS n FROM events e WHERE ${done}`, guildId).n,
        votes: ['votes', 'runoff_votes'].reduce((sum, table) => sum + get(`SELECT COUNT(*) AS n FROM ${table} v
          JOIN events e ON e.id = v.event_id WHERE e.guild_id = ? AND e.status != 'cancelled'`, guildId).n, 0),
        genres: Object.entries(genres).sort((a, b) => b[1] - a[1]).slice(0, 3),
        suggested: Object.values(suggested).filter((s) => s.count > 1).sort((a, b) => b.count - a.count).slice(0, 5),
        rated: all(`SELECT m.title, m.year, ROUND(AVG(r.stars), 1) AS average, COUNT(*) AS count FROM events e
          JOIN ratings r ON r.event_id = e.id JOIN movies m ON m.id = e.winner_movie_id WHERE ${done}
          GROUP BY e.id ORDER BY AVG(r.stars) DESC, COUNT(*) DESC LIMIT 5`, guildId),
      };
    },

    /** Restores a deleted announcement, or retries one Discord refused. */
    repostResult(guildId, eventId) {
      return tx(() => {
        const row = inState(event(guildId, eventId), ['winner_announced', 'completed'], 'There is no announcement yet.');
        run('UPDATE messages SET sent = 0, hash = NULL WHERE key = ?', `result:${row.id}`);
        touch(guildId, 'result', row.id);
      });
    },

    addMovies(guildId, eventId, text) {
      return tx(() => {
        const row = inState(event(guildId, eventId), SUGGESTING.concat('voting'), 'Movies can’t be added any more.');
        const lines = String(text).split('\n').filter((line) => line.trim());
        if (!lines.length) throw new UserError('Type at least one movie title.');
        const added = [];
        const skipped = [];
        for (const line of lines) {
          try {
            const item = parseMovieLine(line);
            insertMovie(row.id, item, 'organiser');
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
        if (findDuplicate(row.id, item, Number(movieId))) throw new UserError(`“${item.title}” is already on the list.`);
        run('UPDATE movies SET title = ?, year = ?, link = ? WHERE id = ?', item.title, item.year, item.link, movieId);
        changed(row);
      });
    },

    removeMovie(guildId, eventId, movieId) {
      return tx(() => {
        const row = inState(event(guildId, eventId), EDITABLE, 'Movies can’t be changed any more.');
        const target = movie(row.id, movieId);
        const inPlay = row.status === 'runoff' ? results(row.id, 'runoff').rows.length : movies(row.id).length;
        if (['voting', 'runoff'].includes(row.status) && (row.status === 'voting' || target.in_runoff) && inPlay <= 2) {
          throw new UserError('Voting needs at least 2 movies.');
        }
        run('DELETE FROM movies WHERE id = ?', movieId);
        changed(row);
      });
    },

    /** How many more this member may suggest, checking that suggestions are open. */
    checkCanSuggest(guildId, eventId, userId) {
      const row = inState(event(guildId, eventId), SUGGESTING, 'Suggestions are closed.');
      if (row.opens_at <= now()) throw new UserError('Suggestions are closed.');
      assertRoom(row.id);
      const limit = guild(guildId).suggestion_limit;
      const mine = movies(row.id).filter((m) => m.suggested_by === userId).length;
      if (mine >= limit) throw new UserError(`You can suggest up to ${limit} movies per night.`);
      return Math.min(limit - mine, guild(guildId).total_limit - movies(row.id).length);
    },

    suggest(guildId, eventId, userId, item) {
      return tx(() => {
        this.checkCanSuggest(guildId, eventId, userId);
        insertMovie(eventId, item, 'member', userId);
        changed(event(guildId, eventId));
        return item;
      });
    },

    vote(guildId, eventId, userId, movieId) {
      return tx(() => {
        const row = inState(event(guildId, eventId), ['voting', 'runoff'], 'Voting is not open for this movie night.');
        const runoff = row.status === 'runoff';
        if ((runoff ? row.runoff_ends_at : row.closes_at) <= now()) throw new UserError('Voting has just closed.');
        const choice = movie(row.id, movieId);
        if (runoff && !choice.in_runoff) throw new UserError('That movie isn’t part of the tie-breaker.');
        const table = runoff ? 'runoff_votes' : 'votes';
        const previous = get(`SELECT movie_id FROM ${table} WHERE event_id = ? AND user_id = ?`, row.id, userId);
        run(`INSERT INTO ${table} (event_id, user_id, movie_id) VALUES (?, ?, ?)
             ON CONFLICT(event_id, user_id) DO UPDATE SET movie_id = excluded.movie_id`, row.id, userId, choice.id);
        if (previous?.movie_id !== choice.id) touchSoon(guildId);
        return { movie: choice, changed: Boolean(previous) };
      });
    },

    myVote(row, userId) {
      const table = row.status === 'runoff' ? 'runoff_votes' : 'votes';
      return get(`SELECT movie_id FROM ${table} WHERE event_id = ? AND user_id = ?`, row.id, userId)?.movie_id;
    },

    /** Time-based transitions and reminders. Safe to run as often as you like. */
    tick() {
      tx(() => {
        for (const { id } of all(`SELECT id FROM events WHERE status IN (${ACTIVE_SQL})`)) {
          for (let i = 0; i < 4 && step(byId(id)); i += 1);
          queueReminders(byId(id));
        }
        // Take the buttons off rating posts whose period has ended.
        for (const row of all('SELECT * FROM events WHERE rating_until <= ?', now())) {
          run('UPDATE events SET rating_until = NULL WHERE id = ?', row.id);
          touch(row.guild_id, 'rating', row.id);
        }
      });
    },
  };
}

module.exports = {
  createStore, parseMovie, parseMovieLine, parseReminders, titleKey, LIMITS, EDITABLE, ACTIVE, SUGGESTING,
};
