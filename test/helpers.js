'use strict';
const assert = require('node:assert/strict');
const { ChannelType, MessageFlags, PermissionsBitField } = require('discord.js');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/app');

const NOW = Date.UTC(2027, 0, 4, 0, 0); // Monday 11:00 in Sydney
const BOT = 'bot-user';
const GUILD = '111111111111111111';

/** Fails if Discord would reject the message. */
function checkPayload(payload) {
  const embeds = (payload.embeds ?? []).map((e) => e.toJSON());
  const components = (payload.components ?? []).map((c) => c.toJSON());
  assert.ok((payload.content ?? '').length <= 2000);
  assert.ok(components.length <= 5, 'too many rows');
  const ids = components.flatMap((r) => r.components.map((c) => c.custom_id));
  assert.equal(new Set(ids).size, ids.length, `duplicate custom ids: ${ids}`);
  for (const row of components) {
    assert.ok(row.components.length <= 5);
    for (const c of row.components) {
      assert.ok(c.custom_id.length <= 100);
      if (c.options) assert.ok(c.options.length >= 1 && c.options.length <= 25);
    }
  }
  let total = 0;
  for (const e of embeds) {
    assert.ok((e.fields?.length ?? 0) <= 25);
    total += (e.title?.length ?? 0) + (e.description?.length ?? 0) + (e.footer?.text.length ?? 0)
      + (e.fields ?? []).reduce((n, f) => n + f.name.length + f.value.length, 0);
  }
  assert.ok(total <= 6000, 'embeds too long');
  return { content: payload.content ?? '', embeds, components };
}

const textOf = (message) => JSON.stringify([message.content, message.embeds]);
const idsOf = (message) => (message.components ?? []).flatMap((r) => r.components.map((c) => c.custom_id));

function fakeDiscord() {
  const channels = new Map();
  let nextId = 1;
  const control = { edits: 0, refuse: null, failSends: 0, loseResponses: 0, sends: 0, permissions: new PermissionsBitField(PermissionsBitField.All) };
  const gone = () => Object.assign(new Error('Unknown Message'), { code: 10008 });

  function channel(id) {
    if (!channels.has(id)) {
      const store = new Map();
      channels.set(id, {
        id,
        type: ChannelType.GuildText,
        permissionsFor: () => control.permissions,
        all: () => [...store.values()],
        remove: (messageId) => store.delete(messageId),
        messages: {
          async fetch(query) {
            if (query.limit) return new Map([...store].reverse().slice(0, query.limit));
            if (!store.has(query.message)) throw gone();
            return store.get(query.message);
          },
        },
        async send(payload) {
          if (control.refuse === id) throw Object.assign(new Error('Missing Permissions'), { code: 50013, status: 403 });
          if (control.failSends > 0) { control.failSends -= 1; throw new Error('Missing Access'); }
          const message = {
            id: `msg-${nextId++}`,
            author: { id: BOT },
            ...checkPayload(payload),
            async edit(next) {
              if (!store.has(message.id)) throw gone();
              control.edits += 1;
              Object.assign(message, checkPayload(next));
            },
            async delete() { store.delete(message.id); },
          };
          store.set(message.id, message);
          control.sends += 1;
          if (control.loseResponses > 0) { control.loseResponses -= 1; throw new Error('socket hang up'); }
          return message;
        },
      });
    }
    return channels.get(id);
  }
  const client = { user: { id: BOT }, channels: { fetch: async (id) => channel(id) } };
  return { client, channel, control };
}

function setup({ file = ':memory:', discord = fakeDiscord(), clock = { now: NOW }, configure = true } = {}) {
  const db = openDatabase(file);
  const errors = [];
  const app = createApp({
    db,
    client: discord.client,
    config: { defaultTimezone: 'Australia/Sydney' },
    now: () => clock.now,
    log: { error: (...a) => errors.push(a.join(' ')), warn() {} },
  });
  if (configure) app.store.configureGuild(GUILD, { channelId: 'channel-1', timezone: 'Australia/Sydney' });

  /** Simulates a click, menu choice or form submission and returns what came back. */
  async function press(customId, { user = 'member-1', admin = false, values, fields, guildId = GUILD, ephemeral = true, roles = [] } = {}) {
    const out = { replies: [], modal: null, isFollowUp: false };
    const record = (payload) => out.replies.push(payload.embeds ? { ...payload, ...checkPayload(payload) } : payload);
    const interaction = {
      customId,
      guildId,
      values,
      user: { id: user },
      memberPermissions: new PermissionsBitField(admin ? PermissionsBitField.Flags.ManageGuild : 0n),
      member: { roles },
      message: { flags: { has: (f) => ephemeral && f === MessageFlags.Ephemeral } },
      fields: { getTextInputValue: (name) => fields[name] ?? '' },
      isChatInputCommand: () => false,
      isAutocomplete: () => false,
      isMessageComponent: () => !fields,
      isModalSubmit: () => Boolean(fields),
      async deferUpdate() { this.deferred = true; },
      async deferReply() { this.deferred = true; },
      async reply(p) { this.replied = true; record(p); },
      async editReply(p) { record(p); },
      async followUp(p) { out.isFollowUp = true; record(p); },
      async showModal(m) { out.modal = m.toJSON(); },
    };
    await app.handle(interaction);
    const last = out.replies.at(-1);
    return { ...out, last, text: last ? textOf(last) : '', ids: last ? idsOf(last) : [] };
  }

  const admin = (customId, options = {}) => press(customId, { user: 'admin', admin: true, ...options });

  /** A night made through the store; any current one is cancelled, as only one can be active. */
  function night({ movies = 'Arrival\nPaddington', open = true, guildId = GUILD, name = 'Friday' } = {}) {
    const active = app.store.activeEvent(guildId);
    if (active && active.status !== 'announced') app.store.cancelEvent(guildId, active.id);
    const event = app.store.createEvent(guildId, 'admin', { name, starts: '2027-01-08 19:00', closes: '2027-01-08 17:00' });
    app.store.addMovies(guildId, event.id, movies);
    if (open) app.store.openVoting(guildId, event.id);
    return { id: event.id, movies: app.store.movies(event.id).map((m) => m.id) };
  }

  return { db, ...app, discord, clock, errors, press, admin, night, channel: discord.channel('channel-1') };
}

module.exports = { setup, fakeDiscord, textOf, idsOf, NOW, GUILD };
