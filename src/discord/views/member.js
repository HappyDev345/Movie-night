'use strict';
const { existsSync } = require('node:fs');
const path = require('node:path');
const {
  STATUS, BRAND, ButtonStyle, time, safe, cut, plural, movieText, fitLines, embed, button, rows, page, pager, select, view,
} = require('./common');
const { ACTIVE, SUGGESTING } = require('../../core/store');
const { ATTRIBUTION } = require('../../tmdb');
const { attendanceButtons, attendanceLine } = require('./extras');

const SOURCE = { tmdb: '🎲 TMDB pick', member: '🙋 Member pick', organiser: '🎛️ Organiser pick' };
const sourceOf = (m) => (m.suggested_by ? `🙋 <@${m.suggested_by}>` : SOURCE[m.source]);
const stars = (m) => (m.rating ? ` · ⭐ ${m.rating}` : '');
const eventUrl = (event) => `https://discord.com/events/${event.guild_id}/${event.discord_event_id}`;
const footer = (marker) => ({ text: `Movie Night · ${marker}` });
const bar = (percent) => '▰'.repeat(Math.round(percent / 10)).padEnd(10, '▱');
const barLine = (m) => `${movieText(m, { links: false })}\n\`${bar(m.percent)}\` ${m.percent}% · ${plural(m.votes, 'vote')}`;
const isVoting = (event) => event.status === 'voting' || event.status === 'runoff';
const hasTotals = (store, event) => isVoting(event) || ['winner_announced', 'completed'].includes(event.status);
const winnerOf = (store, event) => store.movies(event.id).find((m) => m.id === event.winner_movie_id);

// Enough to show a whole list at the default limit. Longer lists say how many more there are.
const CARD_MOVIES = 25;

/** Status line, date and whatever deadline comes next. */
function eventSummary(store, event) {
  const status = STATUS[event.status];
  const lines = [`${status.icon} **${status.label}**`, `📅 ${time(event.starts_at)} (${time(event.starts_at, 'R')})`];
  if (SUGGESTING.includes(event.status)) {
    lines.push(`⏰ Suggestions close and voting opens ${time(event.opens_at, 'f')} (${time(event.opens_at, 'R')})`);
  } else if (event.status === 'voting') {
    lines.push('🔒 Suggestions closed', `⏰ Voting closes ${time(event.closes_at, 'f')} (${time(event.closes_at, 'R')})`);
  } else if (event.status === 'runoff') {
    lines.push(`⏰ Tie-breaker closes ${time(event.runoff_ends_at, 'R')}`);
  }
  if (isVoting(event)) lines.push(`👥 ${plural(store.results(event.id, store.roundOf(event)).total, 'participant')}`);
  return lines;
}

function actions(store, event) {
  return [
    SUGGESTING.includes(event.status) && button('suggest', [event.id], 'Suggest a Movie', { style: ButtonStyle.Primary, emoji: '💡' }),
    SUGGESTING.includes(event.status) && button('mylist', [event.id], 'My suggestions', { emoji: '🙋' }),
    isVoting(event) && button('vote', [event.id], 'Vote', { style: ButtonStyle.Success, emoji: '🗳️' }),
    hasTotals(store, event) && button('results', [event.id, 0], isVoting(event) ? 'All results' : 'Final results', { emoji: '📊' }),
    event.status !== 'cancelled' && button('view', [event.id, 0], 'Movie details', { emoji: '🎞️' }),
  ];
}

function winnerText(store, event, winner) {
  const results = store.results(event.id, store.roundOf(event));
  const votes = results.rows.find((r) => r.id === winner.id)?.votes ?? 0;
  const how = { runoff: 'Won the tie-breaker.', random: 'Picked at random from a tie.', only: 'The only movie suggested.' };
  return [
    `🏆 ${movieText(winner)}${stars(winner)}`,
    `🗳️ ${plural(votes, 'vote')} of ${results.total}. ${how[event.decided_by] ?? ''}`,
    ...(winner.overview ? [safe(cut(winner.overview, 300))] : []),
  ].join('\n');
}

