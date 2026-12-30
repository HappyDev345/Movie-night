const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  DISCORD_MESSAGE_LIMIT,
  buildAnnouncement,
  buildMovieListPage,
  buildNightListPage,
  countdownContent,
  countdownNeedsSync,
} = require("../src/presentation");

test("countdown reflects voting state and closes at its deadline", () => {
  const night = {
    id: 3,
    title: "Friday night",
    starts_at: 2_000,
    vote_deadline: 1_000,
    voting_open: 1,
  };

  assert.match(countdownContent(night, 500), /Voting: open/);
  assert.match(countdownContent(night, 500), /Movie night starts/);
  assert.match(countdownContent(night, 1_000), /Voting: closed \(deadline passed\)/);
  assert.match(countdownContent(night, 2_000), /Movie night: started/);
  assert.doesNotMatch(countdownContent({ ...night, voting_open: 0 }, 500), /Voting: open/);
});

test("unchanged countdown content needs no Discord sync unless verifying on startup", () => {
  const night = { countdown_message_id: "message-1", countdown_content: "same" };

  assert.equal(countdownNeedsSync(night, "same"), false);
  assert.equal(countdownNeedsSync(night, "changed"), true);
  assert.equal(countdownNeedsSync(night, "same", true), true);
  assert.equal(countdownNeedsSync({ ...night, countdown_message_id: null }, "same"), true);
});

test("movie-night pages keep large lists under Discord's message limit", () => {
  const nights = Array.from({ length: 75 }, (_, index) => ({
    id: index + 1,
    title: `Movie night ${index + 1} ${"N".repeat(60)}`,
    starts_at: 2_000_000_000_000,
  }));
  const movies = Array.from({ length: 75 }, (_, index) => ({
    id: index + 1,
    title: `Movie ${index + 1} ${"M".repeat(100)}`,
  }));
  const night = {
    id: 5,
    title: "Large options event",
    voting_open: 1,
    vote_deadline: Date.now() + 60_000,
  };
  const listPage = buildNightListPage(nights, 1);
  const moviePage = buildMovieListPage(night, movies, 1);

  assert.ok(listPage.length <= DISCORD_MESSAGE_LIMIT);
  assert.ok(moviePage.length <= DISCORD_MESSAGE_LIMIT);
  assert.match(listPage, /page:2/);
  assert.match(moviePage, /page:2/);
  assert.match(listPage, /\*\*#5 — Movie night 5/);
  assert.doesNotMatch(listPage, /\*\*#6 — Movie night 6/);
  assert.match(buildNightListPage(nights, 2), /\*\*#6 — Movie night 6/);
  assert.match(moviePage, /\*\*#5\*\* Movie 5/);
  assert.doesNotMatch(moviePage, /\*\*#6\*\* Movie 6/);
  assert.match(buildMovieListPage(night, movies, 2), /\*\*#6\*\* Movie 6/);
  assert.match(buildNightListPage(nights, 15), /last page/);
  assert.match(buildMovieListPage(night, movies, 15), /last page/);
  assert.throws(() => buildNightListPage(nights, 16), /Choose a page from 1 to 15/);
  const emojiMovies = Array.from({ length: 10 }, (_, index) => ({
    id: index + 1,
    title: "🎬".repeat(120),
  }));
  assert.ok(buildMovieListPage(night, emojiMovies, 1).length <= DISCORD_MESSAGE_LIMIT);
});

test("large tie announcements attach the full list and keep the message bounded", () => {
  const night = { id: 8, title: "Finale night" };
  const winners = Array.from({ length: 100 }, (_, index) => ({
    title: `Winner ${index + 1} ${"W".repeat(90)}`,
    votes: 4,
  }));
  const announcement = buildAnnouncement(night, winners);

  assert.ok(announcement.content.length <= DISCORD_MESSAGE_LIMIT);
  assert.match(announcement.content, /90 more tied winners are in the attached full list/);
  assert.equal(announcement.attachment.name, "movie-night-8-winners.txt");
  assert.match(announcement.attachment.attachment.toString("utf8"), /Winner 100/);
  assert.equal(buildAnnouncement(night, []).attachment, null);

  const longTitles = buildAnnouncement(night, Array.from({ length: 10 }, () => ({
    title: "🎬".repeat(120),
    votes: 4,
  })));
  assert.ok(longTitles.content.length <= DISCORD_MESSAGE_LIMIT);
  assert.ok(longTitles.attachment);
});
