const Database = require("better-sqlite3");

function createDatabase(databasePath) {
  const db = new Database(databasePath);
  db.pragma("foreign_keys = ON");
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS movie_nights (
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

    CREATE TABLE IF NOT EXISTS movies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      night_id INTEGER NOT NULL REFERENCES movie_nights(id) ON DELETE CASCADE,
      title TEXT NOT NULL COLLATE NOCASE,
      UNIQUE (night_id, title)
    );

    CREATE TABLE IF NOT EXISTS votes (
      night_id INTEGER NOT NULL REFERENCES movie_nights(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      movie_id INTEGER NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
      PRIMARY KEY (night_id, user_id)
    );
  `);

  const statements = {
    createNight: db.prepare(`
      INSERT INTO movie_nights
        (title, guild_id, channel_id, starts_at, vote_deadline, created_by, created_at)
      VALUES
        (@title, @guildId, @channelId, @startsAt, @voteDeadline, @createdBy, @createdAt)
    `),
    getNight: db.prepare("SELECT * FROM movie_nights WHERE id = ?"),
    deleteNight: db.prepare("DELETE FROM movie_nights WHERE id = ?"),
    listNights: db.prepare("SELECT * FROM movie_nights ORDER BY starts_at"),
    setCountdownMessage: db.prepare(
      "UPDATE movie_nights SET countdown_message_id = ? WHERE id = ?",
    ),
    addMovie: db.prepare("INSERT INTO movies (night_id, title) VALUES (?, ?)"),
    getMovie: db.prepare("SELECT * FROM movies WHERE id = ? AND night_id = ?"),
    listMovies: db.prepare("SELECT * FROM movies WHERE night_id = ? ORDER BY id"),
    removeMovie: db.prepare("DELETE FROM movies WHERE id = ? AND night_id = ?"),
    setVotingOpen: db.prepare("UPDATE movie_nights SET voting_open = ? WHERE id = ?"),
    closeExpiredVoting: db.prepare(`
      UPDATE movie_nights SET voting_open = 0
      WHERE voting_open = 1 AND vote_deadline <= ?
    `),
    castVote: db.prepare(`
      INSERT INTO votes (night_id, user_id, movie_id) VALUES (?, ?, ?)
      ON CONFLICT (night_id, user_id) DO UPDATE SET movie_id = excluded.movie_id
    `),
    getVote: db.prepare("SELECT movie_id FROM votes WHERE night_id = ? AND user_id = ?"),
    getResults: db.prepare(`
      SELECT movies.id, movies.title, COUNT(votes.user_id) AS votes
      FROM movies
      LEFT JOIN votes ON votes.movie_id = movies.id AND votes.night_id = movies.night_id
      WHERE movies.night_id = ?
      GROUP BY movies.id
      ORDER BY votes DESC, movies.id
    `),
    markAnnounced: db.prepare(
      "UPDATE movie_nights SET announced_at = ? WHERE id = ? AND announced_at IS NULL",
    ),
  };

  return {
    close: () => db.close(),
    createNight: (night) => {
      const result = statements.createNight.run(night);
      return statements.getNight.get(result.lastInsertRowid);
    },
    getNight: (id) => statements.getNight.get(id),
    deleteNight: (id) => statements.deleteNight.run(id),
    listNights: () => statements.listNights.all(),
    setCountdownMessage: (messageId, id) =>
      statements.setCountdownMessage.run(messageId, id),
    addMovie: (nightId, title) => {
      try {
        const result = statements.addMovie.run(nightId, title);
        return statements.getMovie.get(result.lastInsertRowid, nightId);
      } catch (error) {
        if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
          throw new Error(`"${title}" is already an option for this movie night.`);
        }
        throw error;
      }
    },
    getMovie: (nightId, movieId) => statements.getMovie.get(movieId, nightId),
    listMovies: (nightId) => statements.listMovies.all(nightId),
    removeMovie: (nightId, movieId) => statements.removeMovie.run(movieId, nightId),
    setVotingOpen: (id, isOpen) => statements.setVotingOpen.run(isOpen ? 1 : 0, id),
    closeExpiredVoting: (now) => statements.closeExpiredVoting.run(now).changes,
    isVotingOpen: (night, now = Date.now()) =>
      night.voting_open === 1 && night.vote_deadline > now,
    castVote: (nightId, userId, movieId) =>
      statements.castVote.run(nightId, userId, movieId),
    getVote: (nightId, userId) => statements.getVote.get(nightId, userId),
    getResults: (nightId) => statements.getResults.all(nightId),
    markAnnounced: (nightId, now = Date.now()) =>
      statements.markAnnounced.run(now, nightId).changes === 1,
  };
}

module.exports = { createDatabase };
