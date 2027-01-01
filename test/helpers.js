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
  const ids = components.flatMap((r) => r.components.map((c) => c.custom_id).filter(Boolean));
  assert.equal(new Set(ids).size, ids.length, `duplicate custom ids: ${ids}`);
  for (const row of components) {
    assert.ok(row.components.length <= 5);
    for (const c of row.components) {
      assert.ok(c.url || c.custom_id.length <= 100);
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
  const control = { failEvents: 0, edits: 0, refuse: null, failSends: 0, loseResponses: 0, sends: 0, permissions: new PermissionsBitField(PermissionsBitField.All) };
  const gone = () => Object.assign(new Error('Unknown Message'), { code: 10008 });

  function channel(id) {
    if (!channels.has(id)) {
      const store = new Map();
      channels.set(id, {
        id,
        type: id.startsWith('voice') ? ChannelType.GuildVoice : ChannelType.GuildText,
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
  // Scheduled events, shared by every fake server.
  const scheduled = new Map();
  const unknown = () => Object.assign(new Error('Unknown Guild Scheduled Event'), { code: 10070 });
  const calls = { create: 0, edit: 0 };
  const guilds = new Map();
  function guild(guildId) {
    const manager = {
      async create(options) {
        if (control.failEvents > 0) { control.failEvents -= 1; throw new Error('Missing Permissions'); }
        calls.create += 1;
        const event = {
          id: `ev-${nextId++}`, guildId, creatorId: BOT, status: 1, ...options,
          async edit(next) { calls.edit += 1; Object.assign(event, next); return event; },
          async setStatus(status) { event.status = status; return event; },
        };
        scheduled.set(event.id, event);
        return event;
      },
      async fetch(query) {
        if (!query) return new Map([...scheduled].filter(([, e]) => e.guildId === guildId));
        if (!scheduled.has(query.guildScheduledEvent)) throw unknown();
        return scheduled.get(query.guildScheduledEvent);
      },
    };
    if (!guilds.has(guildId)) guilds.set(guildId, { id: guildId, scheduledEvents: manager });
    return guilds.get(guildId);
  }
  const presence = [];
  const client = {
    user: { id: BOT, setPresence: (p) => presence.push(p.activities[0]?.state ?? null) },
    channels: { fetch: async (id) => channel(id) },
    guilds: { fetch: async (id) => guild(id), cache: new Map() },
  };
  return { client, channel, control, scheduled, calls, presence };
}

const film = (id, title, genre, extra = {}) => ({
  id, title, genre_ids: [genre], release_date: '2014-05-01', overview: `About ${title}.`,
  poster_path: `/${id}.jpg`, vote_average: 8.1, vote_count: 5000, adult: false, ...extra,
});
const FILMS = [film(1, 'Alpha', 1), film(2, 'Bravo', 2), film(3, 'Charlie', 3), film(4, 'Delta', 4),
  film(5, 'Echo', 5), film(6, 'Foxtrot', 6), film(7, 'Grown Ups Only', 7, { adult: true }),
  film(157336, 'Interstellar', 878)];

/** A stand-in for api.themoviedb.org. */
function fakeTmdb() {
  const api = { down: false, requests: [], films: FILMS };
  api.fetch = async (url) => {
    const { pathname, searchParams } = new URL(url);
    api.requests.push(pathname);
    if (api.down) return { ok: false, status: 503, headers: new Map() };
    let body;
    if (pathname.endsWith('/configuration')) {
      body = { images: { secure_base_url: 'https://image.tmdb.org/t/p/', poster_sizes: ['w92', 'w342'] } };
    } else if (pathname.endsWith('/search/movie')) {
      const query = searchParams.get('query').toLowerCase();
      body = { results: api.films.filter((f) => f.title.toLowerCase().includes(query)) };
    } else if (/\/movie\/\d+$/.test(pathname)) {
      body = api.films.find((f) => f.id === Number(pathname.split('/').pop()));
    } else body = { results: api.films };
    return { ok: true, status: 200, headers: new Map(), json: async () => body };
  };
  return api;
}

function setup({ file = ':memory:', discord = fakeDiscord(), clock = { now: NOW }, configure = true, token = null,
  tmdbApi = fakeTmdb(), random } = {}) {
  const db = openDatabase(file, { warn() {} });
  const errors = [];
  const app = createApp({
    db,
    client: discord.client,
    config: { defaultTimezone: 'Australia/Sydney', tmdbToken: token },
    now: () => clock.now,
    random,
    fetch: tmdbApi.fetch,
    log: { error: (...a) => errors.push(a.join(' ')), warn() {} },
  });
  const settings = { channelId: 'channel-1', voiceChannelId: 'voice-1', timezone: 'Australia/Sydney' };
  if (configure) app.store.configureGuild(GUILD, settings);

  /** Simulates a click, menu choice or form submission and returns what came back. */
  async function press(customId, { user = 'member-1', admin = false, values, fields, guildId = GUILD, ephemeral = true, roles = [] } = {}) {
    const out = { replies: [], modal: null };
    const record = (payload) => out.replies.push(payload.embeds ? { ...payload, ...checkPayload(payload) } : payload);
    await app.handle({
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
      async followUp(p) { record(p); },
      async showModal(m) { out.modal = m.toJSON(); },
    });
    const last = out.replies.at(-1);
    return { ...out, last, text: last ? textOf(last) : '', ids: last ? idsOf(last) : [] };
  }
  const admin = (customId, options = {}) => press(customId, { user: 'admin', admin: true, ...options });

  /** Schedules a night (4 days out by default) and runs the bot once. */
  async function night({ date = '2027-01-08', time = '19:00', movies = 'Arrival\nPaddington', guildId = GUILD } = {}) {
    const { id } = app.store.createEvent(guildId, 'admin', { date, time });
    await app.automate(guildId);
    if (movies) app.store.addMovies(guildId, id, movies);
    await app.automate(guildId);
    return { id, movies: app.store.movies(id).map((m) => m.id) };
  }
  const event = (id) => app.store.byId(id);
  /** Moves the clock and lets the scheduler run. */
  const at = async (ms) => { clock.now = ms; await app.heartbeat(); };
  const posts = (pattern, channelId = 'channel-1') => discord.channel(channelId).all().filter((m) => pattern.test(textOf(m)));
  const card = () => discord.channel('channel-1').all().find((m) => idsOf(m).includes('mn:panel'));

  return { db, ...app, discord, tmdbApi, clock, errors, press, admin, night, event, at, posts, card,
    channel: discord.channel('channel-1') };
}

const HOUR = 3600_000;
module.exports = { setup, fakeDiscord, fakeTmdb, textOf, idsOf, NOW, GUILD, HOUR, FILMS };
