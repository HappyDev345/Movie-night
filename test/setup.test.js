'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { PermissionsBitField } = require('discord.js');
const { command } = require('../src/discord/handlers/setup');
const { setup, GUILD } = require('./helpers');

async function run(t, sub, { admin = true, options = {}, replies = [], modals = [] } = {}) {
  await t.handle({
    commandName: 'movie-night',
    guildId: GUILD,
    channelId: 'channel-1',
    client: t.discord.client,
    guild: { members: { me: {} } },
    memberPermissions: new PermissionsBitField(admin ? PermissionsBitField.Flags.ManageGuild : 0n),
    user: { id: 'admin' },
    member: { roles: [] },
    options: {
      getSubcommand: () => sub,
      getChannel: () => null,
      getRole: () => null,
      getString: (name) => options[name] ?? null,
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
const runSetup = (t, options) => run(t, 'setup', options);

test('setup creates one dashboard, then updates it', async () => {
  const t = setup({ configure: false });
  assert.match(await runSetup(t), /Event card created/);
  assert.match(await runSetup(t), /Event card updated/);
  assert.equal(t.channel.all().length, 1);
  assert.doesNotThrow(() => command.toJSON());
});

test('setup refuses members, bad timezones and missing permissions', async () => {
  const t = setup({ configure: false });
  assert.match(await runSetup(t, { admin: false }), /Manage Server/);
  assert.match(await runSetup(t, { options: { timezone: 'Mars/Base' } }), /not a timezone/);
  t.discord.control.permissions = new PermissionsBitField(0n);
  assert.match(await runSetup(t), /Send Messages/);
  assert.equal(t.channel.all().length, 0);
});

test('create opens a form for organisers only, one active night at a time; help is open to all', async () => {
  const t = setup();
  const modals = [];
  await run(t, 'create', { modals });
  assert.equal(modals[0].custom_id, 'mn:savecreate');
  assert.match(await run(t, 'create', { admin: false }), /Only organisers/);
  t.night();
  assert.match(await run(t, 'create'), /still active/);
  assert.match(await run(t, 'help', { admin: false }), /How Movie Night works/);
});
