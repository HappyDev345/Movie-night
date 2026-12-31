'use strict';
const { ActivityType } = require('discord.js');

const ROTATE_EVERY = 3 * 60_000;
const HOUR = 3600_000;

function messagesFor(store, event) {
  if (!event) return ['Waiting for the next movie night 🍿', 'Looking for something to watch...', 'Ready for movie night?'];
  if (['scheduled', 'collecting_suggestions'].includes(event.status)) {
    return ['Collecting movie suggestions', 'What should we watch?', 'Waiting for your suggestions 🍿'];
  }
  if (event.status === 'voting' || event.status === 'runoff') {
    const count = store.results(event.id, event.status === 'runoff' ? 'runoff' : 'main').total;
    return [event.status === 'runoff' ? 'Tie-breaker time!' : 'Voting is underway!',
      `${count} ${count === 1 ? 'person has' : 'people have'} voted`, 'Choose your next movie!'];
  }
  const winner = store.movies(event.id).find((m) => m.id === event.winner_movie_id);
  const left = event.starts_at - store.now();
  if (left <= 0) return ['Movie night is on! 🎬'];
  const soon = left < 24 * HOUR
    ? [left < HOUR ? `Movie night in ${Math.ceil(left / 60_000)} minutes!` : `Movie night in ${Math.round(left / HOUR)} hours!`,
      'Getting the popcorn ready 🍿']
    : ['Movie night is coming up!'];
  return [winner ? `We’re watching ${winner.title}!` : 'Movie night is coming up!', ...soon];
}

/**
 * A bot has one status across all servers, so live details are only shown when
 * it serves a single server. Otherwise one server would see another's movie.
 */
function createPresence({ store, client, log = console }) {
  let turn = 0;
  let last = null;
  let rotatedAt = -Infinity;
  return {
    update() {
      if (store.now() - rotatedAt < ROTATE_EVERY) return;
      const guilds = store.db.prepare('SELECT guild_id, statuses FROM guilds').all();
      const wanted = guilds.filter((g) => g.statuses);
      let text = null;
      if (wanted.length || !guilds.length) {
        const list = messagesFor(store, guilds.length === 1 ? store.activeEvent(guilds[0].guild_id) : null);
        text = list[turn++ % list.length].slice(0, 128);
      }
      rotatedAt = store.now();
      if (text === last) return;
      try {
        client.user.setPresence({ activities: text ? [{ type: ActivityType.Custom, name: 'custom', state: text }] : [] });
        last = text;
      } catch (error) {
        log.error('Could not set the status:', error.message);
      }
    },
  };
}

module.exports = { createPresence, messagesFor };
