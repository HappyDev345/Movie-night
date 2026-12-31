'use strict';
const { LIMITS, EDITABLE, ACTIVE } = require('../../core/store');
const {
  STATUS, ButtonStyle, time, safe, movieText, fitLines, plural, embed, button, rows, page, pager, select, view,
} = require('./common');
const { eventSummary } = require('./member');

const primary = { style: ButtonStyle.Primary };
const success = { style: ButtonStyle.Success };
const danger = { style: ButtonStyle.Danger };

const createButton = () => button('create', [], 'Create movie night', { ...success, emoji: '➕' });

/** Admin Controls: the active night, or an invitation to make one. */
function panel(store, guildId, notice) {
  const event = store.activeEvent(guildId);
  if (event) return manage(store, event, notice);
  return view(
    embed('🎛️ Admin Controls', [notice, 'No movie night is active. Press **Create movie night** to start one.']
      .filter(Boolean).join('\n\n')),
    rows([createButton()]),
  );
}

/** One plain sentence telling the organiser what to do next. */
function nextStep(store, event, movies) {
  if (['draft', 'suggestions'].includes(event.status) && event.closes_at <= store.now()) {
    return '⚠️ The voting deadline has passed. Use **Edit details** to set a new one.';
  }
  if (event.status === 'suggestions') return 'Members are suggesting. **Open voting** once the list is ready.';
  if (event.status === 'draft') return 'Suggestions are closed. **Open voting** when ready.';
  if (event.status === 'voting') return 'Voting closes by itself at the deadline, then you can announce the result.';
  if (event.status === 'closed') {
    return store.announcementPending(event.id)
      ? 'The announcement is being posted.' : 'Voting has closed. **Announce results** when you’re ready.';
  }
  if (event.status === 'announced') return 'All done. It is marked completed after the movie, or when you create the next one.';
  return '';
}

function manage(store, event, notice) {
  const movies = store.movies(event.id);
  const { status } = event;
  const editable = EDITABLE.includes(status);
  const pending = status === 'closed' && store.announcementPending(event.id);
  const problem = store.db.prepare(`SELECT last_error FROM messages
    WHERE guild_id = ? AND (event_id = ? OR kind = 'dashboard') AND last_error IS NOT NULL`).get(event.guild_id, event.id);
  const lines = [
    ...(notice ? [notice, ''] : []),
    ...eventSummary(store, event),
    `🎞️ ${plural(movies.length, 'movie')} (max ${LIMITS.movies})`,
    '',
    nextStep(store, event, movies.length),
    ...(problem ? ['', `⚠️ **Discord refused a post:** ${safe(problem.last_error)}\nCheck the bot’s channel permissions. It keeps retrying.`] : []),
  ];
  const args = [event.id];
  return view(
    embed(`🎛️ ${safe(event.name)}`, lines.join('\n'), STATUS[status].color),
    rows(
      [
        editable && button('addmovies', args, 'Add movies', { ...primary, emoji: '➕' }),
        movies.length > 0 && button('movies', [...args, 0], 'Manage movies', { emoji: '🎞️' }),
        button('stats', args, 'Statistics', { emoji: '📈' }),
      ],
      [
        status === 'draft' && button('opensuggestions', args, 'Open suggestions', { emoji: '💡' }),
        status === 'suggestions' && button('closesuggestions', args, 'Close suggestions', { emoji: '⏸️' }),
        ['draft', 'suggestions'].includes(status)
          && button('openvoting', args, 'Open voting', { ...success, emoji: '🗳️', disabled: movies.length < 2 }),
        status === 'voting' && button('confirmclose', args, 'Close voting', { ...danger, emoji: '🔒' }),
        status === 'closed' && !pending && button('confirmannounce', args, 'Announce results', { ...success, emoji: '📣' }),
        status === 'closed' && !pending && button('reopen', args, 'Reopen voting', { emoji: '🔓' }),
        pending && button('repost', args, 'Retry announcement', { emoji: '🔁' }),
        status === 'announced' && button('repost', args, 'Restore announcement', { emoji: '🔁' }),
        status === 'announced' && button('complete', args, 'Mark completed', { emoji: '✅' }),
      ],
      [
        (editable || ['closed', 'announced'].includes(status)) && button('edit', args, 'Edit details', { emoji: '✏️' }),
        (editable || status === 'closed') && button('confirmcancel', args, 'Cancel night', { ...danger, emoji: '🚫' }),
        (status === 'announced' || !ACTIVE.includes(status)) && createButton(),
        button('panel', [], 'Refresh', { emoji: '🔄' }),
      ],
    ),
  );
}

function stats(store, event) {
  const movies = store.movies(event.id);
  const results = store.results(event.id);
  const suggested = movies.filter((m) => m.suggested_by);
  const top = results.winners.slice(0, 5).map((w) => safe(w.title)).join(', ');
  return view(
    embed(`📈 ${safe(event.name)}`, [
      `🎞️ Movies on the list: **${movies.length}**`,
      `💡 Suggested by members: **${suggested.length}** from **${new Set(suggested.map((m) => m.suggested_by)).size}** people`,
      `👥 Participants: **${results.total}**`,
      `🗳️ Movies with at least one vote: **${results.rows.filter((r) => r.votes).length}**`,
      ...(top ? [`🏆 Top: ${top}`] : []),
    ].join('\n')),
    rows([button('panel', [], 'Back', { emoji: '↩️' })]),
  );
}

const confirm = (question, action, args, back) => view(
  embed('⚠️ Are you sure?', question, 0xed4245),
  rows([button(action, args, 'Yes, do it', danger), button(back[0], back[1], 'Go back')]),
);

const origin = (m) => (m.suggested_by ? `Suggested by <@${m.suggested_by}>` : 'Added by an organiser');

function movieList(store, event, index, notice) {
  const list = page(store.movies(event.id), index, 25);
  const lines = list.items.map((m) => `• ${movieText(m, { links: false })} · ${origin(m)}`);
  return view(
    embed(`🎞️ ${safe(event.name)}`, [notice, list.items.length ? fitLines(lines, 3000) : 'No movies yet.']
      .filter(Boolean).join('\n\n')),
    [
      ...(list.items.length ? [select('pickmovie', [event.id], 'Choose a movie to manage…', list.items.map((m) => ({
        label: `${m.title}${m.year ? ` (${m.year})` : ''}`, value: m.id,
      })))] : []),
      ...rows([...pager('movies', [event.id], list), button('panel', [], 'Back', { emoji: '↩️' })]),
    ],
  );
}

const movie = (event, item) => {
  const editable = EDITABLE.includes(event.status);
  return view(
    embed(`🎞️ ${safe(event.name)}`, `${movieText(item)}\n${origin(item)}`),
    rows([
      editable && button('editmovie', [event.id, item.id], 'Edit', { ...primary, emoji: '✏️' }),
      editable && button('confirmremove', [event.id, item.id], 'Remove', { ...danger, emoji: '🗑️' }),
      button('movies', [event.id, 0], 'Back', { emoji: '↩️' }),
    ]),
  );
};

module.exports = { panel, manage, stats, confirm, movieList, movie };
