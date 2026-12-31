'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setup, textOf, idsOf, GUILD } = require('./helpers');

test('full journey: create, suggest, vote, close, announce', async () => {
  const t = setup();
  await t.heartbeat();
  const [card] = t.channel.all();
  assert.match(textOf(card), /No movie night planned/);

  const created = await t.admin('mn:savecreate', { fields: { name: 'Fright Night', starts: 'friday 7:30pm' } });
  assert.match(created.text, /Created/);
  const { id } = t.db.prepare('SELECT id FROM events').get();
  assert.ok(idsOf(card).includes(`mn:suggest:${id}`), 'published automatically');

  await t.press(`mn:savesuggest:${id}`, { fields: { title: 'Coraline', year: '2009', link: 'https://imdb.com/x' } });
  await t.press(`mn:savesuggest:${id}`, { user: 'member-2', fields: { title: 'Get Out' } });
  assert.match(textOf(card), /Coraline/, 'suggestions appear straight away');
  await t.admin(`mn:closesuggestions:${id}`);
  assert.match((await t.press(`mn:savesuggest:${id}`, { fields: { title: 'Up' } })).text + '', /closed/);
  await t.admin(`mn:openvoting:${id}`);

  const [coraline, getOut] = t.store.movies(id).map((m) => m.id);
  assert.match((await t.press(`mn:cast:${id}:0`, { values: [String(coraline)] })).text, /Vote saved/);
  assert.match((await t.press(`mn:cast:${id}:0`, { values: [String(getOut)] })).text, /Vote updated/);
  await t.press(`mn:cast:${id}:0`, { user: 'member-2', values: [String(getOut)] });
  await t.press(`mn:cast:${id}:0`, { user: 'member-3', values: [String(coraline)] });
  await t.press(`mn:cast:${id}:0`, { user: 'member-4', values: [String(coraline)] });
  t.clock.now += 6000;
  await t.heartbeat();
  assert.match(textOf(card), /2-way tie for the lead/);
  assert.match(textOf(card), /50% · 2 votes/);
  assert.match(textOf(card), /4 participants/);
  assert.doesNotMatch(textOf(card), /member-|<@/, 'voters are never shown');
  await t.press(`mn:cast:${id}:0`, { user: 'member-3', values: [String(getOut)] });

  t.clock.now = t.store.event(GUILD, id).closes_at;
  await t.heartbeat();
  assert.equal(t.store.event(GUILD, id).status, 'closed');
  assert.equal(t.channel.all().length, 1, 'nothing is announced automatically');
  assert.match(textOf(card), /Winner: \*\*Get Out\*\*/);

  assert.ok((await t.admin('mn:panel')).ids.includes(`mn:confirmannounce:${id}`));
  await t.admin(`mn:announce:${id}`);
  assert.match((await t.admin(`mn:announce:${id}`)).text, /only be announced once/);
  assert.equal(t.channel.all().length, 2);
  assert.match(textOf(t.channel.all()[1]), /75%/);
  assert.equal(t.store.event(GUILD, id).status, 'announced');
  assert.deepEqual(t.errors, []);
});

test('ties are announced as ties and an empty vote has no winner', async () => {
  const t = setup();
  const run = async (n) => { await t.admin(`mn:close:${n.id}`); await t.admin(`mn:announce:${n.id}`); };
  const tied = t.night({ name: 'Tie' });
  t.store.vote(GUILD, tied.id, 'a', tied.movies[0]);
  t.store.vote(GUILD, tied.id, 'b', tied.movies[1]);
  await run(tied);
  await run(t.night({ name: 'Empty' }));
  const all = t.channel.all().map(textOf).join('\n');
  assert.match(all, /2-way tie!/);
  assert.match(all, /No votes were cast/);
});

test('votes are batched into one card edit, and unchanged cards are not edited', async () => {
  const t = setup();
  const n = t.night();
  await t.heartbeat();
  t.clock.now += 6000;
  t.store.vote(GUILD, n.id, 'a', n.movies[0]);
  await t.heartbeat();
  const edits = t.discord.control.edits;
  for (const user of ['b', 'c', 'd']) {
    await t.press(`mn:cast:${n.id}:0`, { user, values: [String(n.movies[1])] });
  }
  assert.equal(t.discord.control.edits, edits, 'held back');
  t.clock.now += 6000;
  await t.heartbeat();
  assert.equal(t.discord.control.edits, edits + 1);
  t.publisher.verify();
  await t.heartbeat();
  assert.equal(t.discord.control.edits, edits + 1);
  t.publisher.stop();
});

test('closed voting can be reopened until it is announced', async () => {
  const t = setup();
  const n = t.night();
  await t.admin(`mn:close:${n.id}`);
  assert.equal((await t.admin(`mn:reopen:${n.id}`)).modal.custom_id, `mn:savereopen:${n.id}`);
  await t.admin(`mn:savereopen:${n.id}`, { fields: { closes: 'friday 6pm' } });
  assert.equal(t.store.event(GUILD, n.id).status, 'voting');
});

test('form mistakes keep what was typed', async () => {
  const t = setup();
  const failed = await t.admin('mn:savecreate', { fields: { name: 'Oops', starts: 'sometime soon' } });
  assert.match(failed.text, /couldn’t read/);
  assert.match(JSON.stringify((await t.admin('mn:create')).modal), /sometime soon/);
});
