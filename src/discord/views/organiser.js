'use strict';
const { EDITABLE, ACTIVE, SUGGESTING } = require('../../core/store');
const {
  STATUS, ButtonStyle, safe, movieText, fitLines, plural, embed, button, rows, page, pager, select, view,
} = require('./common');
const { eventSummary, hasTotals } = require('./member');
const { RESPONSE, CODES, attendanceLine } = require('./extras');

const primary = { style: ButtonStyle.Primary };
const success = { style: ButtonStyle.Success };
const danger = { style: ButtonStyle.Danger };
const createButton = () => button('create', [], 'Schedule movie night', { ...success, emoji: '➕' });

function panel(store, guildId, notice) {
  const event = store.activeEvent(guildId);
  if (event) return manage(store, event, notice);
  return view(
    embed('🎛️ Admin Controls', [notice, 'No movie night is active.'].filter(Boolean).join('\n\n')),
    rows([createButton()]),
  );
}

/** Anything Discord refused, in words an organiser can act on. */
function problems(store, event) {
  const lines = [];
  const post = store.db.prepare(`SELECT last_error FROM messages WHERE guild_id = ? AND (event_id = ? OR kind = 'dashboard')
    AND last_error IS NOT NULL`).get(event.guild_id, event.id);
  if (post) lines.push(`⚠️ **A post failed:** ${safe(post.last_error)}. Check my channel permissions; I’ll keep retrying.`);
  if (!store.guild(event.guild_id).voice_channel_id) {
    lines.push('⚠️ No voice channel is set, so there’s no Discord event. Use `/movie-night-setup`.');
  } else if (event.discord_error) {
    lines.push(`⚠️ **Discord event failed:** ${safe(event.discord_error)}. I’ll keep retrying.`);
  }
  return lines;
}

function manage(store, event, notice) {
  const movies = store.movies(event.id);
  const { status } = event;
  const active = ACTIVE.includes(status);
  const lines = [
    ...(notice ? [notice, ''] : []),
    ...eventSummary(store, event),
    `🎞️ ${plural(movies.length, 'movie')} (limit ${store.totalLimit(event.id)})`,
    '',
    active ? 'Everything runs automatically. These controls are only for changes.' : '',
    ...problems(store, event),
  ];
  const args = [event.id];
  return view(
    embed(`🎛️ ${safe(event.name)}`, lines.join('\n'), STATUS[status].color),
    rows(
      [
        [...SUGGESTING, 'voting'].includes(status) && button('addmovies', args, 'Add movies', { ...primary, emoji: '➕' }),
        movies.length > 0 && button('movies', [...args, 0], 'Manage movies', { emoji: '🎞️' }),
        SUGGESTING.includes(status) && button('recs', [...args, 0, 0, 0], 'Get recommendations', { emoji: '🔄' }),
        active && button('attendance', [...args, 0], 'Attendance', { emoji: '🙋' }),
        button('stats', args, 'Statistics', { emoji: '📈' }),
      ],
      [
        SUGGESTING.includes(status) && button('openvoting', args, 'Open voting now', { emoji: '⏩', disabled: movies.length < 2 }),
        SUGGESTING.includes(status) && button('extend', args, 'Extend suggestions', { emoji: '⏳' }),
        ['voting', 'runoff'].includes(status) && button('extend', args, 'Extend voting', { emoji: '⏳' }),
        ['voting', 'runoff'].includes(status) && button('confirmclose', args, 'Close voting now', { emoji: '⏩' }),
        status === 'winner_announced' && event.starts_at > store.now()
          && button('confirmreopen', args, 'Reopen voting', { emoji: '🔓' }),
        hasTotals(store, event) && button('results', [event.id, 0], 'Results', { emoji: '📊' }),
        ['winner_announced', 'completed'].includes(status) && button('repost', args, 'Restore announcement', { emoji: '🔁' }),
        status === 'winner_announced' && button('complete', args, 'Mark completed', { emoji: '✅' }),
      ],
      [
        active && button('edit', args, 'Edit date/time', { emoji: '✏️' }),
        active && button('confirmcancel', args, 'Cancel night', { ...danger, emoji: '🚫' }),
        !active && createButton(),
        button('panel', [], 'Refresh', { emoji: '🔄' }),
      ],
    ),
  );
}

