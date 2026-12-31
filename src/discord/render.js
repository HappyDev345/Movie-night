'use strict';
const views = require('./views/member');

/** Turns an outbox row into the message it should currently show (or null for none). */
function createRender(store) {
  return (row, marker) => {
    if (row.kind === 'dashboard') return views.card(store, row.guild_id, marker);
    const event = row.kind === 'result' && store.db.prepare('SELECT * FROM events WHERE id = ?').get(row.event_id);
    if (!event || !['closed', 'announced', 'archived'].includes(event.status) || event.cancelled) return null;
    return views.resultMessage(store, event, marker);
  };
}

module.exports = { createRender };
