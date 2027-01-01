'use strict';
const { UserError } = require('../../core/errors');
const { parseMovie } = require('../../core/store');
const { tmdbIdFrom } = require('../../tmdb');
const views = require('../views/member');
const extras = require('../views/extras');
const { safe } = require('../views/common');
const { movieModal, reviewModal } = require('../views/modals');
const { id } = require('../ids');

// What a member typed while choosing from search results. Losing it on restart is harmless.
const searches = new Map();

const visible = (ctx, eventId) => ctx.store.event(ctx.guildId, eventId);
const show = (ctx, eventId, index, notice) => views.details(ctx.store, visible(ctx, eventId), ctx.userId, index, notice);

function ballot(ctx, eventId, index, notice) {
  const event = visible(ctx, eventId);
  if (!['voting', 'runoff'].includes(event.status)) throw new UserError('Voting is not open for this movie night.');
  return views.ballot(ctx.store, event, ctx.userId, index, notice);
}

const mine = (ctx, eventId, notice) => extras.mine(ctx.store, visible(ctx, eventId), ctx.userId, notice);

/** Adds a suggestion, or swaps it for one of your own when `replaceId` is set. */
function add(ctx, eventId, item, replaceId) {
  if (replaceId) {
    ctx.store.replaceOwn(ctx.guildId, eventId, ctx.userId, replaceId, item);
    return mine(ctx, eventId, `🔁 Replaced with **${safe(item.title)}**.`);
  }
  ctx.store.suggest(ctx.guildId, eventId, ctx.userId, item);
  return show(ctx, eventId, Math.floor((ctx.store.movies(eventId).length - 1) / 5), `💡 Added **${safe(item.title)}**. Thanks!`);
}

/** Looks the title up on TMDB first, falling back to exactly what was typed. */
async function submit(ctx, eventId, replaceId) {
  if (replaceId) ctx.store.checkOwn(ctx.guildId, eventId, ctx.userId, replaceId);
  else ctx.store.checkCanSuggest(ctx.guildId, eventId, ctx.userId);
  const typed = parseMovie(ctx.fields('title', 'year', 'link'));
  if (ctx.tmdb.enabled) {
    const linked = tmdbIdFrom(typed.link);
    try {
      if (linked) return add(ctx, eventId, await ctx.tmdb.movie(linked), replaceId);
      const found = await ctx.tmdb.search(typed.title, typed.year);
      if (found.length) {
        searches.set(`${ctx.userId}:${eventId}`, { typed, found });
        if (searches.size > 500) searches.delete(searches.keys().next().value);
        return views.matches(visible(ctx, eventId), found, typed.title, replaceId);
      }
    } catch (error) {
      if (error instanceof UserError) throw error;
      ctx.log.warn?.('TMDB search failed:', error.message);
    }
  }
  return add(ctx, eventId, typed, replaceId);
}

module.exports = {
  open: {
    run: (ctx) => {
      const event = visible(ctx, Number(ctx.values[0]));
      return event.status === 'completed' ? extras.historyNight(ctx.store, event, ctx.organiser) : show(ctx, event.id, 0);
    },
  },
  view: { run: (ctx) => show(ctx, ctx.args[0], ctx.args[1]) },
  help: { run: () => views.help() },
  past: { run: (ctx) => extras.historyList(ctx.store, ctx.guildId, ctx.args[0]) },
  vote: { run: (ctx) => ballot(ctx, ctx.args[0], 0) },
  ballot: { run: (ctx) => ballot(ctx, ctx.args[0], ctx.args[1]) },
  cast: {
    run(ctx) {
      const [eventId, index] = ctx.args;
      const { movie, changed } = ctx.store.vote(ctx.guildId, eventId, ctx.userId, Number(ctx.values[0]));
      return ballot(ctx, eventId, index, `✅ **${changed ? 'Vote updated' : 'Vote saved'}:** you picked **${safe(movie.title)}**.`);
    },
  },
  results: {
    run(ctx) {
      const event = visible(ctx, ctx.args[0]);
      if (!views.hasTotals(ctx.store, event)) throw new UserError('There are no results until voting opens.');
      return views.results(ctx.store, event, ctx.args[1]);
    },
  },
  suggest: {
    modal: true,
    run(ctx) {
      ctx.store.checkCanSuggest(ctx.guildId, ctx.args[0], ctx.userId);
      return movieModal(id('savesuggest', ctx.args[0]), 'Suggest a movie');
    },
  },
  savesuggest: { run: (ctx) => submit(ctx, ctx.args[0]) },
  savereplace: { run: (ctx) => submit(ctx, ctx.args[0], ctx.args[1]) },
  pick: {
    run(ctx) {
      const [eventId, replaceId] = ctx.args;
      const search = searches.get(`${ctx.userId}:${eventId}`);
      if (!search) throw new UserError('That search has expired. Press **Suggest a Movie** again.');
      const item = ctx.values[0] === 'typed' ? search.typed : search.found.find((m) => String(m.tmdbId) === ctx.values[0]);
      if (!item) throw new UserError('That movie wasn’t in the search.');
      return add(ctx, eventId, item, replaceId);
    },
  },

  // ---- your own suggestions ----
  mylist: { run: (ctx) => mine(ctx, ctx.args[0]) },
  mine: {
    run(ctx) {
      const [eventId] = ctx.args;
      return extras.mineOne(visible(ctx, eventId), ctx.store.checkOwn(ctx.guildId, eventId, ctx.userId, Number(ctx.values[0])));
    },
  },
  unsuggest: {
    run(ctx) {
      const removed = ctx.store.removeOwn(ctx.guildId, ctx.args[0], ctx.userId, ctx.args[1]);
      return mine(ctx, ctx.args[0], `🗑️ Removed **${safe(removed.title)}**.`);
    },
  },
  replace: {
    modal: true,
    run(ctx) {
      ctx.store.checkOwn(ctx.guildId, ctx.args[0], ctx.userId, ctx.args[1]);
      return movieModal(id('savereplace', ...ctx.args), 'Replace your suggestion');
    },
  },

  // ---- attendance and ratings ----
  rsvp: {
    run(ctx) {
      const [eventId, code] = ctx.args;
      const now = ctx.store.rsvp(ctx.guildId, eventId, ctx.userId, extras.CODES[code - 1]);
      return {
        content: now ? `You’re marked **${extras.RESPONSE[now]}**. Press it again to remove your answer.`
          : 'Your attendance answer was removed.',
        embeds: [], components: [],
      };
    },
  },
  rate: {
    run(ctx) {
      const [eventId, stars] = ctx.args;
      ctx.store.rate(ctx.guildId, eventId, ctx.userId, stars);
      return extras.rated(visible(ctx, eventId), stars);
    },
  },
  reviewform: {
    modal: true,
    run(ctx) {
      ctx.store.canRate(ctx.guildId, ctx.args[0]);
      return reviewModal(ctx.args[0], ctx.store.myRating(ctx.args[0], ctx.userId)?.review);
    },
  },
  savereview: {
    run(ctx) {
      ctx.store.review(ctx.guildId, ctx.args[0], ctx.userId, ctx.fields('review').review);
      return { content: '📝 Review saved.', embeds: [], components: [] };
    },
  },
};
