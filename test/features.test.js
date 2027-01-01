'use strict';
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const Database = require('better-sqlite3');
const { migrate } = require('../src/db/index');
const migrations = require('../src/db/migrations');
const { setup, textOf, idsOf, NOW, GUILD, HOUR, FILMS } = require('./helpers');

const DAY = 24 * HOUR;
const CHAT = 'chat';
const cards = (t, channel = CHAT) => t.posts(/ref card/, channel);
const talk = async (t, count, extra = {}) => {
  for (let i = 0; i < count; i += 1) {
    await t.sticky.messageCreated({ guildId: GUILD, channelId: CHAT, author: { bot: false }, ...extra });
  }
};
const enableSticky = async (t, settings = {}) => {
  t.store.configureGuild(GUILD, { stickyEnabled: 1, stickyChannelId: CHAT, ...settings });
  await t.automate(GUILD);
};
/** Runs a night through to completion. */
async function finish(t, n) {
  await t.at(t.event(n.id).opens_at);
  t.store.vote(GUILD, n.id, 'voter', n.movies[0]);
  await t.at(t.event(n.id).closes_at);
  await t.at(t.event(n.id).starts_at + 150 * 60_000);
}

test('sticky: the full card moves down after enough messages from people', async () => {
  const t = setup();
  await enableSticky(t);
  const n = await t.night();
  const first = cards(t)[0];
  t.clock.now += HOUR;
  await talk(t, 4);
  await talk(t, 10, { author: { bot: true } });
  await talk(t, 10, { webhookId: 'w' });
  await talk(t, 10, { channelId: 'channel-1' });
  assert.equal(cards(t)[0].id, first.id, 'not yet');
  await talk(t, 1);
  const [second] = cards(t);
  assert.notEqual(second.id, first.id);
  assert.equal(cards(t).length, 1, 'only ever one card');
  assert.equal(cards(t, 'channel-1').length, 0);
  assert.match(textOf(second), /Suggestions/);
  for (const id of [`mn:suggest:${n.id}`, `mn:rsvp:${n.id}:1`, 'mn:panel']) assert.ok(idsOf(second).includes(id), id);
  await talk(t, 20);
  assert.equal(cards(t)[0].id, second.id, 'cooling down');
  await t.at(t.clock.now + 5 * 60_000);
  assert.notEqual(cards(t)[0].id, second.id);
  assert.equal(cards(t).length, 1);
  await t.at(t.event(n.id).opens_at);
  assert.ok(idsOf(cards(t)[0]).includes(`mn:vote:${n.id}`), 'keeps updating where it now is');
  assert.equal(t.posts(/Voting is open!/).length, 1, 'notices stay in the announcement channel');
});

test('sticky: survives restarts, missing permissions and being turned off', async (context) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mn-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'db.sqlite');
  let t = setup({ file });
  await enableSticky(t);
  await talk(t, 3);
  t.db.close();
  t = setup({ file, discord: t.discord, clock: t.clock, configure: false });
  t.clock.now += HOUR;
  const before = cards(t)[0].id;
  await talk(t, 1);
  await Promise.all([talk(t, 1), talk(t, 1), t.sticky.update(GUILD)]);
  assert.notEqual(cards(t)[0].id, before);
  assert.equal(cards(t).length, 1);

  t.discord.control.refuse = CHAT;
  t.clock.now += HOUR;
  const kept = cards(t)[0].id;
  await talk(t, 10);
  assert.deepEqual(cards(t).map((m) => m.id), [kept], 'a refused post keeps the old card');
  t.discord.control.refuse = null;
  await t.at(t.clock.now + HOUR);
  assert.equal(cards(t).length, 1);
  assert.notEqual(cards(t)[0].id, kept);

  t.store.configureGuild(GUILD, { stickyEnabled: 0 });
  await t.automate(GUILD);
  assert.equal(cards(t).length, 0);
  assert.equal(cards(t, 'channel-1').length, 1, 'back to the announcement channel');
  t.db.close();
});

test('sticky: the separate reminder from the last version is removed', async () => {
  const t = setup();
  const old = await t.discord.channel(CHAT).send({ embeds: [] });
  t.db.prepare('INSERT INTO stickies (guild_id, channel_id, message_id) VALUES (?, ?, ?)').run(GUILD, CHAT, old.id);
  await t.sticky.update(GUILD);
  assert.equal(t.discord.channel(CHAT).all().length, 0);
});

