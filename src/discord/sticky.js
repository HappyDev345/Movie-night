'use strict';
/* Moves the event card back to the bottom of its channel when chat has pushed it up. */

function createSticky({ store, publisher, client, log = console }) {
  const { db } = store;
  const queues = new Map();
  const read = (guildId) => db.prepare('SELECT * FROM stickies WHERE guild_id = ?').get(guildId);

  /** An earlier version posted a separate reminder. Tidy it away. */
  async function removeReminder(row) {
    try {
      const channel = await client.channels.fetch(row.channel_id);
      await (await channel.messages.fetch({ message: row.message_id, force: true })).delete();
    } catch (error) {
      log.error('Could not delete the old sticky reminder:', error.message);
    }
    db.prepare('UPDATE stickies SET message_id = NULL WHERE guild_id = ?').run(row.guild_id);
  }

  async function sync(guildId) {
    const settings = store.guild(guildId);
    let row = read(guildId);
    if (row?.message_id) await removeReminder(row);
    if (!settings?.sticky_enabled) return;
    if (!row) {
      db.prepare('INSERT INTO stickies (guild_id) VALUES (?)').run(guildId);
      row = read(guildId);
    }
    if (row.counter < settings.sticky_every || store.now() - row.posted_at < settings.sticky_cooldown_min * 60_000) return;
    if (!store.repostCard(guildId)) return;
    db.prepare('UPDATE stickies SET counter = 0, posted_at = ? WHERE guild_id = ?').run(store.now(), guildId);
    await publisher.flush(guildId);
  }

  /** One queue per server, so two busy moments can't move the card twice. */
  function update(guildId) {
    const next = (queues.get(guildId) ?? Promise.resolve()).then(() => sync(guildId))
      .catch((error) => log.error('Sticky card update failed:', error));
    queues.set(guildId, next);
    return next;
  }

  return {
    update,
    updateAll: () => Promise.all(db.prepare('SELECT guild_id FROM guilds').all().map((g) => update(g.guild_id))),
    /** Counts people talking in the card's channel. */
    async messageCreated(message) {
      if (!message.guildId || message.author?.bot || message.webhookId || message.system) return;
      const settings = store.guild(message.guildId);
      if (!settings?.sticky_enabled || message.channelId !== store.cardChannel(settings)) return;
      const counted = db.prepare('UPDATE stickies SET counter = counter + 1 WHERE guild_id = ?').run(message.guildId);
      if (counted.changes && read(message.guildId).counter >= settings.sticky_every) await update(message.guildId);
    },
  };
}

module.exports = { createSticky };
