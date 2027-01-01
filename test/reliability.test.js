'use strict';
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, existsSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const Database = require('better-sqlite3');
const { openDatabase } = require('../src/db/index');
const migrations = require('../src/db/migrations');
const { migrate } = require('../src/db/index');
const { setup, textOf, idsOf, GUILD, HOUR } = require('./helpers');

const winners = (t) => t.posts(/We have a winner!/);
const tempDir = (context) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mn-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('restarting in every state recovers without duplicates', async (context) => {
  const file = path.join(tempDir(context), 'db.sqlite');
  let t = setup({ file });
  const { id } = t.store.createEvent(GUILD, 'a', { date: '2027-01-08', time: '19:00' });
  const restart = async (now) => {
    t.db.close();
    t.clock.now = now ?? t.clock.now;
    t = setup({ file, discord: t.discord, clock: t.clock, configure: false });
    t.publisher.verify();
    t.events.verify();
    await t.heartbeat();
    await t.heartbeat();
  };
  await restart(); // still 'scheduled'
  assert.equal(t.event(id).status, 'collecting_suggestions');
  t.store.addMovies(GUILD, id, 'Heat\nJaws');
  await restart(t.event(id).opens_at);
  assert.equal(t.event(id).status, 'voting');
  await restart(t.event(id).closes_at);
  assert.equal(t.event(id).status, 'runoff');
  await restart(t.event(id).runoff_ends_at);
  await restart();
  assert.equal(t.event(id).status, 'winner_announced');
  await restart(t.event(id).starts_at - HOUR);
  await restart();
  assert.equal(winners(t).length, 1);
  assert.equal(t.posts(/reminder/).length, 2, 'the 24 hour and 1 hour reminders, once each');
  assert.equal(t.posts(/Voting is open!/).length, 1);
  assert.equal(t.discord.calls.create, 1);
  await restart(t.event(id).starts_at + 6 * HOUR);
  assert.equal(t.event(id).status, 'completed');
  t.db.close();
});

test('failed and unanswered posts do not duplicate the announcement', async () => {
  for (const fault of ['failSends', 'loseResponses']) {
    const t = setup();
    const n = await t.night();
    await t.at(t.event(n.id).opens_at);
    t.store.vote(GUILD, n.id, 'a', n.movies[0]);
    t.discord.control[fault] = 1;
    await t.at(t.event(n.id).closes_at);
    await t.at(t.clock.now + HOUR);
    assert.equal(winners(t).length, 1, fault);
  }
});

test('a deleted card comes back; a new night gets a fresh one', async () => {
  const t = setup();
  const n = await t.night();
  const first = t.card();
  t.channel.remove(first.id);
  await t.publisher.messageDeleted(first.id);
  const second = t.card();
  assert.notEqual(second.id, first.id);
  t.store.cancelEvent(GUILD, n.id);
  await t.automate(GUILD);
  assert.equal(t.card().id, second.id, 'edited in place');
  await t.night({ date: '2027-01-20' });
  assert.notEqual(t.card().id, second.id);
  assert.equal(t.channel.all().filter((m) => idsOf(m).includes('mn:panel')).length, 1);
});

test('Discord event failures are retried and reported; deletions are repaired', async () => {
  const t = setup();
  t.discord.control.failEvents = 1;
  const n = await t.night();
  assert.equal(t.event(n.id).status, 'collecting_suggestions', 'the night goes ahead anyway');
  assert.match((await t.admin('mn:panel')).text, /Discord event failed/);
  await t.at(t.clock.now + 60_000);
  const eventId = t.event(n.id).discord_event_id;
  assert.ok(eventId);
  t.discord.scheduled.delete(eventId);
  await t.events.deleted(eventId);
  assert.notEqual(t.event(n.id).discord_event_id, eventId);
  assert.equal(t.discord.scheduled.size, 1);
  t.store.cancelEvent(GUILD, n.id);
  await t.automate(GUILD);
  assert.equal([...t.discord.scheduled.values()][0].status, 4, 'cancelled');
});

test('TMDB being down never blocks a night, and picks are retried', async () => {
  const t = setup({ token: 'key' });
  t.tmdbApi.down = true;
  const n = await t.night({ movies: null });
  assert.equal(t.event(n.id).status, 'collecting_suggestions');
  assert.match(textOf(t.card()), /Couldn’t fetch movie picks/);
  await t.press(`mn:savesuggest:${n.id}`, { fields: { title: 'Heat' } });
  t.tmdbApi.down = false;
  await t.at(t.clock.now + 6 * 60_000);
  assert.equal(t.store.movies(n.id).length, 6);
  assert.doesNotMatch(textOf(t.card()), /Couldn’t fetch/);
});

