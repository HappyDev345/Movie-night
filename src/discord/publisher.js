'use strict';

/*
 * Keeps Discord in step with the database. Each row in `messages` is one Discord
 * message; `wanted` > `sent` means it is out of date. SQLite and Discord can't be
 * committed together, so before creating a message the row is flagged `sending`.
 * If that flag survives (crash, lost response), the channel is searched for the
 * message's reference before anything is sent again.
 */
const { createHash } = require('node:crypto');

const UNKNOWN_MESSAGE = 10008;

const markerFor = (row) => (row.kind === 'dashboard' ? 'ref card' : `ref ${row.key}`);

function createPublisher({ store, client, render, log = console }) {
  const { db } = store;
  const queues = new Map();
  const timers = new Map();
  const read = (key) => db.prepare('SELECT * FROM messages WHERE key = ?').get(key);
  const set = (key, fields) => {
    const names = Object.keys(fields);
    db.prepare(`UPDATE messages SET ${names.map((n) => `${n} = ?`).join(', ')} WHERE key = ?`)
      .run(...names.map((n) => fields[n]), key);
  };

  async function fetchMessage(channel, id) {
    try {
      return await channel.messages.fetch({ message: id, force: true });
    } catch (error) {
      if (error.code === UNKNOWN_MESSAGE) return null;
      throw error;
    }
  }

  async function findSent(channel, marker) {
    const recent = await channel.messages.fetch({ limit: 100 });
    return [...recent.values()].find((m) => m.author.id === client.user.id
      && m.embeds[0]?.footer?.text?.endsWith(marker)) ?? null;
  }

  const nonceFor = (key, revision) => createHash('sha1').update(`${key}:${revision}`).digest('hex').slice(0, 24);

  /**
   * Posts the card afresh, then removes the old one, so a refused post never
   * leaves the channel without a card.
   */
  async function replaceCard(row, channelId, payload, marker, revision, hash) {
    const channel = await client.channels.fetch(channelId);
    let message;
    try {
      message = await channel.send({ ...payload, nonce: nonceFor(row.key, revision), enforceNonce: true });
    } catch (error) {
      // Keep the card that is still there up to date while we wait to retry.
      const current = await client.channels.fetch(row.channel_id).then((c) => fetchMessage(c, row.message_id)).catch(() => null);
      await current?.edit(payload).catch(() => {});
      throw error;
    }
    set(row.key, { message_id: message.id, channel_id: channelId, sending: 0, hash, published_at: store.now() });
    const oldChannel = await client.channels.fetch(row.channel_id).catch(() => null);
    const old = oldChannel && await fetchMessage(oldChannel, row.message_id).catch(() => null);
    await old?.delete().catch((error) => log.warn('Could not remove the old card:', error.message));
    // Also clears a copy left behind if the bot stopped between posting and saving.
    const recent = await channel.messages.fetch({ limit: 20 }).catch(() => new Map());
    for (const other of recent.values()) {
      if (other.id !== message.id && other.author.id === client.user.id
        && other.embeds[0]?.footer?.text?.endsWith(marker)) await other.delete().catch(() => {});
    }
  }

  async function deliver(key) {
    let row = read(key);
    if (!row || row.wanted <= row.sent || row.next_attempt_at > store.now()) return;
    const revision = row.wanted;
    const settings = store.guild(row.guild_id);
    const home = row.kind === 'dashboard' ? store.cardChannel(settings) : settings.channel_id;
    const done = () => set(key, { sent: revision, sending: 0, attempts: 0, next_attempt_at: 0, last_error: null });

    try {
      const marker = markerFor(row);
      const payload = render(row, marker);
      if (!payload) return done();
      const hash = createHash('sha1').update(JSON.stringify(payload)).digest('hex');

      // The card moves when its channel changes, for a new night, and when chat buries it.
      // Everything else stays where it was posted.
      if (row.kind === 'dashboard' && row.message_id && (row.channel_id !== home || row.hash === 'repost')) {
        await replaceCard(row, home, payload, marker, revision, hash);
        return done();
      }

      const channelId = row.channel_id ?? home;
      const channel = await client.channels.fetch(channelId);
      let message = null;
      if (row.message_id) {
        message = await fetchMessage(channel, row.message_id);
        // A moderator deleted a one-off post: respect that (results can be resent).
        if (!message && row.kind !== 'dashboard' && row.sent > 0) return done();
      } else if (row.sending) {
        message = await findSent(channel, marker);
      }

      if (message) {
        // Only edit when what people would see has changed.
        if (row.hash !== hash) await message.edit(payload);
      } else {
        set(key, { sending: 1, channel_id: channelId, message_id: null });
        message = await channel.send({
          ...payload,
          // Includes the revision so a deliberate resend isn't swallowed as a repeat.
          nonce: nonceFor(key, revision),
          enforceNonce: true,
        });
      }
      const published = row.hash === hash && row.message_id === message.id ? row.published_at : store.now();
      set(key, { message_id: message.id, channel_id: channelId, sending: 0, hash, published_at: published });
      done();
    } catch (error) {
      // 10003: the channel is gone, so start again in the current one. Any other 4xx
      // means Discord definitely refused a new message, so nothing needs searching for.
      const refused = error.status >= 400 && error.status < 500 && !read(key)?.message_id;
      if (error.code === 10003 || refused) set(key, { sending: 0, channel_id: null, message_id: null });
      const attempts = (read(key)?.attempts ?? 0) + 1;
      const delay = Math.min(3600_000, 15_000 * 2 ** (attempts - 1));
      log.error(`Publishing ${key} failed (attempt ${attempts}):`, error.message);
      set(key, { attempts, next_attempt_at: store.now() + delay, last_error: String(error.message).slice(0, 200) });
    }
  }

  async function drain(guildId) {
    // A delivery can dirty other messages (result posted -> card), hence the passes.
    for (let pass = 0; pass < 3; pass += 1) {
      const due = db.prepare(`SELECT key FROM messages WHERE guild_id = ? AND wanted > sent AND next_attempt_at <= ?
        ORDER BY CASE kind WHEN 'dashboard' THEN 1 ELSE 0 END, event_id`).all(guildId, store.now());
      if (!due.length) return;
      for (const { key } of due) await deliver(key);
    }
  }

  /** Wakes up for a redraw that was held back to batch votes. */
  function schedule(guildId) {
    const next = db.prepare('SELECT MIN(next_attempt_at) AS at FROM messages WHERE guild_id = ? AND wanted > sent AND attempts = 0')
      .get(guildId).at;
    clearTimeout(timers.get(guildId));
    if (next > store.now()) {
      timers.set(guildId, setTimeout(() => flush(guildId), next - store.now()).unref());
    }
  }

  /** One queue per server, so the same message is never sent twice at once. */
  function flush(guildId) {
    const next = (queues.get(guildId) ?? Promise.resolve())
      .then(() => drain(guildId))
      .then(() => schedule(guildId))
      .catch((error) => log.error('Publisher error:', error));
    queues.set(guildId, next);
    return next;
  }

  const flushAll = () => Promise.all(db.prepare('SELECT DISTINCT guild_id FROM messages WHERE wanted > sent')
    .all().map((row) => flush(row.guild_id)));

  return {
    flush,
    flushAll,
    stop() {
      timers.forEach(clearTimeout);
    },
    /** At startup: re-check the card and recreate it if it was deleted while offline. */
    verify() {
      // A new revision, so Discord can't mistake a replacement for the original send.
      db.prepare("UPDATE messages SET wanted = wanted + 1, attempts = 0, next_attempt_at = 0 WHERE kind = 'dashboard'").run();
    },
    async messageDeleted(messageId) {
      const row = db.prepare("SELECT * FROM messages WHERE message_id = ? AND kind = 'dashboard'").get(messageId);
      if (!row) return;
      store.touch(row.guild_id, row.kind, row.event_id);
      await flush(row.guild_id);
    },
  };
}

module.exports = { createPublisher, markerFor };
