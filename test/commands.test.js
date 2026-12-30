const assert = require("node:assert/strict");
const { test } = require("node:test");
const { command } = require("../src/commands");

test("existing commands remain registered with paginated list and show options", () => {
  const subcommands = command.toJSON().options;
  const names = subcommands.map((option) => option.name);

  for (const name of [
    "create",
    "list",
    "show",
    "add-movie",
    "remove-movie",
    "open-voting",
    "close-voting",
    "vote",
    "announce",
    "help",
    "privacy",
  ]) {
    assert.ok(names.includes(name), `Missing command: ${name}`);
  }
  for (const name of ["list", "show"]) {
    assert.ok(subcommands.find((option) => option.name === name).options.some((option) => option.name === "page"));
  }
});
