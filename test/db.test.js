const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const Database = require("better-sqlite3");
const { createDatabase } = require("../src/db");

function createNight(db, overrides = {}) {
  return db.createNight({
    title: "Friday movie night",
    guildId: "guild-1",
    channelId: "channel-1",
    startsAt: Date.now() + 86_400_000,
    voteDeadline: Date.now() + 3_600_000,
    createdBy: "admin-1",
    createdAt: Date.now(),
    ...overrides,
  });
}

test("members can change a vote and results reflect the latest selection", () => {
  const db = createDatabase(":memory:");
  try {
    const night = createNight(db);
    const firstMovie = db.addMovie(night.id, "Arrival");
    const secondMovie = db.addMovie(night.id, "The Martian");
    db.setVotingOpen(night.id, true);

    assert.equal(db.isVotingOpen(db.getNight(night.id)), true);
    db.castVote(night.id, "member-1", firstMovie.id);
    db.castVote(night.id, "member-1", secondMovie.id);
    db.castVote(night.id, "member-2", secondMovie.id);

    assert.deepEqual(
      db.getResults(night.id).map(({ title, votes }) => ({ title, votes })),
      [{ title: "The Martian", votes: 2 }, { title: "Arrival", votes: 0 }],
    );
  } finally {
    db.close();
  }
});

test("duplicate movie options are rejected without replacing the original", () => {
  const db = createDatabase(":memory:");
  try {
    const night = createNight(db);
    db.addMovie(night.id, "Arrival");

    assert.throws(() => db.addMovie(night.id, "arrival"), /already an option/);
    assert.equal(db.listMovies(night.id).length, 1);
  } finally {
    db.close();
  }
});

test("voting closes at its deadline and removing a movie removes its votes", () => {
  const db = createDatabase(":memory:");
  try {
    const deadline = Date.now() + 60_000;
    const night = createNight(db, { voteDeadline: deadline });
    const movie = db.addMovie(night.id, "Arrival");
    db.setVotingOpen(night.id, true);
    db.castVote(night.id, "member-1", movie.id);

    assert.equal(db.closeExpiredVoting(deadline), 1);
    assert.equal(db.isVotingOpen(db.getNight(night.id), deadline), false);

    db.removeMovie(night.id, movie.id);
    assert.deepEqual(db.getResults(night.id), []);
  } finally {
    db.close();
  }
});

test("clearing a deleted countdown makes its event eligible for recreation", () => {
  const db = createDatabase(":memory:");
  try {
    const night = createNight(db);
    db.setCountdownMessage("countdown-1", "saved content", night.id);

    assert.equal(db.clearCountdownMessage("countdown-1"), 1);
    const updatedNight = db.getNight(night.id);
    assert.equal(updatedNight.countdown_message_id, null);
    assert.equal(updatedNight.countdown_content, null);
  } finally {
    db.close();
  }
});

test("existing SQLite files gain new columns without losing their events", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "movie-night-migration-"));
  const databasePath = path.join(directory, "legacy.sqlite");
  const legacyDb = new Database(databasePath);
  legacyDb.exec(`
    CREATE TABLE movie_nights (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      starts_at INTEGER NOT NULL,
      vote_deadline INTEGER NOT NULL,
      voting_open INTEGER NOT NULL DEFAULT 0,
      countdown_message_id TEXT,
      announced_at INTEGER,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE movies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      night_id INTEGER NOT NULL REFERENCES movie_nights(id) ON DELETE CASCADE,
      title TEXT NOT NULL COLLATE NOCASE,
      UNIQUE (night_id, title)
    );
    CREATE TABLE votes (
      night_id INTEGER NOT NULL REFERENCES movie_nights(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      movie_id INTEGER NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
      PRIMARY KEY (night_id, user_id)
    );
    INSERT INTO movie_nights
      (id, title, guild_id, channel_id, starts_at, vote_deadline, voting_open, countdown_message_id, created_by, created_at)
    VALUES (1, 'Existing event', 'guild-1', 'channel-1', 2000, 1000, 1, 'countdown-1', 'admin-1', 500);
    INSERT INTO movies (id, night_id, title) VALUES (7, 1, 'Arrival');
    INSERT INTO votes (night_id, user_id, movie_id) VALUES (1, 'member-1', 7);
  `);
  legacyDb.close();

  try {
    const db = createDatabase(databasePath);
    try {
      const event = db.getNight(1);
      assert.equal(event.title, "Existing event");
      assert.equal(event.voting_open, 1);
      assert.equal(event.countdown_message_id, "countdown-1");
      assert.equal(event.announcement_claimed_at, null);
      assert.equal(event.countdown_content, null);
      assert.deepEqual(db.listMovies(1).map((movie) => movie.title), ["Arrival"]);
      assert.equal(db.getResults(1)[0].votes, 1);
      assert.equal(db.createNight({
        title: "New event",
        guildId: "guild-1",
        channelId: "channel-1",
        startsAt: 4000,
        voteDeadline: 3000,
        createdBy: "admin-1",
        createdAt: 1000,
      }).title, "New event");
    } finally {
      db.close();
    }

    const reopenedDb = createDatabase(databasePath);
    try {
      assert.equal(reopenedDb.getNight(1).title, "Existing event");
      assert.equal(reopenedDb.getResults(1)[0].votes, 1);
    } finally {
      reopenedDb.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
