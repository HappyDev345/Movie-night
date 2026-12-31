'use strict';
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const migrations = require('./migrations');

function migrate(db, list = migrations) {
  const current = db.pragma('user_version', { simple: true });
  if (current > list.length) {
    throw new Error(`Database is at version ${current}, newer than this bot (${list.length}).`);
  }
  for (let version = current; version < list.length; version += 1) {
    db.transaction(() => {
      db.exec(list[version]);
      db.pragma(`user_version = ${version + 1}`);
    })();
  }
}

/**
 * The first bot's database has tables of the same names with a different shape.
 * Leave it untouched and use a new file beside it.
 */
function open(file, log) {
  const db = new Database(file);
  const legacy = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'movie_nights'").get();
  if (!legacy) return db;
  db.close();
  const { dir, name, ext } = path.parse(file);
  const next = path.join(dir, `${name}-v2${ext}`);
  log.warn(`${file} belongs to the old bot and was left as it is. Using ${next} instead.`);
  return new Database(next);
}

function openDatabase(file, log = console) {
  if (file !== ':memory:') mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = open(file, log);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

module.exports = { openDatabase, migrate };
