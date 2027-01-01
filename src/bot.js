'use strict';
const { Events } = require('discord.js');
const { createApp } = require('./app');
const { commands } = require('./discord/handlers/setup');

const HEARTBEAT = 15_000;

/**
 * Commands registered in one server sit alongside global ones, so the old bot's
 * server commands would linger forever. Remove them when registering globally.
 */
async function registerCommands(client, devGuildId, log = console) {
  if (devGuildId) {
    await client.application.commands.set(commands, devGuildId);
    return;
  }
  await client.application.commands.set(commands);
  for (const guildId of client.guilds.cache.keys()) {
    await client.application.commands.set([], guildId)
      .catch((error) => log.warn(`Could not clear old commands in ${guildId}:`, error.message));
  }
}

/** Connects the app to a Discord client. Nothing runs until the client is ready. */
function createBot({ client, db, config, now, fetch, log = console }) {
  const app = createApp({ db, client, config, now, fetch, log });
  let timer;
  let ticking = false;

  async function heartbeat() {
    if (ticking) return;
    ticking = true;
    try { await app.heartbeat(); } catch (error) { log.error('Scheduled tasks failed:', error); }
    ticking = false;
  }

  async function ready() {
    // The card and deadlines must not depend on command registration succeeding.
    app.publisher.verify();
    app.events.verify();
    await heartbeat();
    timer = setInterval(heartbeat, HEARTBEAT);
    try {
      await registerCommands(client, config.devGuildId, log);
    } catch (error) {
      log.error('Could not register the slash commands:', error.message);
    }
    log.log(`Ready as ${client.user.tag}. New server? Run /movie-night-setup.`);
    if (!app.tmdb.enabled) log.warn('No TMDB_API_TOKEN: nights will start without automatic picks.');
  }

  const deleted = (message) => app.publisher.messageDeleted(message.id)
    .catch((error) => log.error('Could not restore a deleted message:', error.message));

  client.once(Events.ClientReady, ready);
  client.on(Events.InteractionCreate, app.handle);
  client.on(Events.GuildScheduledEventDelete, (e) => app.events.deleted(e.id)
    .catch((error) => log.error('Could not restore a deleted event:', error.message)));
  client.on(Events.MessageDelete, deleted);
  client.on(Events.MessageCreate, (message) => app.sticky.messageCreated(message)
    .catch((error) => log.error('Sticky message failed:', error.message)));
  client.on(Events.MessageBulkDelete, (messages) => messages.forEach(deleted));
  client.on(Events.Error, (error) => log.error('Discord client error:', error));

  return {
    ...app,
    stop() {
      clearInterval(timer);
      app.publisher.stop();
    },
  };
}

module.exports = { createBot, registerCommands };
