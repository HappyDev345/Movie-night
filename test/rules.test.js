'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Database = require('better-sqlite3');
const { migrate, openDatabase } = require('../src/db');
const migrations = require('../src/db/migrations');
const { parseWhen, formatInput } = require('../src/core/time');
const { setup, GUILD, NOW } = require('./helpers');

const ZONE = 'Australia/Sydney';

test('dates are read in the server timezone', () => {
  const at = (text) => formatInput(parseWhen(text, ZONE, NOW), ZONE);
  assert.equal(at('friday 7pm'), '2027-01-08 19:00');
  assert.equal(at('tomorrow 19:30'), '2027-01-05 19:30');
  assert.equal(at('14/02 7.30pm'), '2027-02-14 19:30');
  assert.equal(at('2/1 8pm'), '2028-01-02 20:00', 'a passed date rolls to next year');
  assert.equal(parseWhen('2027-01-08 19:00', ZONE, NOW), Date.UTC(2027, 0, 8, 8));
  assert.equal(parseWhen('2027-07-08 19:00', ZONE, NOW), Date.UTC(2027, 6, 8, 9));
  for (const bad of ['7pm', 'friday 7', '31/02 7pm', '2027-01-08 25:00', 'soon', '']) {
    assert.throws(() => parseWhen(bad, ZONE, NOW), undefined, bad);
  }
  assert.throws(() => parseWhen('2027-10-03 02:30', ZONE, NOW), /daylight saving/);
});

test('only one active night per server, enforced by the database too', () => {
  const t = setup();
  const input = { name: 'Two', starts: 'friday 7pm' };
  const n = t.night();
  assert.throws(() => t.store.createEvent(GUILD, 'a', input), /still active/);
  assert.throws(() => t.db.prepare(`INSERT INTO events (guild_id, name, starts_at, closes_at, status, created_by, created_at)
    VALUES (?, 'x', 1, 1, 'voting', 'a', 1)`).run(GUILD), /UNIQUE/);
  t.store.closeVoting(GUILD, n.id);
  assert.throws(() => t.store.createEvent(GUILD, 'a', input), /still active/);
  t.store.announce(GUILD, n.id);
  t.store.markAnnounced(n.id);
  t.store.createEvent(GUILD, 'a', input);
  assert.equal(t.store.event(GUILD, n.id).status, 'archived', 'the announced night is completed');
});

test('event rules: deadlines, editing, lifecycle', () => {
  const t = setup();
  const make = (input) => () => t.store.createEvent(GUILD, 'a', { name: 'x', ...input });
  assert.throws(make({ starts: '2026-01-01 19:00' }));
  assert.throws(make({ starts: 'friday 7pm', closes: 'friday 8pm' }), /before the movie/);
  const n = t.night({ open: false });
  assert.equal(t.store.event(GUILD, n.id).status, 'suggestions');
  assert.throws(() => t.store.closeVoting(GUILD, n.id), /not open/);
  assert.throws(() => t.store.announce(GUILD, n.id), /after voting closes/);
  assert.throws(() => t.store.completeEvent(GUILD, n.id));
  t.store.closeSuggestions(GUILD, n.id);
  t.store.openSuggestions(GUILD, n.id);
  const edited = t.store.editEvent(GUILD, n.id, { name: 'New', starts: '2027-01-09 20:00', closes: '2027-01-09 18:00' });
  assert.equal(edited.name, 'New');
  t.store.cancelEvent(GUILD, n.id);
  assert.throws(() => t.store.openVoting(GUILD, n.id));
  assert.throws(() => t.store.editEvent(GUILD, n.id, { name: 'z', starts: 'friday 7pm' }));
  assert.equal(t.store.pastEvents(GUILD).length, 0);
});

test('announced nights complete themselves after the movie', () => {
  const t = setup();
  const n = t.night();
  t.store.closeVoting(GUILD, n.id);
  t.store.announce(GUILD, n.id);
  t.store.markAnnounced(n.id);
  t.clock.now = NOW + 30 * 86_400_000;
  t.store.tick();
  assert.equal(t.store.event(GUILD, n.id).status, 'archived');
  assert.equal(t.store.pastEvents(GUILD).length, 1);
});

