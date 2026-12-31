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

function openDatabase(file) {
  if (file !== ':memory:') mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new Database(file);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

module.exports = { openDatabase, migrate };