/** The one persistent card, showing the current movie night. */
function card(store, guildId, marker) {
  const event = store.currentEvent(guildId);
  const general = [
    button('past', [0], 'Past nights', { emoji: '📦' }),
    button('help', [], 'How it works', { emoji: '❔' }),
    button('panel', [], 'Admin Controls', { emoji: '🎛️' }),
  ];
  if (!event) {
    return view(embed('🍿 Movie Night', 'No movie night is planned. Organisers can start one with `/movie-night`.')
      .setFooter(footer(marker)), rows(general));
  }
  const movies = store.movies(event.id);
  const lines = eventSummary(store, event);
  let poster = null;

  if (SUGGESTING.includes(event.status)) {
    const limit = store.totalLimit(event.id);
    lines.push('', `**Suggestions (${movies.length}/${limit})**`);
    lines.push(movies.length
      ? fitLines(movies.slice(0, CARD_MOVIES).map((m) => `• ${movieText(m, { links: false })} · ${sourceOf(m)}`), 3200)
      : event.status === 'scheduled' ? '*Finding a few movies…*' : '*Nothing yet. Be the first!*');
    if (movies.length > CARD_MOVIES) lines.push(`*…and ${movies.length - CARD_MOVIES} more in Movie details*`);
    if (movies.length >= limit) lines.push('', '📋 **The suggestion limit has been reached.** No more movies can be added.');
    if (event.note) lines.push('', `⚠️ ${event.note}`);
  } else if (isVoting(event)) {
    const results = store.results(event.id, store.roundOf(event));
    if (event.status === 'runoff') lines.push('', '**⚔️ It was a tie! Vote again between these:**');
    lines.push('', fitLines(results.rows.slice(0, CARD_MOVIES).map(barLine), 3200));
    if (results.rows.length > CARD_MOVIES) lines.push(`*…and ${results.rows.length - CARD_MOVIES} more in All results*`);
    poster = results.total ? results.rows[0].poster_url : null;
  } else if (event.status !== 'cancelled') {
    const winner = winnerOf(store, event);
    if (winner) {
      const results = store.results(event.id, store.roundOf(event));
      lines.push('', winnerText(store, event, winner), '', fitLines(results.rows.slice(0, 5).map(barLine), 1200));
      poster = winner.poster_url;
    }
  } else if (event.note) lines.push('', event.note);
  const coming = ACTIVE.includes(event.status) && event.starts_at > store.now();
  if (coming) lines.push('', attendanceLine(store, event.id));
  if (event.discord_event_id && event.status !== 'cancelled') lines.push('', `[Open the Discord event](${eventUrl(event)})`);

  const built = embed(`🎬 ${safe(event.name)}`, lines.join('\n'), STATUS[event.status].color).setFooter(footer(marker));
  if (poster) built.setThumbnail(poster);
  return view(built, rows(actions(store, event), coming ? attendanceButtons(event) : [], general));
}

/** Posters and descriptions, a few per page. */
function details(store, event, userId, index, notice) {
  const list = page(store.movies(event.id), index, 5);
  const mine = userId && store.myVote(event, userId);
  const header = embed(`🎞️ ${safe(event.name)}`, [
    ...eventSummary(store, event),
    ...(mine ? [`✅ You voted for ${movieText(store.movie(event.id, mine), { links: false })}`] : []),
    ...(list.items.length ? [] : ['', 'No movies yet.']),
  ].join('\n'), STATUS[event.status].color);
  const cards = list.items.map((m) => {
    const built = embed(cut(`${m.title}${m.year ? ` (${m.year})` : ''}`, 250),
      [`${sourceOf(m)}${stars(m)}`, m.overview ? safe(cut(m.overview, 220)) : '', m.link ? `[More info](${m.link.replace(/\)/g, '%29').replace(/\(/g, '%28')})` : '']
        .filter(Boolean).join('\n'), BRAND);
    if (m.poster_url) built.setThumbnail(m.poster_url);
    return built;
  });
  const response = view([header, ...cards], rows(actions(store, event).filter(Boolean).slice(0, -1), pager('view', [event.id], list)));
  if (notice) response.content = notice;
  return response;
}

