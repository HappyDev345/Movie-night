'use strict';
/* The short private summary shown by /next-movie, with a button to the card. */
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { STATUS, time, safe, embed, view } = require('./common');

function summary(store, event) {
  const status = STATUS[event.status];
  const lines = [`**When:** ${time(event.starts_at, 'F')} (${time(event.starts_at, 'R')})`,
    `**Status:** ${status.icon} ${status.label}`];
  if (['scheduled', 'collecting_suggestions'].includes(event.status)) lines.push(`**Suggestions close:** ${time(event.opens_at, 'f')}`);
  if (event.status === 'voting') lines.push(`**Voting closes:** ${time(event.closes_at, 'f')}`);
  if (event.status === 'runoff') lines.push(`**Tie-breaker closes:** ${time(event.runoff_ends_at, 'f')}`);
  const winner = event.winner_movie_id && store.movies(event.id).find((m) => m.id === event.winner_movie_id);
  if (winner) lines.push(`**We’re watching:** ${safe(winner.title)}`);

  const card = store.db.prepare('SELECT channel_id, message_id FROM messages WHERE key = ?').get(`dashboard:${event.guild_id}`);
  const link = card?.message_id && new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link)
    .setLabel('View Movie Night').setURL(`https://discord.com/channels/${event.guild_id}/${card.channel_id}/${card.message_id}`));
  return view(embed('🍿 Next movie night', lines.join('\n'), status.color), link ? [link] : []);
}

module.exports = { summary };
