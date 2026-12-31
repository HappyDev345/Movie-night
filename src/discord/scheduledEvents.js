'use strict';
/* Keeps each night's Discord Scheduled Event in step with the database. */
const { createHash } = require('node:crypto');
const {
  ChannelType, GuildScheduledEventEntityType, GuildScheduledEventPrivacyLevel, GuildScheduledEventStatus: Status,
} = require('discord.js');

const UNKNOWN_EVENT = 10070;

function createScheduledEvents({ store, client, log = console }) {
  const { db } = store;
  const queues = new Map();
  const update = (id, fields) => {
    const names = Object.keys(fields);
    db.prepare(`UPDATE events SET ${names.map((n) => `${n} = ?`).join(', ')} WHERE id = ?`).run(...names.map((n) => fields[n]), id);
  };
  const marker = (row) => `ref MN-${row.id}`;

  function desired(row) {
    const winner = row.winner_movie_id && store.movies(row.id).find((m) => m.id === row.winner_movie_id);
    const name = winner ? `${row.name}: ${winner.title}` : `${row.name} – Movie TBC`;
    const description = winner
      ? `We’re watching ${winner.title}${winner.year ? ` (${winner.year})` : ''}!\n\n${winner.overview ?? ''}`
      : 'The movie will be chosen by vote. Suggest and vote on the Movie Night card.';
    return {
      phase: row.status === 'cancelled' || row.status === 'completed' ? row.status
        : store.now() >= row.starts_at ? 'live' : 'upcoming',
      name: name.slice(0, 100),
      description: `${description.slice(0, 950)}\n\n${marker(row)}`,
      start: row.starts_at,
      end: row.starts_at + row.duration_min * 60_000,
      channel: store.guild(row.guild_id).voice_channel_id,
    };
  }

  async function apply(row, want) {
    const guild = await client.guilds.fetch(row.guild_id);
    const manager = guild.scheduledEvents;
    let existing = null;
    if (row.discord_event_id) {
      existing = await manager.fetch({ guildScheduledEvent: row.discord_event_id, force: true }).catch((error) => {
        if (error.code === UNKNOWN_EVENT) return null;
        throw error;
      });
    }
    if (want.phase === 'cancelled' || want.phase === 'completed') {
      if (existing?.status === Status.Scheduled && want.phase === 'cancelled') await existing.setStatus(Status.Canceled);
      else if (existing?.status === Status.Scheduled) {
        await (await existing.setStatus(Status.Active)).setStatus(Status.Completed);
      } else if (existing?.status === Status.Active) await existing.setStatus(Status.Completed);
      return;
    }
    // Someone ended or cancelled it in Discord: leave their choice alone.
    if (existing && ![Status.Scheduled, Status.Active].includes(existing.status)) return;

    if (!existing) {
      if (want.phase !== 'upcoming' || !want.channel) return;
      // A send whose answer was lost leaves an event we can recognise.
      existing = [...(await manager.fetch()).values()]
        .find((e) => e.creatorId === client.user.id && e.description?.endsWith(marker(row))) ?? null;
    }
    const channelId = want.channel ?? existing?.channelId;
    const channel = await client.channels.fetch(channelId);
    const fields = {
      name: want.name,
      description: want.description,
      channel: channelId,
      entityType: channel.type === ChannelType.GuildStageVoice
        ? GuildScheduledEventEntityType.StageInstance : GuildScheduledEventEntityType.Voice,
      // Discord refuses to move the start of a running event.
      ...(want.phase === 'upcoming' ? { scheduledStartTime: want.start, scheduledEndTime: want.end } : {}),
    };
    if (existing) await existing.edit(fields);
    else existing = await manager.create({ ...fields, privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly });
    update(row.id, { discord_event_id: existing.id });
    if (want.phase === 'live' && existing.status === Status.Scheduled) await existing.setStatus(Status.Active);
  }

  async function drain(guildId) {
    const rows = db.prepare(`SELECT * FROM events WHERE guild_id = ? AND discord_next_at <= ?
      AND (status NOT IN ('completed','cancelled') OR (discord_event_id IS NOT NULL AND discord_hash IS NOT 'done'))`).all(guildId, store.now());
    for (const row of rows) {
      const want = desired(row);
      if (!want.channel && !row.discord_event_id) continue;
      const hash = createHash('sha1').update(JSON.stringify(want)).digest('hex');
      if (hash === row.discord_hash) continue;
      try {
        await apply(row, want);
        const finished = want.phase === 'completed' || want.phase === 'cancelled';
        update(row.id, { discord_hash: finished ? 'done' : hash, discord_attempts: 0, discord_next_at: 0, discord_error: null });
      } catch (error) {
        const attempts = row.discord_attempts + 1;
        log.error(`Discord event for night ${row.id} failed (attempt ${attempts}):`, error.message);
        update(row.id, {
          discord_attempts: attempts,
          discord_next_at: store.now() + Math.min(3600_000, 30_000 * 2 ** (attempts - 1)),
          discord_error: String(error.message).slice(0, 200),
        });
      }
      store.touch(guildId, 'dashboard'); // the card links to the event
    }
  }

  function sync(guildId) {
    const next = (queues.get(guildId) ?? Promise.resolve()).then(() => drain(guildId))
      .catch((error) => log.error('Scheduled event sync failed:', error));
    queues.set(guildId, next);
    return next;
  }

  return {
    sync,
    syncAll: () => Promise.all(db.prepare('SELECT guild_id FROM guilds').all().map((g) => sync(g.guild_id))),
    /** At startup: re-check live events in case one was deleted while offline. */
    verify() {
      db.prepare("UPDATE events SET discord_hash = NULL, discord_next_at = 0 WHERE status NOT IN ('completed','cancelled')").run();
    },
    async deleted(discordEventId) {
      const row = db.prepare('SELECT * FROM events WHERE discord_event_id = ?').get(discordEventId);
      if (!row || ['completed', 'cancelled'].includes(row.status)) return;
      update(row.id, { discord_event_id: null, discord_hash: null, discord_next_at: 0 });
      await sync(row.guild_id);
    },
  };
}

module.exports = { createScheduledEvents };
