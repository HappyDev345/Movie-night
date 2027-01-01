'use strict';
/* Your suggestions, attendance, ratings, history and statistics. */
const {
  STATUS, BRAND, ButtonStyle, time, safe, cut, plural, movieText, fitLines, embed, button, rows, page, pager, select, view,
} = require('./common');
const { SUGGESTING } = require('../../core/store');

const RESPONSE = { going: '✅ Going', maybe: '❔ Maybe', no: '❌ Can’t make it' };
const CODES = ['going', 'maybe', 'no'];
const named = (m) => `${m.title}${m.year ? ` (${m.year})` : ''}`;
const scoreText = ({ count, average }) => (count ? `⭐ ${average} / 5 from ${plural(count, 'rating')}` : 'No ratings yet');

const attendanceButtons = (event) => CODES.map((code, i) => button('rsvp', [event.id, i + 1],
  RESPONSE[code].slice(2), { emoji: RESPONSE[code].slice(0, 1) }));

const attendanceLine = (store, eventId) => {
  const counts = store.attendanceCounts(eventId);
  return `**Who’s coming?** ${CODES.map((c) => `${RESPONSE[c]}: ${counts[c]}`).join(' · ')}`;
};

function mine(store, event, userId, notice) {
  const list = store.mySuggestions(event.id, userId);
  const open = SUGGESTING.includes(event.status) && event.opens_at > store.now();
  const limit = store.guild(event.guild_id).suggestion_limit;
  return view(
    embed('🙋 Your suggestions', [
      ...(notice ? [notice, ''] : []),
      list.length ? list.map((m) => `• ${movieText(m)}`).join('\n') : 'You haven’t suggested anything for this night yet.',
      '',
      open ? `${list.length} of ${limit} used. Pick one below to replace or remove it.` : 'Suggestions are closed, so these can’t be changed.',
    ].join('\n')),
    [
      ...(open && list.length ? [select('mine', [event.id], 'Replace or remove…', list.map((m) => ({ label: named(m), value: m.id })))] : []),
      ...rows([open && button('suggest', [event.id], 'Suggest a Movie', { style: ButtonStyle.Primary, emoji: '💡' })]),
    ],
  );
}

const mineOne = (event, movie) => view(
  embed('🙋 Your suggestion', movieText(movie)),
  rows([
    button('replace', [event.id, movie.id], 'Replace', { style: ButtonStyle.Primary, emoji: '🔁' }),
    button('unsuggest', [event.id, movie.id], 'Remove', { style: ButtonStyle.Danger, emoji: '🗑️' }),
    button('mylist', [event.id], 'Back', { emoji: '↩️' }),
  ]),
);

function ratingPost(store, event, marker) {
  const winner = store.movies(event.id).find((m) => m.id === event.winner_movie_id);
  if (!winner) return null;
  const open = event.rating_until > store.now();
  const built = embed('🎬 How did you enjoy the movie?', [
    movieText(winner), '',
    scoreText(store.ratingSummary(event.id)),
    open ? `Rate it before ${time(event.rating_until, 'f')}. Your own rating stays private.` : '*Ratings are now closed.*',
  ].join('\n'), STATUS.winner_announced.color).setFooter({ text: `Movie Night · ${marker}` });
  if (winner.poster_url) built.setThumbnail(winner.poster_url);
  return view(built, open ? rows([1, 2, 3, 4, 5].map((n) => button('rate', [event.id, n], String(n), { emoji: '⭐' }))) : []);
}

const rated = (event, stars) => view(
  embed('⭐ Thanks!', `You rated it **${stars} / 5**. Press another star on the post to change it.`),
  rows([button('reviewform', [event.id], 'Add a short review (optional)', { emoji: '📝' })]),
);

function historyList(store, guildId, index) {
  const list = page(store.pastEvents(guildId), index, 10);
  const lines = list.items.map((e) => {
    const s = store.nightSummary(e);
    return `**${s.winner ? safe(s.winner.title) : safe(e.name)}** · ${time(e.starts_at, 'd')}\n`
      + `🗳️ ${plural(s.votes, 'vote')} · ${scoreText(s)}`;
  });
  return view(
    embed('📦 Past movie nights', fitLines(lines) || 'Nothing here yet.'),
    [
      ...(list.items.length ? [select('open', [], 'See a past night…', list.items.map((e) => ({
        label: store.nightSummary(e).winner?.title ?? e.name, value: e.id, description: new Date(e.starts_at).toISOString().slice(0, 10),
      })))] : []),
      ...rows(pager('past', [], list)),
    ],
  );
}

function historyNight(store, event, organiser) {
  const s = store.nightSummary(event);
  const reviews = organiser ? store.reviews(event.id) : [];
  const built = embed(`📼 ${s.winner ? named(s.winner) : event.name}`, [
    `📅 Watched ${time(event.starts_at, 'D')}`,
    `🗳️ ${plural(s.votes, 'vote')} in the main round`,
    scoreText(s),
    `✅ ${plural(store.attendanceCounts(event.id).going, 'person')} said they were going`,
    ...(reviews.length ? ['', '**Reviews** (organisers only, unnamed)', fitLines(reviews.map((r) => `${'⭐'.repeat(r.stars)} ${safe(r.review)}`), 2500)] : []),
  ].join('\n'), BRAND);
  if (s.winner?.poster_url) built.setImage(s.winner.poster_url);
  return view(built, rows([
    button('view', [event.id, 0], 'All movies', { emoji: '🎞️' }),
    button('past', [0], 'Back', { emoji: '↩️' }),
  ]));
}

function statistics(store, guildId) {
  const s = store.stats(guildId);
  const section = (title, lines) => (lines.length ? ['', `**${title}**`, ...lines] : []);
  return view(embed('📊 Movie Night statistics', cut([
    `🍿 Movie nights: **${s.nights}**`,
    `🗳️ Votes cast: **${s.votes}**`,
    ...section('Highest rated', s.rated.map((m) => `⭐ ${m.average} · ${safe(m.title)} (${plural(m.count, 'rating')})`)),
    ...section('Most suggested by people', s.suggested.map((m) => `• ${safe(m.title)} (${m.count} times)`)),
    ...section('Genres we pick most', s.genres.map(([g, n]) => `• ${safe(g)} (${n})`)),
  ].join('\n'), 4000)));
}

module.exports = {
  RESPONSE, CODES, attendanceButtons, attendanceLine, mine, mineOne, ratingPost, rated, historyList, historyNight, statistics,
};
