'use strict';
const { UserError } = require('./errors');

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const EXAMPLES = '`14/02 7:30pm`, `friday 7pm`, `tomorrow 19:00` or `2027-02-14 19:00`';

const formatters = new Map();
function formatter(zone) {
  if (!formatters.has(zone)) {
    formatters.set(zone, new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit',
    }));
  }
  return formatters.get(zone);
}

/** Returns the canonical IANA name, or throws. */
function checkTimezone(zone) {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    throw new UserError(`“${zone}” is not a timezone I know. Use a name such as \`Australia/Sydney\`.`);
  }
}

function wallTime(ms, zone) {
  const parts = Object.fromEntries(formatter(zone).formatToParts(ms).map((p) => [p.type, Number(p.value)]));
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute };
}

const asUtc = (w) => Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);

/** Converts a clock time in `zone` to epoch ms. Rejects times skipped by daylight saving. */
function toEpoch(wall, zone) {
  const target = asUtc(wall);
  // Offsets either side of the target cover any daylight saving change.
  const candidates = [-36, 36]
    .map((hours) => {
      const probe = target + hours * 3600_000;
      return target - (asUtc(wallTime(probe, zone)) - probe);
    })
    .filter((ms) => asUtc(wallTime(ms, zone)) === target);
  if (!candidates.length) throw new UserError('That time is skipped by daylight saving. Pick another.');
  return Math.min(...candidates);
}

/** Text for pre-filling a form, in the server's timezone. */
function formatInput(ms, zone) {
  const w = wallTime(ms, zone);
  const two = (n) => String(n).padStart(2, '0');
  return `${w.year}-${two(w.month)}-${two(w.day)} ${two(w.hour)}:${two(w.minute)}`;
}

/** Parses what a person types. Slash dates are day/month. */
function parseWhen(text, zone, now = Date.now(), label = 'Date') {
  const fail = () => new UserError(`${label}: I couldn’t read “${String(text).slice(0, 40)}”. Try ${EXAMPLES}.`);
  const input = String(text).trim().toLowerCase().replace(/,/g, ' ').replace(/\bat\b/g, ' ').replace(/\s+/g, ' ');
  const match = input.match(/^(.*?)\s*\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/);
  if (!match || !match[1]) throw fail();
  const [, datePart, hourText, minuteText, half] = match;
  let hour = Number(hourText);
  const minute = Number(minuteText || 0);
  // A bare "7" is ambiguous, so require minutes or am/pm.
  if (!half && !minuteText) throw fail();
  if (half) {
    if (hour < 1 || hour > 12) throw fail();
    hour = (hour % 12) + (half === 'pm' ? 12 : 0);
  }
  if (hour > 23 || minute > 59) throw fail();

  const today = wallTime(now, zone);
  const addDays = (days) => {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day + days));
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
  };

  let date;
  let found;
  const weekday = WEEKDAYS.findIndex((name) => datePart === name || datePart === name.slice(0, 3));
  if (datePart === 'today' || datePart === 'tonight') date = addDays(0);
  else if (datePart === 'tomorrow') date = addDays(1);
  else if (weekday >= 0) {
    const current = new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay();
    let days = (weekday - current + 7) % 7;
    if (days === 0 && toEpoch({ ...addDays(0), hour, minute }, zone) <= now) days = 7;
    date = addDays(days);
  } else if ((found = datePart.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) {
    date = { year: +found[1], month: +found[2], day: +found[3] };
  } else if ((found = datePart.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?$/))) {
    date = { day: +found[1], month: +found[2], year: found[3] ? +found[3] : today.year };
    if (found[3]?.length === 2) date.year += 2000;
    // Without a year, a date already gone means next year.
    if (!found[3] && toEpoch({ ...date, hour, minute }, zone) <= now) date.year += 1;
  } else throw fail();

  const check = new Date(Date.UTC(date.year, date.month - 1, date.day));
  if (check.getUTCMonth() !== date.month - 1 || check.getUTCDate() !== date.day) throw fail();
  return toEpoch({ ...date, hour, minute }, zone);
}

module.exports = { parseWhen, formatInput, checkTimezone, toEpoch };