test('members can view, replace and remove only their own suggestions', async () => {
  const t = setup();
  const n = await t.night({ movies: null });
  const add = (user, title) => t.press(`mn:savesuggest:${n.id}`, { user, fields: { title } });
  await add('a', 'Heat');
  await add('a', 'Jaws');
  await add('a', 'Up');
  await add('b', 'Alien');
  assert.match((await add('b', 'heat')).text, /already been suggested/);
  const [heat, , , alien] = t.store.movies(n.id).map((m) => m.id);
  assert.match((await t.press(`mn:mylist:${n.id}`, { user: 'b' })).text, /Alien/);
  assert.doesNotMatch((await t.press(`mn:mylist:${n.id}`, { user: 'b' })).text, /Jaws/);
  assert.match((await t.press(`mn:unsuggest:${n.id}:${heat}`, { user: 'b' })).text, /only change your own/);
  await t.press(`mn:savereplace:${n.id}:${heat}`, { user: 'b', fields: { title: 'Mine now' } });
  assert.deepEqual(t.store.movies(n.id).map((m) => m.title), ['Heat', 'Jaws', 'Up', 'Alien']);

  assert.match((await t.press(`mn:savereplace:${n.id}:${heat}`, { user: 'a', fields: { title: 'Alien' } })).text, /already been suggested/);
  assert.equal(t.store.movies(n.id).length, 4, 'a failed swap keeps the original');
  assert.match((await t.press(`mn:savereplace:${n.id}:${heat}`, { user: 'a', fields: { title: 'Coco' } })).text, /Replaced/);
  assert.match((await t.press(`mn:unsuggest:${n.id}:${alien}`, { user: 'b' })).text, /Removed/);
  await t.admin(`mn:remove:${n.id}:${t.store.movies(n.id)[0].id}`);
  assert.equal(t.store.movies(n.id).length, 2, 'organisers can remove any');
  await t.at(t.event(n.id).opens_at);
  assert.match((await t.press(`mn:unsuggest:${n.id}:${t.store.movies(n.id)[0].id}`, { user: 'a' })).text, /closed/);
});

test('the same TMDB film cannot be added twice, but same-named different films can', async () => {
  const t = setup();
  const n = await t.night({ movies: null });
  const item = (tmdbId) => ({ title: 'Twin', year: 2000, tmdbId });
  t.store.suggest(GUILD, n.id, 'a', item(1));
  assert.throws(() => t.store.suggest(GUILD, n.id, 'b', item(1)), /already been suggested/);
  t.store.suggest(GUILD, n.id, 'b', item(2));
  assert.throws(() => t.db.prepare("INSERT INTO movies (event_id, title, tmdb_id) VALUES (?, 'x', 1)").run(n.id), /UNIQUE/);
});

test('attendance: one answer each, toggles off, private, and persists', async () => {
  const t = setup();
  const n = await t.night();
  const press = (user, code) => t.press(`mn:rsvp:${n.id}:${code}`, { user, ephemeral: false });
  assert.ok(idsOf(t.card()).includes(`mn:rsvp:${n.id}:1`));
  await press('a', 1);
  await press('a', 2);
  await press('b', 1);
  await press('c', 3);
  await press('c', 3);
  assert.deepEqual(t.store.attendanceCounts(n.id), { going: 1, maybe: 1, no: 0 });
  await t.at(t.clock.now + 6000);
  assert.match(textOf(t.card()), /Going: 1/);
  assert.doesNotMatch(textOf(t.card()), /<@/);
  assert.match((await t.press(`mn:attendance:${n.id}:0`)).last.content, /Only organisers/);
  assert.match((await t.admin(`mn:attendance:${n.id}:0`)).text, /<@b>/);
  t.clock.now = t.event(n.id).starts_at;
  assert.throws(() => t.store.rsvp(GUILD, n.id, 'late', 'going'), /already started/);
});

