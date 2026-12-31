'use strict';
const { createStore } = require('./core/store');
const { createPublisher } = require('./discord/publisher');
const { createRender } = require('./discord/render');
const { createRouter } = require('./discord/router');

/** Wires the parts together. Tests call this with a fake client and clock. */
function createApp({ db, client, config, now, log = console }) {
  const store = createStore(db, { now });
  const publisher = createPublisher({ store, client, render: createRender(store), log });
  const handle = createRouter({ store, publisher, config, log });
  async function heartbeat() {
    store.tick();
    await publisher.flushAll();
  }
  return { store, publisher, handle, heartbeat };
}

module.exports = { createApp };
