'use strict';
const path = require('node:path');
const { Client, GatewayIntentBits, Partials } = require('discord.js');
const { loadConfig } = require('./config');
// Explicit path: a leftover src/db.js from the old bot must never be picked up.
const { openDatabase } = require('./db/index');
const { createBot } = require('./bot');

function main() {
  try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const config = loadConfig();
  const db = openDatabase(config.databasePath);
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildScheduledEvents],
    // So deletions of things created before a restart are still reported.
    partials: [Partials.Message, Partials.GuildScheduledEvent],
  });
  const bot = createBot({ client, db, config });

  async function shutdown(code = 0) {
    bot.stop();
    await client.destroy();
    db.close();
    process.exit(code);
  }
  process.once('SIGINT', () => shutdown());
  process.once('SIGTERM', () => shutdown());

  client.login(config.token).catch(async (error) => {
    console.error('Could not log in to Discord:', error.message);
    await shutdown(1);
  });
}

try { main(); } catch (error) {
  console.error('Could not start:', error.message);
  process.exit(1);
}
