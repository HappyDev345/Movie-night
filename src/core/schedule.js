'use strict';
const HOUR = 3600_000;
const VOTING_LEAD = 48 * HOUR;
const CLOSE_LEAD = 12 * HOUR;
const MIN_NOTICE = HOUR;

/**
 * When voting opens (suggestions close) and closes. Normally 48 h and 12 h before
 * the movie; with less notice the remaining time is shared out instead.
 */
function plan(startsAt, now) {
  const notice = startsAt - now;
  if (notice >= VOTING_LEAD + HOUR) return { opensAt: startsAt - VOTING_LEAD, closesAt: startsAt - CLOSE_LEAD };
  const closesAt = notice >= 2 * CLOSE_LEAD ? startsAt - CLOSE_LEAD : now + Math.round(notice * 0.8);
  return { opensAt: now + Math.round((closesAt - now) / 2), closesAt };
}

/** A one hour runoff, shortened if the movie is about to start. */
const runoffEnd = (startsAt, now) => now + Math.min(HOUR, Math.max(2 * 60_000, Math.round((startsAt - now) / 2)));

module.exports = { plan, runoffEnd, HOUR, MIN_NOTICE };
