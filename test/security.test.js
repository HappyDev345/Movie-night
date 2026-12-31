'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setup, GUILD } = require('./helpers');

test('members cannot use organiser controls, even with forged ids', async () => {
  const t = setup();
  const n = t.night();
  for (const id of ['mn:panel', 'mn:create', `mn:announce:${n.id}`, `mn:stats:${n.id}`, `mn:close:${n.id}`, `mn:cancel:${n.id}`, `mn:remove:${n.id}:${n.movies[0]}`]) {
    const out = await t.press(id);
    assert.match(out.last.content, /Only organisers/, id);
    assert.equal(out.modal, null);
  }
  assert.equal(t.store.event(GUILD, n.id).status, 'voting');
});

test('the organiser role grants access', async () => {
  const t = setup();
  t.store.configureGuild(GUILD, { channelId: 'channel-1', timezone: 'UTC', organiserRoleId: 'role-9' });
  assert.match((await t.press('mn:panel', { roles: ['role-9'] })).text, /Admin Controls/);
});

test('servers cannot see or change each other’s nights', async () => {
  const t = setup();
  const other = '222222222222222222';
  t.store.configureGuild(other, { channelId: 'channel-2', timezone: 'Europe/London' });
  const n = t.night();
  for (const id of [`mn:view:${n.id}:0`, `mn:vote:${n.id}`, `mn:close:${n.id}`]) {
    assert.match((await t.admin(id, { guildId: other })).text + JSON.stringify((await t.admin(id, { guildId: other })).last), /no longer exists/);
  }
  assert.equal(t.store.currentEvent(other), undefined);
  t.night({ guildId: other });
  assert.equal(t.store.activeEvent(GUILD).id, n.id, 'each server has its own active night');
});

test('bad or stale values are refused', async () => {
  const t = setup();
  const old = t.night();
  const live = t.night();
  await t.press(`mn:cast:${live.id}:0`, { values: [String(old.movies[0])] });
  await t.press(`mn:cast:${live.id}:0`, { values: ['999999'] });
  await t.press(`mn:cast:${old.id}:0`, { values: [String(old.movies[0])] });
  assert.equal(t.store.voterCount(live.id) + t.store.voterCount(old.id), 0);
  t.store.addMovies(GUILD, live.id, 'Heat');
  t.store.removeMovie(GUILD, live.id, live.movies[0]);
  await t.press(`mn:cast:${live.id}:0`, { values: [String(live.movies[0])] });
  assert.equal(t.store.voterCount(live.id), 0);
  assert.match((await t.press('mn:launch:1')).last.content, /out of date/);
  assert.equal((await t.press('someoneelse:button')).replies.length, 0);
});

test('a vote at or after the deadline is rejected, even before the scheduler runs', () => {
  const t = setup();
  const n = t.night();
  t.clock.now = t.store.event(GUILD, n.id).closes_at;
  assert.throws(() => t.store.vote(GUILD, n.id, 'late', n.movies[0]), /just closed/);
});