function ballot(store, event, userId, index, notice) {
  const results = store.results(event.id, event.status === 'runoff' ? 'runoff' : 'main');
  const movies = [...results.rows].sort((a, b) => a.id - b.id); // stable, so pages don't shuffle
  const mine = store.myVote(event, userId);
  const list = page(movies, index, 25);
  const chosen = movies.find((m) => m.id === mine);
  const lines = [
    notice ?? (chosen ? `Your current vote: ${movieText(chosen, { links: false })}` : 'Pick one from the menu below.'),
    `You can change it until ${time(event.status === 'runoff' ? event.runoff_ends_at : event.closes_at, 'f')}.`,
    '',
    fitLines(list.items.map((m) => `• ${movieText(m)} · ${m.percent}% (${m.votes})`), 3000),
  ];
  return view(
    embed(event.status === 'runoff' ? '⚔️ Tie-breaker vote' : `🗳️ ${safe(event.name)}`, lines.join('\n'), STATUS[event.status].color),
    [
      select('cast', [event.id, list.current], chosen ? 'Change your vote…' : 'Choose a movie…',
        list.items.map((m) => ({ label: `${m.title}${m.year ? ` (${m.year})` : ''}`, value: m.id, default: m.id === mine }))),
      ...rows(pager('ballot', [event.id], list)),
    ],
  );
}

function results(store, event, index) {
  const data = store.results(event.id, store.roundOf(event));
  const list = page(data.rows, index, 10);
  const title = `${data.round === 'runoff' ? '⚔️ Tie-breaker' : '📊'} ${isVoting(event) ? 'live' : 'final'} results`;
  return view(
    embed(title, [fitLines(list.items.map(barLine), 3000), '', `👥 ${plural(data.total, 'participant')}`].join('\n'), STATUS[event.status].color),
    rows(pager('results', [event.id], list)),
  );
}

/** Search matches for a suggestion, with the option to keep what was typed. */
function matches(event, found, typed, replaceId = 0) {
  return view(
    embed('🔎 Which one did you mean?', found.map((m, i) => `**${i + 1}.** ${movieText(m)}${stars(m)}`).join('\n')),
    [select('pick', [event.id, replaceId], 'Choose the movie…', [
      ...found.map((m, i) => ({ label: `${i + 1}. ${m.title}${m.year ? ` (${m.year})` : ''}`, value: m.tmdbId, description: m.overview })),
      { label: 'None of these: add what I typed', value: 'typed', description: typed },
    ])],
  );
}

// ---- one-off channel posts ----
function announcement(store, event, marker) {
  const winner = winnerOf(store, event);
  if (!winner) return null;
  const built = embed('🍿 We have a winner!', [
    winnerText(store, event, winner), '', `📅 ${time(event.starts_at)} (${time(event.starts_at, 'R')})`,
  ].join('\n'), STATUS.winner_announced.color).setFooter(footer(marker));
  if (winner.poster_url) built.setImage(winner.poster_url);
  return view(built);
}

function votingNotice(store, event, marker) {
  return view(embed('🗳️ Voting is open!', [
    `Suggestions are closed. Pick from **${plural(store.movies(event.id).length, 'movie')}** before ${time(event.closes_at, 'f')}.`,
    `📅 Movie night ${time(event.starts_at, 'R')}`,
  ].join('\n'), STATUS.voting.color).setFooter(footer(marker)),
  rows([button('vote', [event.id], 'Vote', { style: ButtonStyle.Success, emoji: '🗳️' })]));
}

