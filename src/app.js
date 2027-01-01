'use strict';
const { createStore } = require('./core/store');
const { createTmdb } = require('./tmdb');
const { createPublisher } = require('./discord/publisher');
const { createRender } = require('./discord/render');
const { createRouter } = require('./discord/router');
const { createScheduledEvents } = require('./discord/scheduledEvents');
const { createPresence } = require('./discord/presence');
const { createSticky } = require('./discord/sticky');

const NO_PICKS = 'Couldn’t fetch movie picks from TMDB just now. Suggest your own!';

/** Wires the parts together. Tests call this with fake clients and a fake clock. */
function createApp({ db, client, config, now, random, fetch, log = console }) {
  const store = createStore(db, { now, random });
  const tmdb = createTmdb({ token: config.tmdbToken, db, now: store.now, fetch });
  const publisher = createPublisher({ store, client, render: createRender(store), log });
  const events = createScheduledEvents({ store, client, log });
  const presence = createPresence({ store, client, log });
  const sticky = createSticky({ store, publisher, client, log });
  let seeding = Promise.resolve();

  /** Fills new nights with TMDB picks. Never blocks a night from going ahead. */
  function seed() {
    seeding = seeding.then(async () => {
      for (const row of store.needingPicks()) {
        const settings = store.guild(row.guild_id);
        const count = Math.min(settings.bot_picks, settings.total_limit);
        let picks = [];
        let note = tmdb.enabled ? NO_PICKS : 'Suggest the movies you want to watch!';
        if (tmdb.enabled && count) {
          try {
            picks = await tmdb.picks(store.recentTmdbIds(row.guild_id), count);
          } catch (error) {
            log.error('TMDB picks failed:', error.message);
          }
        }
        if (picks.length) note = null;
        store.seed(row.id, picks, count ? note : null, count > 0);
      }
    }).catch((error) => log.error('Fetching movie picks failed:', error));
    return seeding;
  }

  /** Everything that happens without anyone pressing a button. */
  async function automate(guildId) {
    store.tick();
    await seed();
    store.tick();
    await publisher.flush(guildId);
    await events.sync(guildId);
    await publisher.flush(guildId);
    await sticky.update(guildId);
  }

  async function heartbeat() {
    store.tick();
    await seed();
    store.tick();
    await publisher.flushAll();
    await events.syncAll();
    await publisher.flushAll();
    await sticky.updateAll();
    presence.update();
  }

  const handle = createRouter({ store, publisher, tmdb, automate, config, log });
  return { store, tmdb, publisher, events, presence, sticky, handle, automate, heartbeat };
}

module.exports = { createApp };
