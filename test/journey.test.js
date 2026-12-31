'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setup, textOf, idsOf, GUILD, HOUR } = require('./helpers');

test('schedule once, then everything happens by itself', async () => {
  const t = setup({ token: 'key' });
  const created = await t.admin('mn:savecreate', { fields: { date: 'friday', time: '7:30pm' } });
  assert.match(created.text, /Scheduled/);
  const { id, starts_at: start, opens_at: opens, closes_at: closes } = t.db.prepare('SELECT * FROM events').get();
  assert.equal(start - opens, 48 * HOUR);
  assert.equal(start - closes, 12 * HOUR);
  assert.equal(t.event(id).status, 'collecting_suggestions');
  assert.equal(t.store.movies(id).length, 5);
  assert.match(textOf(t.card()), /TMDB pick/);
  const [discordEvent] = t.discord.scheduled.values();
  assert.match(discordEvent.name, /Movie TBC/);
  assert.equal(discordEvent.scheduledEndTime - discordEvent.scheduledStartTime, 150 * 60_000);

  await t.press(`mn:savesuggest:${id}`, { fields: { title: 'Sharknado' } });
  assert.match(textOf(t.card()), /Sharknado/);
  const browse = await t.press(`mn:view:${id}:0`);
  assert.match(JSON.stringify(browse.last.embeds), /image\.tmdb\.org\/t\/p\/w342/);

  await t.at(opens);
  assert.equal(t.event(id).status, 'voting');
  assert.equal(t.posts(/Voting is open!/).length, 1);
  assert.match((await t.press(`mn:savesuggest:${id}`, { fields: { title: 'Late' } })).text, /Suggestions are closed/);
  const [a, b] = t.store.movies(id).map((m) => m.id);
  assert.match((await t.press(`mn:cast:${id}:0`, { values: [String(a)] })).text, /Vote saved/);
  assert.match((await t.press(`mn:cast:${id}:0`, { values: [String(b)] })).text, /Vote updated/);
  await t.press(`mn:cast:${id}:0`, { user: 'member-2', values: [String(b)] });
  await t.press(`mn:cast:${id}:0`, { user: 'member-3', values: [String(a)] });
  await t.at(t.clock.now + 6000);
  assert.match(textOf(t.card()), /67%.*2 votes/);
  assert.match(textOf(t.card()), /3 participants/);
  assert.doesNotMatch(textOf(t.card()), /member-[23]/, 'who voted is never shown');

  await t.at(start - 24 * HOUR);
  assert.equal(t.posts(/Movie night reminder/).length, 1);
  await t.at(closes);
  assert.equal(t.event(id).status, 'winner_announced');
  const winner = t.store.movies(id).find((m) => m.id === b).title;
  assert.equal(t.posts(/We have a winner!/).length, 1);
  assert.match(textOf(t.card()), new RegExp(`🏆 \\*\\*${winner}`));
  assert.equal(discordEvent.name, `Movie Night: ${winner}`);
  assert.equal(discordEvent.scheduledStartTime, start, 'time is unchanged');

  for (const [before, total] of [[HOUR, 2], [HOUR, 2], [10 * 60_000, 3]]) {
    await t.at(start - before);
    assert.equal(t.posts(/Movie night reminder/).length, total, 'each reminder once');
  }
  await t.at(start + 1);
  assert.equal(discordEvent.status, 2, 'active');
  await t.at(start + 150 * 60_000);
  assert.equal(t.event(id).status, 'completed');
  assert.equal(discordEvent.status, 3, 'completed');
  assert.match(textOf(t.card()), /Completed/);
  assert.match(textOf(t.card()), /discord\.com\/events/);
  assert.match((await t.press('mn:past:0')).text, new RegExp(winner));
  assert.deepEqual(t.errors, []);
});

test('a tie starts a runoff between only the tied movies', async () => {
  const t = setup();
  const n = await t.night({ movies: 'Arrival\nPaddington\nHeat' });
  await t.at(t.event(n.id).opens_at);
  t.store.vote(GUILD, n.id, 'a', n.movies[0]);
  t.store.vote(GUILD, n.id, 'b', n.movies[1]);
  await t.at(t.event(n.id).closes_at);
  const event = t.event(n.id);
  assert.equal(event.status, 'runoff');
  assert.equal(event.runoff_ends_at - t.clock.now, HOUR);
  assert.equal(t.posts(/It’s a tie!/).length, 1);
  assert.match(textOf(t.card()), /Tie-breaker/);
  assert.doesNotMatch(textOf(t.card()), /Heat/);
  assert.throws(() => t.store.vote(GUILD, n.id, 'c', n.movies[2]), /isn’t part/);
  await t.press(`mn:cast:${n.id}:0`, { user: 'a', values: [String(n.movies[1])] });
  assert.equal(t.store.results(n.id, 'runoff').total, 1);
  await t.at(event.runoff_ends_at);
  assert.equal(t.event(n.id).winner_movie_id, n.movies[1]);
  assert.equal(t.event(n.id).decided_by, 'runoff');
});

test('a tied runoff is settled at random and recorded', async () => {
  const t = setup({ random: () => 1 });
  const n = await t.night();
  await t.at(t.event(n.id).opens_at);
  await t.at(t.event(n.id).closes_at); // nobody voted: everything is tied
  await t.at(t.event(n.id).runoff_ends_at);
  assert.equal(t.event(n.id).winner_movie_id, n.movies[1]);
  const ties = t.db.prepare('SELECT * FROM ties ORDER BY id').all();
  assert.deepEqual(ties.map((x) => [x.round, x.method, x.winner_id]), [['main', 'runoff', null], ['runoff', 'random', n.movies[1]]]);
  assert.deepEqual(JSON.parse(ties[1].movie_ids), n.movies);
  assert.equal(t.posts(/Picked at random/).filter((m) => !idsOf(m).length).length, 1);
});

test('too few movies never leaves a night stuck', async () => {
  const lonely = setup();
  const one = await lonely.night({ movies: 'Heat' });
  await lonely.at(lonely.event(one.id).opens_at);
  assert.equal(lonely.event(one.id).status, 'collecting_suggestions');
  await lonely.at(lonely.event(one.id).closes_at);
  assert.equal(lonely.event(one.id).winner_movie_id, one.movies[0]);

  const empty = setup();
  const none = await empty.night({ movies: null });
  await empty.at(empty.event(none.id).closes_at);
  assert.equal(empty.event(none.id).status, 'cancelled');
  assert.equal(empty.posts(/Nobody suggested/).filter((m) => !idsOf(m).length).length, 1);
});

test('member picks a TMDB match from the search', async () => {
  const t = setup({ token: 'key' });
  t.tmdbApi.films = [];
  const n = await t.night({ movies: null });
  t.tmdbApi.films = require('./helpers').FILMS;
  t.db.exec('DELETE FROM tmdb_cache');
  const found = await t.press(`mn:savesuggest:${n.id}`, { fields: { title: 'inter' } });
  assert.match(found.text, /Which one/);
  await t.press(`mn:pick:${n.id}`, { values: ['157336'] });
  const [movie] = t.store.movies(n.id);
  assert.deepEqual([movie.title, movie.tmdb_id, movie.source, movie.suggested_by], ['Interstellar', 157336, 'member', 'member-1']);
  const again = await t.press(`mn:savesuggest:${n.id}`, { fields: { title: 'x', link: 'https://www.themoviedb.org/movie/157336-interstellar' } });
  assert.match(again.text, /already on the list/);
});