test('extending deadlines moves the real schedule', async () => {
  const t = setup();
  const n = await t.night(); // Friday 8 Jan 19:00, suggestions close Wednesday 19:00
  const old = t.event(n.id).opens_at;
  assert.match((await t.press(`mn:saveextend:${n.id}`, { fields: { until: '2027-01-07 12:00' } })).last.content, /Only organisers/);
  await t.admin(`mn:saveextend:${n.id}`, { fields: { until: '2027-01-07 12:00' } });
  await t.at(old);
  assert.equal(t.event(n.id).status, 'collecting_suggestions');
  await t.at(t.event(n.id).opens_at);
  assert.equal(t.event(n.id).status, 'voting');

  const closes = t.event(n.id).closes_at;
  await t.admin(`mn:saveextend:${n.id}`, { fields: { until: '2027-01-08 15:00' } });
  await t.at(closes);
  assert.equal(t.event(n.id).status, 'voting');
  assert.equal(t.posts(/We have a winner/).length, 0);
  assert.throws(() => t.store.extendVoting(GUILD, n.id, '2027-01-08 08:00'), /later/);
  assert.throws(() => t.store.extendVoting(GUILD, n.id, '2027-01-09 08:00'), /before the movie/);
});

test('reopening voting withdraws the winner and announces once more', async () => {
  const t = setup();
  const n = await t.night();
  await t.at(t.event(n.id).opens_at);
  t.store.vote(GUILD, n.id, 'a', n.movies[0]);
  await t.at(t.event(n.id).closes_at);
  assert.ok((await t.admin('mn:panel')).ids.includes(`mn:confirmreopen:${n.id}`));
  assert.equal((await t.admin(`mn:reopen:${n.id}`)).modal.custom_id, `mn:savereopen:${n.id}`);
  await t.admin(`mn:savereopen:${n.id}`, { fields: { until: '2027-01-08 16:00' } });
  assert.equal(t.event(n.id).winner_movie_id, null);
  assert.equal(t.posts(/We have a winner/).length, 0);
  assert.equal(t.posts(/Voting was reopened/).length, 2);
  assert.match([...t.discord.scheduled.values()][0].name, /TBC/);
  t.store.vote(GUILD, n.id, 'b', n.movies[1]);
  t.store.vote(GUILD, n.id, 'c', n.movies[1]);
  await t.at(t.event(n.id).closes_at);
  await t.at(t.clock.now + HOUR);
  assert.equal(t.event(n.id).winner_movie_id, n.movies[1]);
  assert.equal(t.posts(/We have a winner/).length, 1);
});

test('changing the date updates deadlines, reminders, the event and the card', async () => {
  const t = setup();
  await enableSticky(t);
  const n = await t.night();
  const shown = textOf(cards(t)[0]);
  await t.admin(`mn:saveedit:${n.id}`, { fields: { date: '2027-01-20', time: '20:00' } });
  const event = t.event(n.id);
  assert.equal(event.starts_at - event.opens_at, 48 * HOUR);
  assert.equal([...t.discord.scheduled.values()][0].scheduledStartTime, event.starts_at);
  assert.notEqual(textOf(cards(t)[0]), shown);
  assert.equal(t.posts(/Movie night has moved/).length, 1);
  await t.at(event.starts_at - HOUR);
  assert.equal(t.posts(/Movie night reminder/).length, 1);
});

test('more recommendations: filtered, never repeated, limited and organiser only', async () => {
  const t = setup({ token: 'key' });
  const n = await t.night({ movies: null });
  assert.match((await t.press(`mn:recget:${n.id}:0:0:0`)).last.content, /Only organisers/);
  const first = t.store.movies(n.id);
  t.store.removeMovie(GUILD, n.id, first[0].id);
  const films = Array.from({ length: 12 }, (_, i) => ({ ...FILMS[0], id: 500 + i, title: `Extra ${i}` }));
  t.tmdbApi.films = [...FILMS, ...films];
  t.db.exec('DELETE FROM tmdb_cache');
  await t.admin(`mn:recget:${n.id}:28:1990:120`);
  const now = t.store.movies(n.id);
  assert.equal(now.length, 9);
  assert.ok(!now.some((m) => m.tmdb_id === first[0].tmdb_id), 'a removed film is not brought back');
  assert.equal(new Set(now.map((m) => m.tmdb_id)).size, 9);
  assert.match((await t.admin(`mn:recget:${n.id}:0:0:0`)).last.content, /wait a moment/);
  t.clock.now += 60_000;
  t.tmdbApi.down = true;
  t.db.exec('DELETE FROM tmdb_cache');
  assert.match((await t.admin(`mn:recget:${n.id}:0:0:0`)).last.content, /didn’t answer/);
  assert.equal(t.store.movies(n.id).length, 9);
  t.tmdbApi.down = false;
  for (let i = 0; i < 2; i += 1) { t.clock.now += 60_000; await t.admin(`mn:recget:${n.id}:0:0:0`); }
  assert.equal(t.store.movies(n.id).length, 15);
  t.clock.now += 60_000;
  assert.match((await t.admin(`mn:recget:${n.id}:0:0:0`)).last.content, /limit has been reached/);
});

