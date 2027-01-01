'use strict';
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const Database = require('better-sqlite3');
const { Events } = require('discord.js');
const { createBot, registerCommands } = require('../src/bot');
const { openDatabase } = require('../src/db/index');
const { fakeDiscord, idsOf, NOW, GUILD } = require('./helpers');

const root = path.join(__dirname, '..');
const NAMES = ['movie-night', 'movie-night-setup', 'next-movie', 'my-suggestions', 'movie-history', 'movie-stats'];
const quiet = { log() {}, warn() {}, error() {} };

function fakeClient() {
  const discord = fakeDiscord();
  const registered = [];
  const client = Object.assign(new EventEmitter(), discord.client, {
    application: { commands: { set: async (list, guildId) => registered.push([list.map((c) => c.name), guildId]) } },
    guilds: { fetch: discord.client.guilds.fetch, cache: new Map([[GUILD, {}]]) },
  });
  return { client, discord, registered };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('npm start runs src/index.js, which loads and checks its configuration', () => {
  assert.equal(require('../package.json').scripts.start, 'node src/index.js');
  // An empty variable wins over .env, so this can never log in for real.
  const run = spawnSync(process.execPath, ['src/index.js'], { cwd: root, env: { ...process.env, DISCORD_TOKEN: '' }, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Missing DISCORD_TOKEN/);
});

test('global registration replaces old server commands; dev mode stays in one server', async () => {
  const global = fakeClient();
  await registerCommands(global.client, null, quiet);
  assert.deepEqual(global.registered, [[NAMES, undefined], [[], GUILD]]);
  const dev = fakeClient();
  await registerCommands(dev.client, 'dev', quiet);
  assert.deepEqual(dev.registered, [[NAMES, 'dev']]);
});

test('ready publishes the card, restart restores a deleted one, deletions are handled', async (context) => {
  const db = openDatabase(':memory:', quiet);
  const { client, discord } = fakeClient();
  const channel = discord.channel('channel-1');
  const start = async () => {
    client.removeAllListeners();
    const bot = createBot({ client, db, config: { defaultTimezone: 'UTC' }, now: () => NOW, log: quiet });
    context.after(() => bot.stop());
    client.emit(Events.ClientReady);
    await settle();
    await bot.publisher.flush(GUILD);
    return bot;
  };
  const first = await start();
  assert.equal(channel.all().length, 0, 'nothing to post before setup');
  first.store.configureGuild(GUILD, { channelId: 'channel-1', timezone: 'UTC' });
  await first.publisher.flush(GUILD);
  first.stop();

  channel.remove(channel.all()[0].id); // deleted while offline
  const second = await start();
  assert.equal(channel.all().length, 1);

  const [card] = channel.all();
  assert.ok(idsOf(card).includes('mn:panel'));
  channel.remove(card.id);
  client.emit(Events.MessageDelete, { id: card.id });
  await settle();
  await second.publisher.flush(GUILD);
  assert.equal(channel.all().length, 1);
  assert.notEqual(channel.all()[0].id, card.id);
});

test('the old bot’s database is left alone and a new one is used beside it', (context) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mn-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'movie-nights.sqlite');
  const old = new Database(file);
  old.exec("CREATE TABLE movie_nights (id INTEGER); CREATE TABLE movies (id INTEGER); INSERT INTO movie_nights VALUES (7)");
  old.close();

  for (let start = 0; start < 2; start += 1) {
    const db = openDatabase(file, quiet);
    assert.equal(db.name, path.join(dir, 'movie-nights-v2.sqlite'));
    assert.equal(db.pragma('user_version', { simple: true }), 6);
    db.close();
  }
  const untouched = new Database(file, { readonly: true });
  assert.equal(untouched.prepare('SELECT id FROM movie_nights').pluck().get(), 7);
  assert.equal(untouched.pragma('user_version', { simple: true }), 0);
  untouched.close();
});
