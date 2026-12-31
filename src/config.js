'use strict';
const path = require('node:path');
const { checkTimezone } = require('./core/time');

function loadConfig(env = process.env) {
  if (!env.DISCORD_TOKEN) throw new Error('Missing DISCORD_TOKEN. Copy .env.example to .env and fill it in.');
  const root = path.join(__dirname, '..');
  return {
    token: env.DISCORD_TOKEN,
    devGuildId: env.DEV_GUILD_ID || null,
    tmdbToken: env.TMDB_API_TOKEN?.trim() || null,
    databasePath: path.resolve(root, env.DATABASE_PATH || 'data/movie-night.sqlite'),
    defaultTimezone: checkTimezone(env.DEFAULT_TIMEZONE || 'Australia/Sydney'),
  };
}

module.exports = { loadConfig };
