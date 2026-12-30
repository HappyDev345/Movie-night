const assert = require("node:assert/strict");
const { test } = require("node:test");
const { command } = require("../src/commands");

test("help and privacy are registered as movie-night subcommands", () => {
  const subcommands = command.toJSON().options.map((option) => option.name);

  assert.ok(subcommands.includes("help"));
  assert.ok(subcommands.includes("privacy"));
});
