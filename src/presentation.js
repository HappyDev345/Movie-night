const DISCORD_MESSAGE_LIMIT = 2000;
const PAGE_SIZE = 5;

function discordTime(timestamp, style = "F") {
  return `<t:${Math.floor(timestamp / 1000)}:${style}>`;
}

function countdownContent(night, now = Date.now()) {
  const votingOpen = night.voting_open === 1 && night.vote_deadline > now;
  const votingLine = now >= night.vote_deadline
    ? "Voting: closed (deadline passed)"
    : `Voting: ${votingOpen ? "open" : "not open"} — deadline ${discordTime(night.vote_deadline)} (${discordTime(night.vote_deadline, "R")})`;
  const eventLine = now >= night.starts_at
    ? `Movie night: started ${discordTime(night.starts_at, "R")}`
    : `Movie night starts ${discordTime(night.starts_at)} (${discordTime(night.starts_at, "R")})`;
  return `**Movie night #${night.id}: ${night.title}**\n${votingLine}\n${eventLine}`;
}

function countdownNeedsSync(night, content, forceVerify = false) {
  return forceVerify
    || !night.countdown_message_id
    || night.countdown_content !== content;
}

function paginate(items, page = 1, pageSize = PAGE_SIZE) {
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  if (!Number.isInteger(page) || page < 1 || page > pageCount) {
    throw new Error(`Page ${page} is unavailable. Choose a page from 1 to ${pageCount}.`);
  }
  const start = (page - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    page,
    pageCount,
  };
}

function singleLine(value) {
  return value.replace(/\s+/g, " ").trim();
}

function pageHint(page, pageCount, command) {
  if (pageCount <= 1) return "";
  if (page < pageCount) {
    return `\nPage ${page}/${pageCount}. More results: \`${command} page:${page + 1}\`.`;
  }
  return `\nPage ${page}/${pageCount}. This is the last page.`;
}

function buildNightListPage(nights, page) {
  const result = paginate(nights, page);
  const lines = result.items.map((night) =>
    `**#${night.id} — ${singleLine(night.title)}** · ${discordTime(night.starts_at, "R")}`,
  );
  const body = lines.length ? lines.join("\n") : "There are no movie nights scheduled yet.";
  return `**Scheduled movie nights**\n${body}${pageHint(result.page, result.pageCount, "/movie-night list")}`;
}

function buildMovieListPage(night, movies, page, now = Date.now()) {
  const result = paginate(movies, page);
  const lines = result.items.map((movie) =>
    `**#${movie.id}** ${singleLine(movie.title)}`,
  );
  const body = lines.length ? lines.join("\n") : "No movie options yet.";
  return `**Movie night #${night.id}: ${singleLine(night.title)}**\nVoting is **${night.voting_open === 1 && night.vote_deadline > now ? "open" : "closed"}**. Deadline: ${discordTime(night.vote_deadline)}\n${body}${pageHint(result.page, result.pageCount, `/movie-night show event_id:${night.id}`)}`;
}

function buildAnnouncement(night, winners) {
  const title = singleLine(night.title);
  if (winners.length === 0) {
    return {
      content: `**Movie night result: ${title}**\nNo votes were cast.`,
      attachment: null,
    };
  }

  let previewCount = Math.min(10, winners.length);
  let content;
  while (true) {
    const preview = winners.slice(0, previewCount).map((winner) =>
      `**${singleLine(winner.title)}** (${winner.votes} vote${winner.votes === 1 ? "" : "s"})`,
    );
    const remaining = winners.length - previewCount;
    content = `🏆 **Movie night result: ${title}**\n${preview.join("\n")}`;
    if (remaining > 0) {
      content += `\n${remaining} more tied winners are in the attached full list.`;
    }
    if (content.length <= DISCORD_MESSAGE_LIMIT || previewCount === 0) {
      break;
    }
    previewCount -= 1;
  }

  let attachment = null;
  if (winners.length > previewCount) {
    const fullList = winners.map((winner) =>
      `${singleLine(winner.title)} — ${winner.votes} vote${winner.votes === 1 ? "" : "s"}`,
    );
    attachment = {
      attachment: Buffer.from(fullList.join("\n"), "utf8"),
      name: `movie-night-${night.id}-winners.txt`,
    };
  }
  return { content, attachment };
}

module.exports = {
  DISCORD_MESSAGE_LIMIT,
  PAGE_SIZE,
  buildAnnouncement,
  buildMovieListPage,
  buildNightListPage,
  countdownContent,
  countdownNeedsSync,
  discordTime,
  paginate,
};
