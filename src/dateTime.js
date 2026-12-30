function parseDateTime(value, label) {
  const dateTimePattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})$/i;
  const match = typeof value === "string" ? value.match(dateTimePattern) : null;
  if (!match) {
    const hasDateTimePrefix = typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value);
    const hasTimezone = typeof value === "string" && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value);
    if (hasDateTimePrefix && !hasTimezone) {
      throw new Error(`${label} must include an explicit timezone, such as Z or +11:00.`);
    }
    throw new Error(`${label} must be a complete ISO 8601 date-time, such as 2027-02-14T19:00+11:00.`);
  }

  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , zone] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText || 0);

  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysPerMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > (daysPerMonth[month - 1] || 0)) {
    throw new Error(`${label} must contain a valid calendar date.`);
  }
  if (hour > 23 || minute > 59 || second > 59) {
    throw new Error(`${label} must contain a valid time (hours 00-23, minutes and seconds 00-59).`);
  }
  if (zone.toUpperCase() !== "Z") {
    const offsetHours = Number(zone.slice(1, 3));
    const offsetMinutes = Number(zone.slice(4, 6));
    if (offsetMinutes > 59 || offsetHours > 14 || (offsetHours === 14 && offsetMinutes !== 0)) {
      throw new Error(`${label} must use a valid ISO 8601 timezone offset (maximum +14:00 or -14:00).`);
    }
  }

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    throw new Error(`${label} is outside the supported date range.`);
  }
  return timestamp;
}

module.exports = { parseDateTime };
