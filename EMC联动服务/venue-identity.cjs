'use strict';
// An exact catalogue label wins over a substring alias. For decorated event
// labels, retain the most specific match rather than treating both as venues.
function matchingVenueNames(text, names) {
  if (typeof text !== 'string') return [];
  const known = [...new Set(names.filter(n => typeof n === 'string' && n))];
  if (known.includes(text)) return [text];
  const found = known.filter(name => text.includes(name));
  return found.filter(name => !found.some(other => other !== name && other.includes(name)));
}
module.exports = {matchingVenueNames};