function runoffNotice(store, event, marker) {
  const tied = store.results(event.id, 'runoff').rows;
  return view(embed('⚔️ It’s a tie!', [
    fitLines(tied.map((m) => `• ${movieText(m, { links: false })}`), 2000),
    '', `A tie-breaker vote is open and closes ${time(event.runoff_ends_at, 'R')}. Everyone can vote again.`,
  ].join('\n'), STATUS.runoff.color).setFooter(footer(marker)),
  rows([button('vote', [event.id], 'Vote in the tie-breaker', { style: ButtonStyle.Success, emoji: '🗳️' })]));
}

function reminder(store, event, marker) {
  const winner = winnerOf(store, event);
  const built = embed('⏰ Movie night reminder', [
    `Movie night starts ${time(event.starts_at, 'R')} (${time(event.starts_at, 't')}).`,
    winner ? `🎬 We’re watching ${movieText(winner)}` : '🗳️ The movie is still being decided. Check the card!',
  ].join('\n'), BRAND).setFooter(footer(marker));
  if (winner?.poster_url) built.setThumbnail(winner.poster_url);
  return view(built);
}

const REPLACED = {
  reminder: 'reminder', voting: 'voting notice', runoff: 'tie-breaker notice', result: 'winner announcement',
  moved: 'date change', retracted: 'post',
};

/** `kind` says which earlier post is being replaced; 'cancelled' is the new notice. */
function cancelled(event, marker, kind) {
  const old = REPLACED[kind];
  const lines = [
    `The movie night planned for ${time(event.starts_at)} **will not be going ahead**.`,
    ...(event.note ? [event.note] : []),
    ...(old ? [`*This replaces an earlier ${old}.*`] : []),
  ];
  return view(embed(old ? `🚫 Cancelled: ${old}` : '🚫 Movie night cancelled', lines.join('\n'), STATUS.cancelled.color)
    .setFooter(footer(marker)));
}

// ---- extras ----
const moved = (event, marker) => view(embed('📅 Movie night has moved', [
  `It’s now ${time(event.starts_at)} (${time(event.starts_at, 'R')}).`, 'The card has the updated deadlines.',
].join('\n'), BRAND).setFooter(footer(marker)));

const retracted = (marker) => view(embed('🔓 Voting was reopened', 'This earlier post no longer applies. Check the card for the latest.',
  STATUS.cancelled.color).setFooter(footer(marker)));

// TMDB asks for its logo beside the credit. Save an approved one here to show it.
const LOGO = path.join(__dirname, '..', '..', '..', 'assets', 'tmdb-logo.png');

function help() {
  const built = embed('❔ How Movie Night works', [
  '**Suggest:** press 💡 and type a title. Each night has a limit for the whole list and for each member. Suggestions close 48 hours before the movie.',
  '**Your picks:** press 🙋 **My suggestions** to replace or remove your own while suggestions are open.',
  '**Coming?** answer Going, Maybe or Can’t make it. Press it again to remove your answer.',
  '**Vote:** press 🗳️ and pick. One vote each, change it any time. Totals are public; who voted for what is private.',
  '**Ties:** a one-hour tie-breaker runs. If that ties too, the bot picks one of them at random.',
  '**Results:** the winner is announced automatically, and reminders follow.',
  '**Afterwards:** rate the movie out of 5. `/next-movie`, `/movie-history` and `/movie-stats` show the rest.',
  '*With less than 48 hours’ notice, the deadlines are squeezed to fit.*',
  '',
  '**Organisers:** `/movie-night` schedules a night; `/movie-night-setup` configures the bot.',
  '',
  '**Your data:** your Discord ID is stored with your votes and suggestions. Usernames and messages are not. Title searches are sent to TMDB.',
  '',
  `**Credits:** movie data and images from [TMDB](https://www.themoviedb.org). ${ATTRIBUTION}`,
  ].join('\n'));
  if (!existsSync(LOGO)) return view(built);
  built.setThumbnail('attachment://tmdb-logo.png');
  return { ...view(built), files: [LOGO] };
}

module.exports = {
  card, details, ballot, results, matches, announcement, votingNotice, runoffNotice, reminder, cancelled, winnerOf,
  moved, retracted, help, eventSummary, hasTotals, ACTIVE,
};
