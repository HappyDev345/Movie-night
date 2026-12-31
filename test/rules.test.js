'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Database = require('better-sqlite3');
const { migrate, openDatabase } = require('../src/db/index');
const migrations = require('../src/db/migrations');
const { parseWhen, formatInput } = require('../src/core/time');
const { plan } = require('../src/core/schedule');
const { parseReminders } = require('../src/core/store');
const { setup, GUILD, NOW, HOUR } = require('./helpers');

const ZONE = 'Australia/Sydney';

test('dates are read in the server timezone, with daylight saving', () => {
  const at = (text) => formatInput(parseWhen(text, ZONE, NOW), ZONE);
  assert.equal(at('friday 7pm'), '2027-01-08 19:00');
  assert.equal(at('14/02 7.30pm'), '2027-02-14 19:30');
  assert.equal(parseWhen('2027-01-08 19:00', ZONE, NOW), Date.UTC(2027, 0, 8, 8));
  assert.equal(parseWhen('2027-07-08 19:00', ZONE, NOW), Date.UTC(2027, 6, 8, 9));
  assert.throws(() => parseWhen('31/02 7pm', ZONE, NOW));
  assert.throws(() => parseWhen('2027-10-03 02:30', ZONE, NOW), /daylight saving/);
});

test('scheduling rejects bad times and a second active night', async () => {
  const t = setup();
  const make = (date, time) => () => t.store.createEvent(GUILD, 'a', { date, time });
  assert.throws(make('2026-01-01', '19:00'), /past/);
  assert.throws(make('today', '11:30'), /1 hour/);
  assert.throws(make('31/02', '7pm'));
  assert.throws(make('friday', ''), /both/);
  await t.night();
  assert.throws(make('2027-02-01', '7pm'), /already active/);
  assert.throws(() => t.db.prepare(`INSERT INTO events (guild_id, name, starts_at, opens_at, closes_at, status, created_by, created_at)
    VALUES (?, 'x', 1, 1, 1, 'voting', 'a', 1)`).run(GUILD), /UNIQUE/);
});

test('short notice squeezes the deadlines in order', () => {
  for (const hours of [1, 5, 23, 24, 40, 48.5, 100]) {
    const start = NOW + hours * HOUR;
    const { opensAt, closesAt } = plan(start, NOW);
    assert.ok(NOW < opensAt && opensAt < closesAt && closesAt < start, `${hours}h`);
  }
});

test('member limit, duplicates and configurable settings', async () => {
  const t = setup();
  const n = await t.night({ movies: 'The Matrix (1999)' });
  const suggest = (title, user = 'm') => t.store.suggest(GUILD, n.id, user, { title });
  assert.throws(() => suggest('matrix!'), /already/);
  ['A1', 'B1', 'C1'].forEach((title) => suggest(title));
  assert.throws(() => suggest('D1'), /up to 3/);
  t.store.configureGuild(GUILD, { suggestionLimit: 4 });
  suggest('D1');
  assert.deepEqual(parseReminders('1d, 2h,15'), [1440, 120, 15]);
  assert.deepEqual(parseReminders('none'), []);
  assert.throws(() => parseReminders('soon'));
});

test('rescheduling moves the deadlines', async () => {
  const t = setup();
  const n = await t.night();
  t.store.editEvent(GUILD, n.id, { date: '2027-01-20', time: '8pm', name: 'Fright Night' });
  const event = t.event(n.id);
  assert.equal(event.starts_at - event.opens_at, 48 * HOUR);
  assert.equal(event.name, 'Fright Night');
});

test('upgrading a version 2 database keeps nights, movies and votes', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db, migrations.slice(0, 2));
  db.exec(`INSERT INTO guilds VALUES ('g','c','UTC','role');
    INSERT INTO events (id, guild_id, name, starts_at, closes_at, status, created_by, created_at)
      VALUES (1,'g','old',9000000000,8000000000,'archived','a',1), (2,'g','now',999999999999,999999000000,'voting','a',1);
    INSERT INTO movies (event_id, title, suggested_by) VALUES (1,'Up',NULL), (2,'Heat','s'), (2,'Jaws',NULL);
    INSERT INTO votes VALUES (1,'u',1), (2,'u',3);
    INSERT INTO messages (key, guild_id, kind, message_id) VALUES ('dashboard:g','g','dashboard','m1');`);
  migrate(db);
  assert.deepEqual(db.prepare('SELECT status FROM events ORDER BY id').pluck().all(), ['completed', 'voting']);
  assert.equal(db.prepare('SELECT winner_movie_id FROM events WHERE id = 1').pluck().get(), 1);
  assert.deepEqual(db.prepare('SELECT source FROM movies ORDER BY id').pluck().all(), ['organiser', 'member', 'organiser']);
  assert.equal(db.prepare('SELECT COUNT(*) FROM votes').pluck().get(), 2);
  assert.equal(db.prepare('SELECT message_id FROM messages').pluck().get(), 'm1');
  assert.equal(db.prepare('SELECT organiser_role_id FROM guilds').pluck().get(), 'role');
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
});

test('migrations run once, roll back on failure and refuse newer databases', () => {
  const db = openDatabase(':memory:');
  migrate(db);
  assert.equal(db.pragma('user_version', { simple: true }), migrations.length);
  const raw = new Database(':memory:');
  assert.throws(() => migrate(raw, ['CREATE TABLE a(x); nonsense']));
  assert.equal(raw.prepare("SELECT COUNT(*) FROM sqlite_master WHERE name='a'").pluck().get(), 0);
  migrate(raw, migrations);
  assert.throws(() => migrate(raw, migrations.slice(0, 1)), /newer/);
});

test('reminders already past when a night is scheduled are never sent', async () => {
  const t = setup();
  const n = await t.night({ date: 'today', time: '13:30' }); // 2.5 hours away
  await t.heartbeat();
  assert.equal(t.posts(/reminder/).length, 0);
  await t.at(t.event(n.id).starts_at - 30 * 60_000);
  assert.equal(t.posts(/reminder/).length, 1);
});
