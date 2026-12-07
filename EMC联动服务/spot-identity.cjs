'use strict';

// Formatting and an optional city prefix are not a second visitable venue.
// Keep branch/building names: a new museum branch must not be guessed identical.
function spotKey(name, city = '') {
  let key = String(name || '').normalize('NFKC').replace(/[\s·•・、，,。:：\-—_]/g, '').toLowerCase();
  const prefix = String(city || '').normalize('NFKC').replace(/市$/, '').replace(/\s/g, '').toLowerCase();
  if (prefix && key.startsWith(prefix) && key.length > prefix.length + 2) key = key.slice(prefix.length).replace(/^市/, '');
  return key;
}

module.exports = {spotKey};