test('ratings: posted once, one changeable rating each, private, then closed', async () => {
  const t = setup();
  const n = await t.night();
  await finish(t, n);
  await t.heartbeat();
  const posts = () => t.posts(/How did you enjoy/);
  assert.equal(posts().length, 1);
  await t.press(`mn:rate:${n.id}:2`, { user: 'a', ephemeral: false });
  await t.press(`mn:rate:${n.id}:5`, { user: 'a', ephemeral: false });
  await t.press(`mn:rate:${n.id}:4`, { user: 'b', ephemeral: false });
  await t.press(`mn:savereview:${n.id}`, { user: 'a', fields: { review: 'Loved it' } });
  assert.deepEqual(t.store.ratingSummary(n.id), { count: 2, average: 4.5 });
  await t.at(t.clock.now + 6000);
  assert.match(textOf(posts()[0]), /4\.5 \/ 5 from 2 ratings/);
  assert.doesNotMatch(textOf(posts()[0]), /Loved it|<@/);
  assert.match((await t.admin(`mn:open`, { values: [String(n.id)] })).text, /Loved it/);
  assert.doesNotMatch((await t.press(`mn:open`, { values: [String(n.id)] })).text, /Loved it/);
  await t.at(t.event(n.id).starts_at + 8 * DAY);
  assert.equal(idsOf(posts()[0]).length, 0);
  assert.throws(() => t.store.rate(GUILD, n.id, 'c', 3), /closed/);
  assert.equal(posts().length, 1);
});

test('no rating request for cancelled nights, old nights or when turned off', async () => {
  const off = setup();
  off.store.configureGuild(GUILD, { ratingDays: 0 });
  await finish(off, await off.night());
  const cancelled = setup();
  const n = await cancelled.night();
  cancelled.store.cancelEvent(GUILD, n.id);
  await cancelled.at(NOW + 30 * DAY);
  const offline = setup();
  const late = await offline.night();
  await offline.at(offline.event(late.id).closes_at);
  await offline.at(NOW + 30 * DAY);
  for (const t of [off, cancelled, offline]) assert.equal(t.posts(/How did you enjoy/).length, 0);
  assert.match(textOf({ embeds: offline.store.pastEvents(GUILD) }), /completed/);
});

test('quick commands answer privately', async () => {
  const t = setup();
  const ask = async (commandName) => {
    let reply;
    await t.handle({
      commandName, guildId: GUILD, user: { id: 'a' }, isChatInputCommand: () => true, isAutocomplete: () => false,
      async reply(p) { reply = p; },
    });
    assert.equal(reply.flags, 64);
    return JSON.stringify([reply.content, reply.embeds]);
  };
  assert.match(await ask('next-movie'), /No movie night is scheduled/);
  const n = await t.night();
  assert.match(await ask('next-movie'), /Next movie night/);
  assert.match(await ask('my-suggestions'), /haven’t suggested/);
  await finish(t, n);
  await t.press(`mn:rate:${n.id}:5`);
  assert.match(await ask('movie-history'), /Arrival.*5 \/ 5/);
  assert.match(await ask('movie-stats'), /Movie nights: \*\*1\*\*.*Votes cast: \*\*1\*\*.*Highest rated/);
});

test('upgrading keeps data and invents no ratings or rating posts', () => {
  const db = new Database(':memory:');
  migrate(db, migrations.slice(0, 5));
  db.exec(`INSERT INTO guilds (guild_id, channel_id, timezone) VALUES ('g','c','UTC');
    INSERT INTO events (id, guild_id, name, starts_at, opens_at, closes_at, status, created_by, created_at)
      VALUES (1,'g','n',1,1,1,'completed','a',1);
    INSERT INTO movies (event_id, title, tmdb_id) VALUES (1,'Up',7);`);
  migrate(db);
  const get = (sql) => db.prepare(sql).pluck().get();
  assert.equal(get('SELECT COUNT(*) FROM ratings'), 0);
  assert.equal(get('SELECT rating_until FROM events'), null);
  assert.equal(get('SELECT tmdb_id FROM offered'), 7);
  assert.equal(get('SELECT sticky_enabled FROM guilds'), 0);
});
