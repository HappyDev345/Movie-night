const assert = require("node:assert/strict");
const { test } = require("node:test");
const { parseDateTime } = require("../src/dateTime");

test("accepts complete ISO 8601 date-times with Z and timezone offsets", () => {
  const examples = [
    "2027-02-14T19:00+11:00",
    "2027-02-14T08:00Z",
    "2024-02-29T23:59:59.125-05:30",
  ];

  for (const value of examples) {
    assert.equal(parseDateTime(value, "Start"), Date.parse(value));
  }
});

test("rejects invalid calendar dates with a clear error", () => {
  for (const value of ["2025-02-29T19:00Z", "2027-02-30T19:00Z", "2027-04-31T19:00Z", "2027-13-01T19:00Z"]) {
    assert.throws(() => parseDateTime(value, "Start"), /valid calendar date/);
  }
});

test("rejects impossible times and invalid timezone offsets", () => {
  for (const value of ["2027-02-14T24:00Z", "2027-02-14T19:60Z", "2027-02-14T19:00:60Z"]) {
    assert.throws(() => parseDateTime(value, "Start"), /valid time/);
  }
  assert.throws(() => parseDateTime("2027-02-14T19:00+15:00", "Start"), /valid ISO 8601 timezone offset/);
});

test("rejects missing timezones and incorrectly formatted strings", () => {
  assert.throws(() => parseDateTime("2027-02-14T19:00", "Start"), /explicit timezone/);
  assert.throws(() => parseDateTime("February 14 at 7pm", "Start"), /complete ISO 8601 date-time/);
  assert.throws(() => parseDateTime("2027-02-14", "Start"), /complete ISO 8601 date-time/);
});