test('TMDB picks skip adult and recent films, and are cached', async () => {
  const t = setup({ token: 'key' });
  const first = await t.tmdb.picks();
  assert.equal(first.length, 5);
  assert.ok(first.every((m) => m.title !== 'Grown Ups Only' && m.posterUrl));
  const next = await t.tmdb.picks(new Set(first.map((m) => m.tmdbId)));
  assert.equal(next.filter((m) => !first.some((f) => f.tmdbId === m.tmdbId)).length, 2);
  const before = t.tmdbApi.requests.length;
  await t.tmdb.search('alpha');
  await t.tmdb.search('alpha');
  assert.equal(t.tmdbApi.requests.length, before + 1);
});

test('statuses rotate, show live details and stay generic across servers', async () => {
  const t = setup();
  await t.heartbeat();
  assert.match(t.discord.presence.at(-1), /movie night|watch/i);
  const n = await t.night();
  await t.at(t.event(n.id).opens_at);
  t.store.vote(GUILD, n.id, 'a', n.movies[0]);
  const seen = [];
  for (let i = 0; i < 3; i += 1) { await t.at(t.clock.now + 4 * 60_000); seen.push(t.discord.presence.at(-1)); }
  assert.ok(seen.includes('1 person has voted'), seen.join());
  t.store.configureGuild('222222222222222222', { channelId: 'c2', timezone: 'UTC' });
  await t.at(t.clock.now + 4 * 60_000);
  assert.doesNotMatch(t.discord.presence.at(-1), /voted|Voting/);
});

test('large nights stay within Discord limits', async () => {
  const t = setup();
  const long = (i) => `${'_*'.repeat(40)} ${i}`;
  t.store.configureGuild(GUILD, { totalLimit: 100 });
  const n = await t.night({ movies: Array.from({ length: 100 }, (_, i) => `${long(i)} (2000) https://example.com/${'a'.repeat(160)}`).join('\n') });
  assert.equal(n.movies.length, 100);
  const pages = [await t.press(`mn:view:${n.id}:19`), await t.admin('mn:panel'), await t.admin(`mn:movies:${n.id}:3`)];
  await t.at(t.event(n.id).opens_at);
  pages.push(await t.press(`mn:vote:${n.id}`), await t.press(`mn:ballot:${n.id}:3`), await t.press(`mn:results:${n.id}:9`));
  await t.at(t.event(n.id).closes_at);
  await t.at(t.event(n.id).runoff_ends_at);
  pages.push(await t.press(`mn:view:${n.id}:0`), await t.admin(`mn:stats:${n.id}`), await t.press('mn:past:0'));
  for (const out of pages) assert.equal(out.replies.length, 1);
  assert.deepEqual(t.errors, []);
});

test('the database is copied before an upgrade', (context) => {
  const file = path.join(tempDir(context), 'db.sqlite');
  const old = new Database(file);
  migrate(old, migrations.slice(0, 2));
  old.close();
  openDatabase(file, { warn() {} }).close();
  assert.ok(existsSync(`${file}.backup-v2`));
});

test('cancelling posts a new message and rewrites the earlier posts', async () => {
  const t = setup();
  const n = await t.night();
  await t.at(t.event(n.id).opens_at);
  t.store.vote(GUILD, n.id, 'a', n.movies[0]);
  await t.at(t.event(n.id).starts_at - HOUR);
  const old = t.channel.all().filter((m) => !idsOf(m).includes('mn:panel'));
  assert.ok(old.length >= 3, 'voting notice, winner and reminder');
  await t.admin(`mn:cancel:${n.id}`);
  for (const message of old) {
    assert.match(textOf(message), /Cancelled:.*will not be going ahead/);
    assert.equal(idsOf(message).length, 0, 'no buttons left');
  }
  assert.equal(t.posts(/🚫 Movie night cancelled/).length, 1);
  await t.at(t.clock.now + HOUR);
  assert.equal(t.channel.all().length, old.length + 2, 'card, old posts and one notice');
  assert.deepEqual(t.errors, []);
});
