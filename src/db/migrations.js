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
];
