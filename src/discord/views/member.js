'use strict';
const {
  STATUS, ButtonStyle, time, safe, cut, plural, movieText, fitLines, embed, button, rows, page, pager, select, view,
} = require('./common');

const hasResults = (event) => ['voting', 'closed', 'announced'].includes(event.status)
  || (event.status === 'archived' && !event.cancelled);
const statusOf = (event) => STATUS[event.status === 'archived' && event.cancelled ? 'cancelled' : event.status];
const isFinal = (event) => event.status !== 'voting';

function eventSummary(store, event) {
  const status = statusOf(event);
  const lines = [`${status.icon} **${status.label}**`, `📅 ${time(event.starts_at)} (${time(event.starts_at, 'R')})`];
  if (['draft', 'suggestions', 'voting'].includes(event.status)) {
    lines.push(`🗳️ Voting closes ${time(event.closes_at, 'f')} (${time(event.closes_at, 'R')})`);
  }
  if (hasResults(event)) lines.push(`👥 ${plural(store.voterCount(event.id), 'participant')}`);
  return lines;
}

const bar = (percent) => '▰'.repeat(Math.round(percent / 10)).padEnd(10, '▱');
const barLine = (m, title = movieText(m, { links: false })) => `${title}\n\`${bar(m.percent)}\` ${m.percent}% · ${plural(m.votes, 'vote')}`;

/** Who is ahead while voting is open, or who won once it has closed. */
function headline(event, { total, winners }) {
  const final = isFinal(event);
  if (!total) return final ? '🤷 **No votes were cast**, so there’s no winner.' : '*No votes yet.*';
  if (winners.length === 1) return `${final ? '🏆 Winner:' : '📈 Leading:'} ${movieText(winners[0])}`;
  const names = fitLines(winners.map((w) => `• ${movieText(w, { links: false })}`), 700);
  return `🤝 **${final ? `It’s a ${winners.length}-way tie!` : `${winners.length}-way tie for the lead`}**\n${names}`;
}

function actions(event) {
  return [
    event.status === 'voting' && button('vote', [event.id], 'Vote', { style: ButtonStyle.Success, emoji: '🗳️' }),
    event.status === 'suggestions' && button('suggest', [event.id], 'Suggest a movie', { style: ButtonStyle.Primary, emoji: '💡' }),
    hasResults(event) && button('results', [event.id, 0], event.status === 'voting' ? 'All results' : 'Results', { emoji: '📊' }),
  ];
}

/** The one persistent card, showing the current movie night. */
function card(store, guildId, marker) {
  const event = store.currentEvent(guildId);
  const footer = { text: `Movie Night · ${marker}` };
  const general = [
    button('past', [0], 'Past nights', { emoji: '📦' }),
    button('help', [], 'How it works', { emoji: '❔' }),
    button('panel', [], 'Admin Controls', { emoji: '🎛️', style: ButtonStyle.Primary }),
  ];
  if (!event) {
    return view(embed('🍿 Movie Night', 'No movie night planned right now. Check back soon!').setFooter(footer), rows(general));
  }
  const lines = eventSummary(store, event);
  if (event.description) lines.push('', safe(event.description));
  const movies = store.movies(event.id);
  if (hasResults(event)) {
    const results = store.results(event.id);
    lines.push('', headline(event, results), '', fitLines(results.rows.slice(0, 8).map((r) => barLine(r)), 2000));
    if (movies.length > 8) lines.push(`*…and ${movies.length - 8} more in All results*`);
  } else if (['draft', 'suggestions'].includes(event.status)) {
    lines.push('', `**On the list (${movies.length})**`, movies.length
      ? fitLines(movies.slice(0, 15).map((m) => `• ${movieText(m, { links: false })}`), 2000)
      : '*Nothing yet. Be the first to suggest something!*');
    if (movies.length > 15) lines.push(`*…and ${movies.length - 15} more in Movie list*`);
  }
  const built = embed(`🎬 ${safe(event.name)}`, lines.join('\n'), statusOf(event).color).setFooter(footer);
  const cancelled = statusOf(event) === STATUS.cancelled;
  return view(built, rows(
    cancelled ? [] : [...actions(event), movies.length > 0 && button('view', [event.id, 0], 'Movie list', { emoji: 'ℹ️' })],
    general,
  ));
}

