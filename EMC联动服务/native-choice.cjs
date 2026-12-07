'use strict';

// Chaoxing may serialize a single native choice as this UI event envelope.
// The selected label is the human input; index and stepId are not itinerary
// facts. Unrecognized JSON remains untouched for the understanding model.
function normalizeNativeChoiceMessage(message) {
  if (typeof message !== 'string' || !message.trim().startsWith('{')) return message;
  let event;
  try { event = JSON.parse(message); } catch { return message; }
  if (!event || Array.isArray(event) || typeof event !== 'object') return message;
  const keys = ['stepId', 'index', 'choiceMessageId', 'value', 'key'];
  if (Object.keys(event).length !== keys.length || keys.some(key => !Object.hasOwn(event, key))) return message;
  if (!Number.isSafeInteger(event.stepId) || event.stepId <= 0 || !Number.isSafeInteger(event.index) || event.index < 0) return message;
  if (typeof event.choiceMessageId !== 'string' || !/^[a-f0-9]{32}$/i.test(event.choiceMessageId)) return message;
  if (typeof event.value !== 'string' || !event.value.trim() || event.value.length > 100 || event.key !== event.value) return message;
  return event.value.trim();
}

module.exports = {normalizeNativeChoiceMessage};
