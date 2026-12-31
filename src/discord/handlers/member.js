'use strict';
const { UserError } = require('../../core/errors');
const views = require('../views/member');
const { movieModal } = require('../views/modals');
const { id } = require('../ids');

const visible = (ctx, eventId) => ctx.store.event(ctx.guildId, eventId);
const show = (ctx, eventId, index) => views.details(ctx.store, visible(ctx, eventId), ctx.userId, index);

function ballot(ctx, eventId, index, notice) {
  const event = visible(ctx, eventId);
  if (event.status !== 'voting' || event.closes_at <= ctx.store.now()) {
    throw new UserError('Voting is not open for this movie night.');
  }
  return views.ballot(ctx.store, event, ctx.userId, index, notice);
}

module.exports = {
  open: { run: (ctx) => show(ctx, Number(ctx.values[0]), 0) },
  view: { run: (ctx) => show(ctx, ctx.args[0], ctx.args[1]) },
  help: { run: () => views.help() },
  past: { run: (ctx) => views.past(ctx.store, ctx.guildId, ctx.args[0]) },
  vote: { run: (ctx) => ballot(ctx, ctx.args[0], 0) },
  ballot: { run: (ctx) => ballot(ctx, ctx.args[0], ctx.args[1]) },
  cast: {
    run(ctx) {
      const [eventId, index] = ctx.args;
      const { movie, changed } = ctx.store.vote(ctx.guildId, eventId, ctx.userId, Number(ctx.values[0]));
      return ballot(ctx, eventId, index, `✅ **${changed ? 'Vote updated' : 'Vote saved'}:** you picked **${movie.title.replace(/[*_`~|\\]/g, '\\$&')}**.`);
    },
  },
  results: {
    run(ctx) {
      const event = visible(ctx, ctx.args[0]);
      if (!views.hasResults(event)) throw new UserError('There are no results until voting opens.');
      return views.resultDetails(ctx.store, event, ctx.args[1]);
    },
  },
  suggest: {
    modal: true,
    run(ctx) {
      const event = visible(ctx, ctx.args[0]);
      if (event.status !== 'suggestions') throw new UserError('Suggestions are closed for this night.');
      return movieModal(id('savesuggest', event.id), 'Suggest a movie');
    },
  },
  savesuggest: {
    run(ctx) {
      const item = ctx.store.suggest(ctx.guildId, ctx.args[0], ctx.userId, ctx.fields('title', 'year', 'link'));
      const view = show(ctx, ctx.args[0], 0);
      view.content = `💡 Added **${item.title.replace(/[*_`~|\\]/g, '\\$&')}** to the list. Thanks!`;
      return view;
    },
  },
};
