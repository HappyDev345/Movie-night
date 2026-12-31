'use strict';
const id = (action, ...args) => ['mn', action, ...args].join(':');

function parseId(customId) {
  const [prefix, action, ...args] = String(customId).split(':');
  return prefix === 'mn' && action ? { action, args: args.map(Number) } : null;
}

module.exports = { id, parseId };
