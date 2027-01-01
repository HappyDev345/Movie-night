'use strict';

// Append only. Never edit a migration that has shipped.
module.exports = [
  `
  CREATE TABLE guilds (
    guild_id          TEXT PRIMARY KEY,
    channel_id        TEXT NOT NULL,
    timezone          TEXT NOT NULL,
    organiser_role_id TEXT
  );

  CREATE TABLE events (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id          TEXT NOT NULL REFERENCES guilds(guild_id) ON DELETE CASCADE,
    name              TEXT NOT NULL,
    description       TEXT NOT NULL DEFAULT '',
    starts_at         INTEGER NOT NULL,
    closes_at         INTEGER NOT NULL,
    status            TEXT NOT NULL DEFAULT 'draft'
      CHECK (status IN ('draft','suggestions','voting','closed','announced','cancelled','archived')),
    -- remembers whether an archived night had been cancelled
    cancelled         INTEGER NOT NULL DEFAULT 0,
    created_by        TEXT NOT NULL,
    created_at        INTEGER NOT NULL
  );
  CREATE INDEX events_guild ON events(guild_id, status, starts_at);

  CREATE TABLE movies (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    title    TEXT NOT NULL,
    year     INTEGER,
    link     TEXT,
    UNIQUE (event_id, id)
  );
  CREATE INDEX movies_event ON movies(event_id);

  CREATE TABLE suggestions (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id  TEXT NOT NULL,
    title    TEXT NOT NULL,
    year     INTEGER,
    link     TEXT,
    status   TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected'))
  );
  CREATE INDEX suggestions_event ON suggestions(event_id, status);

  CREATE TABLE votes (
    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id  TEXT NOT NULL,
    movie_id INTEGER NOT NULL,
    PRIMARY KEY (event_id, user_id),
    FOREIGN KEY (event_id, movie_id) REFERENCES movies(event_id, id) ON DELETE CASCADE
  );

  -- One row per Discord message the bot keeps up to date (see publisher.js).
  CREATE TABLE messages (
    key             TEXT PRIMARY KEY,
    guild_id        TEXT NOT NULL REFERENCES guilds(guild_id) ON DELETE CASCADE,
    kind            TEXT NOT NULL CHECK (kind IN ('dashboard','card','result')),
    event_id        INTEGER REFERENCES events(id) ON DELETE CASCADE,
    channel_id      TEXT,
    message_id      TEXT,
    wanted          INTEGER NOT NULL DEFAULT 1,
    sent            INTEGER NOT NULL DEFAULT 0,
    sending         INTEGER NOT NULL DEFAULT 0,
    attempts        INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    last_error      TEXT
  );
  `,
  // 2: one active night per server, direct suggestions, message change detection.
  // Stored status 'draft' now means "suggestions closed" and 'archived' means "completed".
  `
  ALTER TABLE movies ADD COLUMN suggested_by TEXT;
  ALTER TABLE messages ADD COLUMN hash TEXT;
  ALTER TABLE messages ADD COLUMN published_at INTEGER NOT NULL DEFAULT 0;

  INSERT INTO movies (event_id, title, year, link, suggested_by)
    SELECT s.event_id, s.title, s.year, s.link, s.user_id FROM suggestions s
    JOIN events e ON e.id = s.event_id
    WHERE s.status = 'pending' AND e.status IN ('draft','suggestions','voting');
  DROP TABLE suggestions;

  UPDATE events SET status = 'cancelled', cancelled = 1
    WHERE status IN ('draft','suggestions','voting','closed','announced') AND id NOT IN
      (SELECT MAX(id) FROM events WHERE status IN ('draft','suggestions','voting','closed','announced') GROUP BY guild_id);
  CREATE UNIQUE INDEX events_one_active ON events(guild_id)
    WHERE status IN ('draft','suggestions','voting','closed','announced');

  DELETE FROM messages WHERE kind = 'card';
  `,
  // 3: fully automatic lifecycle. Tables with CHECK constraints are rebuilt;
  // migrate() turns foreign keys off meanwhile so nothing cascades.
  `
  ALTER TABLE guilds ADD COLUMN voice_channel_id TEXT;
  ALTER TABLE guilds ADD COLUMN duration_min INTEGER NOT NULL DEFAULT 150;
  ALTER TABLE guilds ADD COLUMN reminders TEXT NOT NULL DEFAULT '1440,60,10';
  ALTER TABLE guilds ADD COLUMN suggestion_limit INTEGER NOT NULL DEFAULT 3;
  ALTER TABLE guilds ADD COLUMN statuses INTEGER NOT NULL DEFAULT 1;

  CREATE TABLE events_new (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id           TEXT NOT NULL REFERENCES guilds(guild_id) ON DELETE CASCADE,
    name               TEXT NOT NULL,
    description        TEXT NOT NULL DEFAULT '',
    starts_at          INTEGER NOT NULL,
    duration_min       INTEGER NOT NULL DEFAULT 150,
    opens_at           INTEGER NOT NULL,
    closes_at          INTEGER NOT NULL,
    runoff_ends_at     INTEGER,
    status             TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN
      ('scheduled','collecting_suggestions','voting','runoff','winner_announced','completed','cancelled')),
    note               TEXT,
    winner_movie_id    INTEGER,
    decided_by         TEXT,
    reminders_from     INTEGER NOT NULL DEFAULT 0,
    seed_attempts      INTEGER NOT NULL DEFAULT 0,
    seed_next_at       INTEGER NOT NULL DEFAULT 0,
    seeded             INTEGER NOT NULL DEFAULT 0,
    discord_event_id   TEXT,
    discord_hash       TEXT,
    discord_attempts   INTEGER NOT NULL DEFAULT 0,
    discord_next_at    INTEGER NOT NULL DEFAULT 0,
    discord_error      TEXT,
    created_by         TEXT NOT NULL,
    created_at         INTEGER NOT NULL
  );
  INSERT INTO events_new (id, guild_id, name, description, starts_at, opens_at, closes_at, status,
      reminders_from, seeded, created_by, created_at)
    SELECT id, guild_id, name, description, starts_at,
      MIN(starts_at - 172800000, closes_at - 3600000), closes_at,
      CASE WHEN status IN ('draft','suggestions') THEN 'collecting_suggestions'
           WHEN status IN ('voting','closed') THEN 'voting'
           WHEN status = 'announced' THEN 'winner_announced'
           WHEN status = 'archived' AND cancelled = 0 THEN 'completed'
           ELSE 'cancelled' END,
      CAST(strftime('%s','now') AS INTEGER) * 1000, 1, created_by, created_at
    FROM events;
  DROP TABLE events;
  ALTER TABLE events_new RENAME TO events;
  CREATE INDEX events_guild ON events(guild_id, status, starts_at);
  CREATE UNIQUE INDEX events_one_active ON events(guild_id)
    WHERE status IN ('scheduled','collecting_suggestions','voting','runoff','winner_announced');

  ALTER TABLE movies ADD COLUMN source TEXT NOT NULL DEFAULT 'organiser';
  ALTER TABLE movies ADD COLUMN tmdb_id INTEGER;
  ALTER TABLE movies ADD COLUMN overview TEXT;
  ALTER TABLE movies ADD COLUMN poster_url TEXT;
  ALTER TABLE movies ADD COLUMN rating REAL;
  ALTER TABLE movies ADD COLUMN in_runoff INTEGER NOT NULL DEFAULT 0;
  UPDATE movies SET source = 'member' WHERE suggested_by IS NOT NULL;
  CREATE UNIQUE INDEX movies_tmdb ON movies(event_id, tmdb_id) WHERE tmdb_id IS NOT NULL;

  UPDATE events SET decided_by = 'vote', winner_movie_id =
    (SELECT m.id FROM movies m LEFT JOIN votes v ON v.movie_id = m.id WHERE m.event_id = events.id
      GROUP BY m.id ORDER BY COUNT(v.user_id) DESC, m.id LIMIT 1)
    WHERE status IN ('winner_announced','completed');

  CREATE TABLE runoff_votes (
    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id  TEXT NOT NULL,
    movie_id INTEGER NOT NULL,
    PRIMARY KEY (event_id, user_id),
    FOREIGN KEY (event_id, movie_id) REFERENCES movies(event_id, id) ON DELETE CASCADE
  );

  -- Audit trail of every tie and how it was settled.
  CREATE TABLE ties (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    round      TEXT NOT NULL,
    movie_ids  TEXT NOT NULL,
    winner_id  INTEGER,
    method     TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE tmdb_cache (key TEXT PRIMARY KEY, body TEXT NOT NULL, fetched_at INTEGER NOT NULL);

  CREATE TABLE messages_new (
    key             TEXT PRIMARY KEY,
    guild_id        TEXT NOT NULL REFERENCES guilds(guild_id) ON DELETE CASCADE,
    kind            TEXT NOT NULL,
    event_id        INTEGER REFERENCES events(id) ON DELETE CASCADE,
    channel_id      TEXT,
    message_id      TEXT,
    wanted          INTEGER NOT NULL DEFAULT 1,
    sent            INTEGER NOT NULL DEFAULT 0,
    sending         INTEGER NOT NULL DEFAULT 0,
    attempts        INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    last_error      TEXT,
    hash            TEXT,
    published_at    INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO messages_new SELECT key, guild_id, kind, event_id, channel_id, message_id, wanted, sent,
    sending, attempts, next_attempt_at, last_error, hash, published_at FROM messages;
  DROP TABLE messages;
  ALTER TABLE messages_new RENAME TO messages;
  `,
  // 4: a total suggestion limit, and restore the 48 hour deadline on nights that were given an earlier one.
  `
  ALTER TABLE guilds ADD COLUMN total_limit INTEGER NOT NULL DEFAULT 15;
  UPDATE events SET opens_at = starts_at - 172800000, closes_at = starts_at - 43200000
    WHERE status IN ('scheduled','collecting_suggestions') AND opens_at < starts_at - 172800000
      AND starts_at - 172800000 > CAST(strftime('%s','now') AS INTEGER) * 1000;
  `,
  // 5: how many movies the bot suggests for a new night.
  `ALTER TABLE guilds ADD COLUMN bot_picks INTEGER NOT NULL DEFAULT 5;`,
  // 6: sticky reminder, attendance, ratings, and memory of what was already recommended.
  `
  ALTER TABLE guilds ADD COLUMN sticky_channel_id TEXT;
  ALTER TABLE guilds ADD COLUMN sticky_enabled INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE guilds ADD COLUMN sticky_every INTEGER NOT NULL DEFAULT 5;
  ALTER TABLE guilds ADD COLUMN sticky_cooldown_min INTEGER NOT NULL DEFAULT 5;
  ALTER TABLE guilds ADD COLUMN rating_days INTEGER NOT NULL DEFAULT 7;
  ALTER TABLE events ADD COLUMN rating_until INTEGER;
  ALTER TABLE events ADD COLUMN recs_at INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE movies ADD COLUMN genres TEXT;

  CREATE TABLE stickies (
    guild_id   TEXT PRIMARY KEY REFERENCES guilds(guild_id) ON DELETE CASCADE,
    channel_id TEXT,
    message_id TEXT,
    hash       TEXT,
    counter    INTEGER NOT NULL DEFAULT 0,
    posted_at  INTEGER NOT NULL DEFAULT 0,
    retry_at   INTEGER NOT NULL DEFAULT 0,
    last_error TEXT
  );

  CREATE TABLE attendance (
    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id  TEXT NOT NULL,
    response TEXT NOT NULL CHECK (response IN ('going','maybe','no')),
    PRIMARY KEY (event_id, user_id)
  );

  CREATE TABLE ratings (
    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id  TEXT NOT NULL,
    stars    INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
    review   TEXT,
    PRIMARY KEY (event_id, user_id)
  );

  -- Every TMDB film a night has had, so removed ones aren't recommended again.
  CREATE TABLE offered (
    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    tmdb_id  INTEGER NOT NULL,
    PRIMARY KEY (event_id, tmdb_id)
  );
  INSERT OR IGNORE INTO offered SELECT event_id, tmdb_id FROM movies WHERE tmdb_id IS NOT NULL;
  `,
];
