'use strict';
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setup, textOf, idsOf, GUILD } = require('./helpers');

const results = (t) => t.channel.all().filter((m) => /Movie night results/.test(textOf(m)));
const later = async (t, ms = 3600_000) => { t.clock.now += ms; await t.heartbeat(); };

test('restart: missed deadline is handled and nothing is duplicated', async (context) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mn-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'db.sqlite');
  const first = setup({ file });
  const n = first.night();
  first.store.vote(GUILD, n.id, 'a', n.movies[0]);
  await first.heartbeat();
  first.db.close();

  first.clock.now += 30 * 3600_000 * 4;
  // the deadline passed while the bot was off
  const second = setup({ file, discord: first.discord, clock: first.clock, configure: false });
  second.publisher.verify();
  await second.heartbeat();
  await second.heartbeat();
  assert.equal(second.store.event(GUILD, n.id).status, 'closed');
  assert.equal(second.channel.all().length, 1);
  assert.match(textOf(second.channel.all()[0]), /Winner/);
  second.db.close();
});

test('a failed announcement is retried with backoff and shown to organisers', async () => {
  const t = setup();
  const n = t.night();
  await t.heartbeat();
  t.discord.control.failSends = 1;
  t.store.closeVoting(GUILD, n.id);
  t.store.announce(GUILD, n.id);
  await t.heartbeat();
  assert.equal(results(t).length, 0);
  assert.equal(t.store.event(GUILD, n.id).status, 'closed');
  assert.match((await t.admin('mn:panel')).text, /Missing Access/);
  await later(t);
  assert.equal(results(t).length, 1);
  assert.equal(t.store.event(GUILD, n.id).status, 'announced');
});

test('a lost response does not cause a second announcement', async () => {
  const t = setup();
  const n = t.night();
  await t.heartbeat();
  t.discord.control.loseResponses = 1;
  t.store.closeVoting(GUILD, n.id);
  t.store.announce(GUILD, n.id);
  await t.heartbeat();
  await later(t);
  assert.equal(results(t).length, 1);
  assert.equal(t.store.event(GUILD, n.id).status, 'announced');
});

test('concurrent flushes and repeated setup make one of each message', async () => {
  const t = setup();
  t.night();
  await Promise.all([t.heartbeat(), t.heartbeat(), t.publisher.flush(GUILD)]);
  t.store.configureGuild(GUILD, { channelId: 'channel-1', timezone: 'UTC' });
  await t.heartbeat();
  assert.equal(t.channel.all().length, 1);
});

test('deleted messages: the card returns, results stay deleted until resent', async () => {
  const t = setup();
  const n = t.night();
  t.store.closeVoting(GUILD, n.id);
  t.store.announce(GUILD, n.id);
  await t.heartbeat();
  const [dash] = t.channel.all().filter((m) => idsOf(m).includes('mn:panel'));
  t.channel.remove(dash.id);
  await t.publisher.messageDeleted(dash.id);
  assert.equal(t.channel.all().filter((m) => idsOf(m).includes('mn:panel')).length, 1);

  const [result] = results(t);
  t.channel.remove(result.id);
  t.store.editEvent(GUILD, n.id, { name: 'Renamed', starts: '2027-01-08 19:00' });
  await t.heartbeat();
  assert.equal(results(t).length, 0);
  await t.admin(`mn:repost:${n.id}`);
  assert.equal(results(t).length, 1);
});

test('moving the dashboard channel does not leave a copy behind', async () => {
  const t = setup();
  t.night();
  await t.heartbeat();
  t.store.configureGuild(GUILD, { channelId: 'channel-2', timezone: 'UTC' });
  await t.heartbeat();
  assert.equal(t.channel.all().length, 0);
  assert.equal(t.discord.channel('channel-2').all().length, 1);
});

test('large nights stay within Discord limits', async () => {
  const t = setup();
  const long = (i) => `${'_*'.repeat(40)} ${i}`;
  const n = t.night({ movies: Array.from({ length: 100 }, (_, i) => `${long(i)} (2000) https://example.com/${'a'.repeat(160)}`).join('\n') });
  assert.equal(n.movies.length, 100);
  await t.heartbeat();
  n.movies.forEach((movie, i) => t.store.vote(GUILD, n.id, `u${i}`, movie));
  const pages = [
    await t.press(`mn:vote:${n.id}`), await t.press(`mn:ballot:${n.id}:3`), await t.press(`mn:view:${n.id}:9`),
    await t.admin('mn:panel'), await t.admin(`mn:movies:${n.id}:3`), await t.admin(`mn:stats:${n.id}`),
  ];
  t.store.closeVoting(GUILD, n.id);
  t.store.announce(GUILD, n.id);
  await t.heartbeat();
  pages.push(await t.press(`mn:results:${n.id}:9`), await t.press(`mn:view:${n.id}:0`));
  for (const out of pages) assert.equal(out.replies.length, 1);
  assert.deepEqual(t.errors, []);
});

test('a refused result follows the organiser to a working channel', async () => {
  const t = setup();
  const n = t.night();
  await t.heartbeat();
  t.discord.control.refuse = 'channel-1';
  t.store.closeVoting(GUILD, n.id);
  t.store.announce(GUILD, n.id);
  await t.heartbeat();
  t.store.configureGuild(GUILD, { channelId: 'channel-2', timezone: 'UTC' });
  await t.admin(`mn:repost:${n.id}`);
  assert.equal(t.discord.channel('channel-2').all().filter((m) => /Movie night results/.test(textOf(m))).length, 1);
  assert.equal(t.store.event(GUILD, n.id).status, 'announced');
});
