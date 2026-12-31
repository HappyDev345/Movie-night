'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setup, GUILD } = require('./helpers');

test('members cannot use organiser controls, even with forged ids', async () => {
  const t = setup();
  const n = await t.night();
  for (const id of ['mn:panel', 'mn:create', `mn:edit:${n.id}`, `mn:openvoting:${n.id}`, `mn:cancel:${n.id}`, `mn:remove:${n.id}:${n.movies[0]}`]) {
    const out = await t.press(id);
    assert.match(out.last.content, /Only organisers/, id);
    assert.equal(out.modal, null);
  }
  assert.equal(t.event(n.id).status, 'collecting_suggestions');
});

test('the organiser role grants access', async () => {
  const t = setup();
  t.store.configureGuild(GUILD, { organiserRoleId: 'role-9' });
  assert.match((await t.press('mn:panel', { roles: ['role-9'] })).text, /Admin Controls/);
});

test('servers cannot see or change each other’s nights', async () => {
  const t = setup();
  const other = '222222222222222222';
  t.store.configureGuild(other, { channelId: 'channel-2', timezone: 'Europe/London' });
  const n = await t.night();
  for (const id of [`mn:view:${n.id}:0`, `mn:vote:${n.id}`, `mn:cancel:${n.id}`]) {
    assert.match(JSON.stringify((await t.admin(id, { guildId: other })).last), /no longer exists/, id);
  }
  assert.equal(t.store.currentEvent(other), undefined);
  await t.night({ guildId: other });
  assert.equal(t.store.activeEvent(GUILD).id, n.id, 'each server has its own active night');
});

test('stale values and late votes are refused', async () => {
  const t = setup();
  const n = await t.night();
  await t.at(t.event(n.id).opens_at);
  await t.press(`mn:cast:${n.id}:0`, { values: ['999999'] });
  assert.equal(t.store.results(n.id).total, 0);
  assert.match((await t.press('mn:launch:1')).last.content, /out of date/);
  assert.equal((await t.press('someoneelse:button')).replies.length, 0);
  t.clock.now = t.event(n.id).closes_at;
  assert.throws(() => t.store.vote(GUILD, n.id, 'late', n.movies[0]), /just closed/);
});
