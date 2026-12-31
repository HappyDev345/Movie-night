'use strict';
const { UserError } = require('../../core/errors');
const { formatInput } = require('../../core/time');
const views = require('../views/organiser');
const { eventModal, addMoviesModal, movieModal, reopenModal } = require('../views/modals');
const { button, rows, view, embed, ButtonStyle, movieText, safe } = require('../views/common');
const { id } = require('../ids');

const EVENT_FIELDS = ['name', 'starts', 'closes', 'description'];

// What someone typed into a rejected form, so "Try again" isn't blank. Losing it is harmless.
const drafts = new Map();
const draftKey = (ctx, eventId = 0) => `${ctx.guildId}:${ctx.userId}:${eventId}`;
function remember(key, values) {
  drafts.set(key, values);
  if (drafts.size > 200) drafts.delete(drafts.keys().next().value);
}

const manage = (ctx, eventId, notice) => views.manage(ctx.store, ctx.store.event(ctx.guildId, eventId), notice);
const EVENT_FORM = 'Create movie night';

function formFailed(error, retry, args) {
  if (!(error instanceof UserError)) throw error;
  return view(embed('⚠️ Not saved', error.message, 0xed4245), rows([
    button(retry, args, 'Try again', { style: ButtonStyle.Primary, emoji: '✏️' }),
    button('panel', [], 'Back to panel'),
  ]));
}

function simple(action, message) {
  return {
    run(ctx) {
      ctx.store[action](ctx.guildId, ctx.args[0]);
      return manage(ctx, ctx.args[0], message);
    },
  };
}

function ask(question, action, back) {
  return {
    run(ctx) {
      const event = ctx.store.event(ctx.guildId, ctx.args[0]);
      return views.confirm(question(ctx, event), action, ctx.args, [back, back === 'panel' ? [] : [event.id, 0]]);
    },
  };
}

/** Also used by `/movie-night create`. */
const createForm = (ctx) => eventModal('savecreate', [], EVENT_FORM,
  ctx.store.guild(ctx.guildId).timezone, drafts.get(draftKey(ctx)));

const handlers = {
  panel: { run: (ctx) => views.panel(ctx.store, ctx.guildId) },
  stats: { run: (ctx) => views.stats(ctx.store, ctx.store.event(ctx.guildId, ctx.args[0])) },

  create: { modal: true, run: createForm },
  savecreate: {
    run(ctx) {
      const input = ctx.fields(...EVENT_FIELDS);
      try {
        const event = ctx.store.createEvent(ctx.guildId, ctx.userId, input);
        drafts.delete(draftKey(ctx));
        return manage(ctx, event.id, '✅ **Created.** The card is live and suggestions are open.');
      } catch (error) {
        remember(draftKey(ctx), input);
        return formFailed(error, 'create', []);
      }
    },
  },
  edit: {
    modal: true,
    run(ctx) {
      const event = ctx.store.event(ctx.guildId, ctx.args[0]);
      const zone = ctx.store.guild(ctx.guildId).timezone;
      return eventModal('saveedit', [event.id], 'Edit movie night', zone, drafts.get(draftKey(ctx, event.id)) ?? {
        name: event.name,
        description: event.description,
        starts: formatInput(event.starts_at, zone),
        closes: formatInput(event.closes_at, zone),
      });
    },
  },
  saveedit: {
    run(ctx) {
      const [eventId] = ctx.args;
      const input = ctx.fields(...EVENT_FIELDS);
      try {
        ctx.store.editEvent(ctx.guildId, eventId, input);
        drafts.delete(draftKey(ctx, eventId));
        return manage(ctx, eventId, '✅ Details saved.');
      } catch (error) {
        remember(draftKey(ctx, eventId), input);
        return formFailed(error, 'edit', [eventId]);
      }
    },
  },

  addmovies: {
    modal: true,
    run: (ctx) => addMoviesModal(ctx.store.event(ctx.guildId, ctx.args[0]).id),
  },
  saveadd: {
    run(ctx) {
      const { added, skipped } = ctx.store.addMovies(ctx.guildId, ctx.args[0], ctx.fields('list').list);
      const notes = [added.length ? `✅ Added ${added.map((t) => `**${safe(t)}**`).join(', ')}.` : 'Nothing was added.'];
      if (skipped.length) notes.push(`⚠️ Skipped ${skipped.length}: ${safe(skipped.slice(0, 3).join(' '))}`);
      return manage(ctx, ctx.args[0], notes.join('\n').slice(0, 1500));
    },
  },
  movies: { run: (ctx) => views.movieList(ctx.store, ctx.store.event(ctx.guildId, ctx.args[0]), ctx.args[1]) },
  pickmovie: {
    run(ctx) {
      const event = ctx.store.event(ctx.guildId, ctx.args[0]);
      return views.movie(event, ctx.store.movie(event.id, Number(ctx.values[0])));
    },
  },
  editmovie: {
    modal: true,
    run(ctx) {
      const event = ctx.store.event(ctx.guildId, ctx.args[0]);
      const movie = ctx.store.movie(event.id, ctx.args[1]);
      return movieModal(id('savemovie', event.id, movie.id), 'Edit movie', movie);
    },
  },
  savemovie: {
    run(ctx) {
      const [eventId, movieId] = ctx.args;
      ctx.store.editMovie(ctx.guildId, eventId, movieId, ctx.fields('title', 'year', 'link'));
      return views.movieList(ctx.store, ctx.store.event(ctx.guildId, eventId), 0, '✅ Movie saved.');
    },
  },
  confirmremove: ask((ctx, event) => {
    const movie = ctx.store.movie(event.id, ctx.args[1]);
    const votes = event.status === 'voting' ? ' Anyone who voted for it will need to vote again.' : '';
    return `Remove ${movieText(movie, { links: false })}?${votes}`;
  }, 'remove', 'movies'),
  remove: {
    run(ctx) {
      const [eventId, movieId] = ctx.args;
      ctx.store.removeMovie(ctx.guildId, eventId, movieId);
      return views.movieList(ctx.store, ctx.store.event(ctx.guildId, eventId), 0, '🗑️ Removed.');
    },
  },

  opensuggestions: simple('openSuggestions', '💡 Suggestions are open.'),
  closesuggestions: simple('closeSuggestions', '⏸️ Suggestions are closed.'),
  openvoting: simple('openVoting', '🗳️ Voting is open.'),
  confirmclose: ask(() => 'Close voting now? Results won’t be announced until you say so.', 'close', 'panel'),
  close: simple('closeVoting', '🔒 Voting closed.'),
  reopen: {
    modal: true,
    run(ctx) {
      const event = ctx.store.event(ctx.guildId, ctx.args[0]);
      return reopenModal(event.id, ctx.store.guild(ctx.guildId).timezone);
    },
  },
  savereopen: {
    run(ctx) {
      ctx.store.reopenVoting(ctx.guildId, ctx.args[0], ctx.fields('closes').closes);
      return manage(ctx, ctx.args[0], '🔓 Voting is open again.');
    },
  },
  confirmannounce: ask(() => 'Post the results publicly? This can only be done once.', 'announce', 'panel'),
  announce: simple('announce', '📣 Announcing the results.'),
  confirmcancel: ask((ctx, event) => `Cancel **${safe(event.name)}**? This can’t be undone.`, 'cancel', 'panel'),
  cancel: simple('cancelEvent', '🚫 Cancelled.'),
  complete: simple('completeEvent', '✅ Marked completed.'),
  repost: simple('repostResult', '🔁 Sending. An announcement that already exists is not posted twice.'),
};

module.exports = { handlers, createForm };
