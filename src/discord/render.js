'use strict';
const views = require('./views/member');
const { ratingPost } = require('./views/extras');
const { ACTIVE } = require('../core/store');

/** Turns an outbox row into the message it should currently show (or null for none). */
function createRender(store) {
  return (row, marker) => {
    if (row.kind === 'dashboard') return views.card(store, row.guild_id, marker);
    const event = store.byId(row.event_id);
    if (!event) return null;
    const open = ACTIVE.includes(event.status) && store.now() < event.starts_at;
    if (row.kind === 'result' && ['winner_announced', 'completed'].includes(event.status)) {
      return views.announcement(store, event, marker);
    }
    if (row.kind === 'voting' && event.status === 'voting') return views.votingNotice(store, event, marker);
    if (row.kind === 'runoff' && event.status === 'runoff') return views.runoffNotice(store, event, marker);
    if (row.kind === 'reminder' && open) return views.reminder(store, event, marker);
    // The new notice, and every earlier reminder or announcement about this night.
    if (event.status === 'cancelled') return views.cancelled(event, marker, row.kind);
    // Only ever rewrites a post that exists.
    if (row.kind === 'retracted') return row.message_id ? views.retracted(marker) : null;
    if (row.kind === 'moved' && open) return views.moved(event, marker);
    if (row.kind === 'rating' && event.status === 'completed') return ratingPost(store, event, marker);
    return null;
  };
}

module.exports = { createRender };