function details(store, event, userId, index) {
  const lines = eventSummary(store, event);
  if (event.description) lines.push('', safe(event.description));
  const list = page(store.movies(event.id), index, 10);
  if (list.items.length) lines.push('', '**Movies**', fitLines(list.items.map((m) => `• ${movieText(m)}`), 2800));
  const mine = store.myVote(event.id, userId);
  if (mine) lines.push('', `✅ You voted for ${movieText(store.movie(event.id, mine), { links: false })}`);
  return view(
    embed(`🎬 ${safe(event.name)}`, lines.join('\n'), statusOf(event).color),
    rows(actions(event), pager('view', [event.id], list)),
  );
}

function ballot(store, event, userId, index, notice) {
  const results = store.results(event.id);
  const movies = [...results.rows].sort((a, b) => a.id - b.id); // stable order, so pages don't shuffle
  const mine = store.myVote(event.id, userId);
  const list = page(movies, index, 25);
  const chosen = movies.find((m) => m.id === mine);
  const lines = [
    notice ?? (chosen ? `Your current vote: ${movieText(chosen, { links: false })}` : 'Pick one from the menu below.'),
    `You can change it until ${time(event.closes_at, 'f')}.`,
    '',
    fitLines(list.items.map((m) => `• ${movieText(m)} · ${m.percent}% (${m.votes})`), 3000),
  ];
  return view(
    embed(`🗳️ ${safe(event.name)}`, lines.join('\n'), STATUS.voting.color),
    [
      select('cast', [event.id, list.current], chosen ? 'Change your vote…' : 'Choose a movie…',
        list.items.map((m) => ({ label: `${m.title}${m.year ? ` (${m.year})` : ''}`, value: m.id, default: m.id === mine }))),
      ...rows(pager('ballot', [event.id], list)),
    ],
  );
}

function resultEmbed(store, event, title, index = 0) {
  const results = store.results(event.id);
  const list = page(results.rows, index, 10);
  const body = [
    headline(event, results), '',
    fitLines(list.items.map((r) => barLine(r)), 2600), '',
    `👥 ${plural(results.total, 'participant')} · 📅 ${time(event.starts_at)}`,
  ];
  return { built: embed(`${title}: ${safe(event.name)}`, body.join('\n'), STATUS.announced.color), list };
}

/** The public announcement. */
function resultMessage(store, event, marker) {
  const { built, list } = resultEmbed(store, event, '🎉 Movie night results');
  built.setFooter({ text: `Movie Night · ${marker}` });
  return view(built, list.count > 1 ? rows([button('results', [event.id, 0], 'All results', { emoji: '📋' })]) : []);
}

function resultDetails(store, event, index) {
  const { built, list } = resultEmbed(store, event, isFinal(event) ? '📊 Final results' : '📊 Live results', index);
  return view(built, rows(pager('results', [event.id], list)));
}

function past(store, guildId, index) {
  const list = page(store.pastEvents(guildId), index, 25);
  return view(
    embed('📦 Past movie nights', list.items.length ? 'Pick one to see it.' : 'Nothing here yet.'),
    [
      ...(list.items.length ? [select('open', [], 'Choose a movie night…',
        list.items.map((e) => ({ label: e.name, value: e.id })))] : []),
      ...rows(pager('past', [], list)),
    ],
  );
}

const help = () => view(embed('❔ How Movie Night works', [
  '**Suggest:** while suggestions are open, press 💡. Your movie goes straight onto the list.',
  '**Vote:** press 🗳️ and pick from the menu. One vote each, change it any time before voting closes.',
  '**Results:** totals are live and public, but nobody can see who voted for what. An organiser announces the result after voting closes.',
  '',
  '**Organisers:** `/movie-night setup` chooses the channel, `/movie-night create` plans the next night, and **Admin Controls** on the card runs it.',
  '',
  '**Your data:** the bot stores your Discord ID with your votes and suggestions, plus the movie nights and channel settings for this server. It does not store usernames or read your messages. Ask whoever runs the bot if you want your data removed.',
].join('\n')));

module.exports = { card, details, ballot, resultMessage, resultDetails, past, help, hasResults, eventSummary };
