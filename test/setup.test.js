'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { PermissionsBitField } = require('discord.js');
const { commands } = require('../src/discord/handlers/setup');
const { setup } = require('./helpers');

async function run(t, name, { admin = true, options = {}, replies = [], modals = [] } = {}) {
  await t.handle({
    commandName: name,
    guildId: '111111111111111111',
    channelId: 'channel-1',
    client: t.discord.client,
    guild: { members: { me: {} } },
    memberPermissions: new PermissionsBitField(admin ? PermissionsBitField.Flags.ManageGuild : 0n),
    user: { id: 'admin' },
    member: { roles: [] },
    options: {
      getChannel: (key) => (options[key] ? { id: options[key] } : null),
      getRole: () => null,
      getString: (key) => options[key] ?? null,
      getInteger: (key) => options[key] ?? null,
      getBoolean: (key) => options[key] ?? null,
    },
    isChatInputCommand: () => true,
    isAutocomplete: () => false,
    async deferReply() { this.deferred = true; },
    async reply(p) { replies.push(p.embeds?.[0] ? p.embeds[0].toJSON().title : p.content); },
    async editReply(p) { replies.push(p.content ?? p); },
    async followUp(p) { replies.push(p.content); },
    async showModal(m) { modals.push(m.toJSON()); },
  });
  return replies.join('\n');
}
const runSetup = (t, options = {}, extra = {}) => run(t, 'movie-night-setup', { options: { voice_channel: 'voice-1', ...options }, ...extra });

test('setup saves the settings and posts one card', async () => {
  const t = setup({ configure: false });
  assert.match(await runSetup(t, { duration: 180, reminders: '2h, 30m' }), /Reminders: 2h, 30m/);
  await runSetup(t);
  assert.equal(t.channel.all().length, 1);
  const settings = t.store.guild('111111111111111111');
  assert.deepEqual([settings.duration_min, settings.reminders, settings.voice_channel_id], [180, '120,30', 'voice-1']);
  for (const command of commands) assert.doesNotThrow(() => command.toJSON());
});

test('setup refuses members, bad values and missing permissions', async () => {
  const t = setup({ configure: false });
  assert.match(await runSetup(t, {}, { admin: false }), /Manage Server/);
  assert.match(await run(t, 'movie-night-setup'), /voice_channel/);
  assert.match(await runSetup(t, { timezone: 'Mars/Base' }), /not a timezone/);
  t.discord.control.permissions = new PermissionsBitField(0n);
  assert.match(await runSetup(t), /Send Messages/);
  assert.equal(t.channel.all().length, 0);
});

test('/movie-night opens the form for organisers, one night at a time', async () => {
  const t = setup();
  const modals = [];
  await run(t, 'movie-night', { modals });
  assert.equal(modals[0].custom_id, 'mn:savecreate');
  assert.equal(modals[0].components.length, 2, 'only date and time');
  assert.match(await run(t, 'movie-night', { admin: false }), /Only organisers/);
  await t.night();
  assert.match(await run(t, 'movie-night'), /already active/);
});