test('percentages', () => {
  const t = setup();
  const n = t.night({ movies: 'A1\nB1\nC1' });
  ['a', 'b', 'c'].forEach((u, i) => t.store.vote(GUILD, n.id, u, n.movies[i === 2 ? 1 : 0]));
  assert.deepEqual(t.store.results(n.id).rows.map((r) => [r.votes, r.percent]), [[2, 67], [1, 33], [0, 0]]);
});

test('movie management', () => {
  const t = setup();
  const n = t.night({ movies: 'Arrival (2016) https://imdb.com/a\nHeat' });
  const [first] = t.store.movies(n.id);
  assert.deepEqual([first.title, first.year, first.link], ['Arrival', 2016, 'https://imdb.com/a']);
  assert.equal(t.store.addMovies(GUILD, n.id, 'arrival (2016)').skipped.length, 1);
  assert.throws(() => t.store.removeMovie(GUILD, n.id, first.id), /at least 2/);
  t.store.addMovies(GUILD, n.id, 'Up');
  t.store.vote(GUILD, n.id, 'a', first.id);
  t.store.removeMovie(GUILD, n.id, first.id);
  assert.equal(t.store.voterCount(n.id), 0, 'its votes go with it');
  assert.throws(() => t.store.editMovie(GUILD, n.id, n.movies[1], { title: 'Heat', link: 'javascript:alert(1)' }));
});

test('suggestions: direct, limited and de-duplicated', () => {
  const t = setup();
  const n = t.night({ open: false, movies: 'The Matrix (1999)' });
  const suggest = (title, user = 'm', year) => t.store.suggest(GUILD, n.id, user, { title, year });
  for (const repeat of ['matrix', 'THE  MATRIX!', 'The Matrix']) assert.throws(() => suggest(repeat), /already/);
  suggest('Dune', 'm', '1984');
  suggest('Dune', 'm', '2021');
  suggest('Amélie');
  assert.throws(() => suggest('Amelie', 'other'), /already/);
  assert.throws(() => suggest('Cars'), /up to 3/);
  assert.equal(t.store.movies(n.id).length, 4);
});

test('upgrading a version 1 database keeps its data', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db, migrations.slice(0, 1));
  db.exec(`INSERT INTO guilds VALUES ('g','c','UTC',NULL);
    INSERT INTO events (id, guild_id, name, starts_at, closes_at, status, created_by, created_at)
      VALUES (1,'g','old',1,1,'closed','a',1), (2,'g','new',1,1,'voting','a',1);
    INSERT INTO movies (event_id, title) VALUES (2,'Up');
    INSERT INTO votes VALUES (2,'u',1);
    INSERT INTO suggestions (event_id, user_id, title) VALUES (2,'s','Heat');`);
  migrate(db);
  assert.deepEqual(db.prepare('SELECT status FROM events ORDER BY id').pluck().all(), ['cancelled', 'voting']);
  assert.deepEqual(db.prepare('SELECT title FROM movies ORDER BY id').pluck().all(), ['Up', 'Heat']);
  assert.equal(db.prepare('SELECT COUNT(*) FROM votes').pluck().get(), 1);
});

test('migrations run once and refuse newer databases', () => {
  const db = openDatabase(':memory:');
  migrate(db);
  assert.equal(db.pragma('user_version', { simple: true }), migrations.length);
  const raw = new Database(':memory:');
  migrate(raw, migrations);
  migrate(raw, [...migrations, 'ALTER TABLE events ADD COLUMN extra TEXT']);
  assert.throws(() => migrate(raw), /newer/);
});

test('a failed migration leaves the database unchanged', () => {
  const raw = new Database(':memory:');
  assert.throws(() => migrate(raw, ['CREATE TABLE a(x); nonsense']));
  assert.equal(raw.pragma('user_version', { simple: true }), 0);
  assert.equal(raw.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='a'").get().n, 0);
});
