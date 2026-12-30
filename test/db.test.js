const assert = require("node:assert/strict");
const { test } = require("node:test");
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
