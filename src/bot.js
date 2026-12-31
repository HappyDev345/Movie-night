'use strict';
const { Events } = require('discord.js');
const { createApp } = require('./app');
const { command } = require('./discord/handlers/setup');

const HEARTBEAT = 15_000;

/**
 * Commands registered in one server sit alongside global ones, so the old bot's
 * server commands would linger forever. Remove them when registering globally.
 */
async function registerCommands(client, devGuildId, log = console) {
  if (devGuildId) {
    await client.application.commands.set([command], devGuildId);
    return;
  }
  await client.application.commands.set([command]);
  for (const guildId of client.guilds.cache.keys()) {
    await client.application.commands.set([], guildId)
      .catch((error) => log.warn(`Could not clear old commands in ${guildId}:`, error.message));
  }
}

/** Connects the app to a Discord client. Nothing runs until the client is ready. */
function createBot({ client, db, config, now, log = console }) {
  const app = createApp({ db, client, config, now, log });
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
    await heartbeat();
    timer = setInterval(heartbeat, HEARTBEAT);
    try {
      await registerCommands(client, config.devGuildId, log);
    } catch (error) {
      log.error('Could not register /movie-night:', error.message);
    }
    log.log(`Ready as ${client.user.tag}. New server? Run /movie-night setup.`);
  }

  const deleted = (message) => app.publisher.messageDeleted(message.id)
    .catch((error) => log.error('Could not restore a deleted message:', error.message));

  client.once(Events.ClientReady, ready);
  client.on(Events.InteractionCreate, app.handle);
  client.on(Events.MessageDelete, deleted);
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
