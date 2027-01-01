'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Database = require('better-sqlite3');
const { migrate } = require('../src/db/index');
const migrations = require('../src/db/migrations');
const { plan } = require('../src/core/schedule');
const { setup, textOf, GUILD, NOW, HOUR, FILMS } = require('./helpers');

const suggest = (t, id, user, title) => t.press(`mn:savesuggest:${id}`, { user, fields: { title } });
const fill = (t, id, count) => {
  for (let i = 0; i < count; i += 1) t.store.suggest(GUILD, id, `user-${i}`, { title: `Film number ${i}` });
};

test('several members can suggest well past 2 movies, up to 3 each', async () => {
  const t = setup();
  const { id } = await t.night({ movies: null });
  for (const user of ['a', 'b', 'c']) {
    for (let i = 1; i <= 3; i += 1) assert.match((await suggest(t, id, user, `${user}${i} movie`)).text, /Added/);
  }
  assert.match((await suggest(t, id, 'a', 'One more')).text, /up to 3 movies/);
  assert.equal(t.store.movies(id).length, 9);
  assert.equal(t.event(id).status, 'collecting_suggestions');
});

test('TMDB picks count towards 15, and every way of adding stops there', async () => {
  const t = setup({ token: 'key' });
  const { id } = await t.night({ movies: null });
  assert.equal(t.store.movies(id).length, 5);
  t.tmdbApi.films = [];
  fill(t, id, 10);
  const before = t.store.movies(id).map((m) => m.title);
  assert.equal(before.length, 15);

  const full = /suggestion limit has been reached: 15 of 15/;
  assert.match((await t.press(`mn:suggest:${id}`, { user: 'new' })).text, full);
  assert.match((await suggest(t, id, 'new', 'Sixteenth')).text, full);
  assert.match(t.store.addMovies(GUILD, id, 'Sixteenth').skipped[0], full);
  assert.match((await t.admin(`mn:saveadd:${id}`, { fields: { list: 'Sixteenth' } })).text, /limit has been reached/);
  await t.heartbeat();
  assert.deepEqual(t.store.movies(id).map((m) => m.title), before, 'existing suggestions are kept');
  assert.equal(t.event(id).status, 'collecting_suggestions', 'a full list doesn’t close the stage early');
  const card = textOf(t.card());
  assert.match(card, /15\/15/);
  assert.match(card, /limit has been reached/);
  for (const title of before) assert.ok(card.includes(title), `card shows ${title}`);
});

test('a search result picked after the list filled up is refused', async () => {
  const t = setup({ token: 'key' });
  t.tmdbApi.films = [];
  const { id } = await t.night({ movies: null });
  t.tmdbApi.films = FILMS;
  t.db.exec('DELETE FROM tmdb_cache');
  await suggest(t, id, 'slow', 'inter');
  fill(t, id, 15);
  assert.match((await t.press(`mn:pick:${id}`, { user: 'slow', values: ['157336'] })).text, /limit has been reached/);
  assert.equal(t.store.movies(id).length, 15);
});

test('suggestions stay open until exactly 48 hours before, then close', async () => {
  for (const movies of ['A1\nB1', null, 'A1']) {
    const t = setup();
    const { id } = await t.night({ movies });
    const deadline = t.event(id).starts_at - 48 * HOUR;
    assert.equal(t.event(id).opens_at, deadline);
    await t.at(deadline - 1000);
    assert.match((await suggest(t, id, 'late', 'Just in time')).text, /Added/);
    await t.at(deadline);
    assert.match((await suggest(t, id, 'later', 'Too late')).text, /Suggestions are closed/);
    assert.ok(!t.store.movies(id).some((m) => m.title === 'Too late'));
  }
});

test('with fewer than 2 movies the deadline still closes suggestions', async () => {
  const t = setup();
  const none = await t.night({ movies: null });
  await t.at(t.event(none.id).opens_at);
  assert.equal(t.event(none.id).status, 'cancelled');
  const one = await t.night({ date: '2027-01-20', movies: 'Heat' });
  await t.at(t.event(one.id).opens_at);
  assert.equal(t.event(one.id).winner_movie_id, one.movies[0]);
});

test('any notice over 48 hours keeps the 48 hour deadline', () => {
  for (const hours of [48.01, 48.5, 49, 72, 500]) {
    const start = NOW + hours * HOUR;
    assert.equal(plan(start, NOW).opensAt, start - 48 * HOUR, `${hours}h`);
  }
});

test('both limits can be configured and default to 15 and 3', async () => {
  const t = setup();
  const settings = () => t.store.guild(GUILD);
  assert.deepEqual([settings().total_limit, settings().suggestion_limit], [15, 3]);
  t.store.configureGuild(GUILD, { totalLimit: 40, suggestionLimit: 5 });
  const { id } = await t.night({ movies: null });
  fill(t, id, 40);
  assert.throws(() => fill(t, id, 1), /40 of 40/);
  assert.throws(() => t.store.configureGuild(GUILD, { totalLimit: 101 }), /2 to 100/);

  // More than 25 movies: every one can be reached through the paged vote menu.
  await t.at(t.event(id).opens_at);
  const seen = [];
  for (const out of [await t.press(`mn:vote:${id}`), await t.press(`mn:ballot:${id}:1`)]) {
    seen.push(...out.last.components[0].components[0].options.map((o) => o.value));
  }
  assert.equal(new Set(seen).size, 40);
});

test('upgrading restores the 48 hour deadline and adds the total limit', () => {
  const db = new Database(':memory:');
  migrate(db, migrations.slice(0, 3));
  const start = (Math.floor(Date.now() / 1000) + 10 * 86400) * 1000;
  db.exec(`INSERT INTO guilds (guild_id, channel_id, timezone) VALUES ('g','c','UTC');
    INSERT INTO events (guild_id, name, starts_at, opens_at, closes_at, status, created_by, created_at)
    VALUES ('g','n',${start},${start - 100 * HOUR},${start - 90 * HOUR},'collecting_suggestions','a',1)`);
  migrate(db);
  const row = db.prepare('SELECT opens_at, closes_at FROM events').get();
  assert.deepEqual([row.opens_at, row.closes_at], [start - 48 * HOUR, start - 12 * HOUR]);
  assert.equal(db.prepare('SELECT total_limit FROM guilds').pluck().get(), 15);
});

test('the number of bot suggestions is configurable, including none', async () => {
  for (const [botPicks, total, expected] of [[2, 15, 2], [0, 15, 0], [7, 15, 7], [7, 3, 3]]) {
    const t = setup({ token: 'key' });
    t.store.configureGuild(GUILD, { botPicks, totalLimit: total });
    const { id } = await t.night({ movies: null });
    assert.equal(t.store.movies(id).length, expected);
    assert.equal(t.event(id).status, 'collecting_suggestions');
    assert.doesNotMatch(textOf(t.card()), /Couldn’t fetch/);
  }
  assert.throws(() => setup().store.configureGuild(GUILD, { botPicks: 21 }), /0 to 20/);
});