function stats(store, event) {
  const movies = store.movies(event.id);
  const results = store.results(event.id, store.roundOf(event));
  const by = (source) => movies.filter((m) => m.source === source).length;
  const ties = store.db.prepare('SELECT * FROM ties WHERE event_id = ? ORDER BY id').all(event.id);
  const names = (ids) => ids.map((id) => safe(movies.find((m) => m.id === id)?.title ?? 'removed movie')).join(', ');
  return view(
    embed(`📈 ${safe(event.name)}`, fitLines([
      `🎞️ Movies: **${movies.length}** (TMDB ${by('tmdb')}, members ${by('member')}, organisers ${by('organiser')})`,
      `👥 Participants: **${results.total}**`,
      ...ties.map((t) => `⚔️ Tie (${t.round}): ${names(JSON.parse(t.movie_ids))}${t.winner_id ? ` → ${names([t.winner_id])} at random` : ' → runoff'}`),
    ])),
    rows([button('panel', [], 'Back', { emoji: '↩️' })]),
  );
}

const confirm = (question, action, args, back) => view(
  embed('⚠️ Are you sure?', question, 0xed4245),
  rows([button(action, args, 'Yes, do it', danger), button(back[0], back[1], 'Go back')]),
);

const origin = (m) => (m.suggested_by ? `Suggested by <@${m.suggested_by}>` : m.source === 'tmdb' ? 'TMDB pick' : 'Added by an organiser');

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

const DECADES = [2020, 2010, 2000, 1990, 1980, 1970, 1960];
const RUNTIMES = [90, 105, 120, 150];

/** The chosen filters travel in the component ids, so they survive a restart. */
function recommendations(event, genres, [genre, decade, runtime], notice) {
  const args = [event.id, genre, decade, runtime];
  const choice = (action, placeholder, current, options) => select(action, args, placeholder,
    [{ label: `Any ${placeholder.toLowerCase()}`, value: 0 }, ...options].map((o) => ({ ...o, default: o.value === current })));
  return view(
    embed('🔄 Get recommendations', [notice, 'Adds more TMDB films to the list. Filters are optional. Nothing already listed is removed.']
      .filter(Boolean).join('\n\n')),
    [
      ...(genres.length ? [choice('recgenre', 'Genre', genre, genres.map((g) => ({ label: g.name, value: g.id })))] : []),
      choice('recdecade', 'Decade', decade, DECADES.map((d) => ({ label: `${d}s`, value: d }))),
      choice('recruntime', 'Length', runtime, RUNTIMES.map((m) => ({ label: `Up to ${m} minutes`, value: m }))),
      ...rows([button('recget', args, 'Get more', { ...success, emoji: '🔄' }), button('panel', [], 'Back', { emoji: '↩️' })]),
    ],
  );
}

function attendance(store, event, index) {
  const list = page(store.attendees(event.id), index, 40);
  const lines = CODES.flatMap((code) => {
    const people = list.items.filter((a) => a.response === code);
    return people.length ? [`**${RESPONSE[code]}**`, people.map((a) => `<@${a.user_id}>`).join(' '), ''] : [];
  });
  return view(
    embed('🙋 Attendance', [attendanceLine(store, event.id), '', ...(lines.length ? lines : ['Nobody has answered yet.'])].join('\n')),
    rows([...pager('attendance', [event.id], list), button('panel', [], 'Back', { emoji: '↩️' })]),
  );
}

module.exports = { panel, manage, stats, confirm, movieList, movie, recommendations, attendance };
