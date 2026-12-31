'use strict';
const path = require('node:path');
const { Client, Events, GatewayIntentBits, Partials } = require('discord.js');
const { loadConfig } = require('./config');
const { openDatabase } = require('./db');
const { createApp } = require('./app');
const { command } = require('./discord/handlers/setup');

try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const config = loadConfig();
const db = openDatabase(config.databasePath);
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],
  partials: [Partials.Message], // so deletions of old messages are still reported
});
const app = createApp({ db, client, config });
let timer;
let ticking = false;

async function heartbeat() {
  if (ticking) return;
  ticking = true;
  try { await app.heartbeat(); } catch (error) { console.error('Scheduled tasks failed:', error); }
  ticking = false;
}

client.once(Events.ClientReady, async () => {
  try {
    if (config.devGuildId) await client.application.commands.set([command], config.devGuildId);
    else await client.application.commands.set([command]);
    app.publisher.verify();
    await heartbeat(); // also handles deadlines missed while offline
    timer = setInterval(heartbeat, 15_000);
    console.log(`Ready as ${client.user.tag}. Run /movie-night in your server.`);
  } catch (error) {
    console.error('Startup failed:', error);
    await shutdown(1);
  }
});

client.on(Events.InteractionCreate, app.handle);
const deleted = (message) => app.publisher.messageDeleted(message.id).catch((e) => console.error(e));
client.on(Events.MessageDelete, deleted);
client.on(Events.MessageBulkDelete, (messages) => messages.forEach(deleted));
client.on(Events.Error, (error) => console.error('Discord client error:', error));

async function shutdown(code = 0) {
  clearInterval(timer);
  app.publisher.stop();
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
