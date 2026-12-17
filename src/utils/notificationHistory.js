export const HISTORY_ENTRY_PREFIX = 'tirumala_notification_entry:';
export const HISTORY_STATE_PREFIX = 'tirumala_notification_state:';
export const HISTORY_CHANGED = 'tirumala-notification-history-changed';
// Matched by public/sw.js. This cache contains only public event and announcement copy.
const PUSH_HISTORY_CACHE = 'tirumala-push-history-v1';

export function readHistoryStorage(browser) {
  const entries = new Map();
  const states = new Map();
  try {
    const storage = browser.localStorage;
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key?.startsWith(HISTORY_STATE_PREFIX)) {
        const value = storage.getItem(key);
        if (value === 'read' || value === 'hidden') states.set(key.slice(HISTORY_STATE_PREFIX.length), value);
      } else if (key?.startsWith(HISTORY_ENTRY_PREFIX)) {
        try {
          const entry = JSON.parse(storage.getItem(key));
          if (entry?.id === key.slice(HISTORY_ENTRY_PREFIX.length) &&
            (entry.kind === 'daily' || entry.kind === 'reminder') &&
            typeof entry.title === 'string' && Number.isFinite(entry.timestamp)) entries.set(entry.id, entry);
        } catch {
          // Skip malformed entries while preserving the rest of the history.
        }
      }
    }
  } catch {
    // Storage can be blocked by the browser.
  }
  return { entries, states };
}

export function recordNotification(entry) {
  const key = HISTORY_ENTRY_PREFIX + entry.id;
  try {
    if (localStorage.getItem(key) !== null) return;
    localStorage.setItem(key, JSON.stringify(entry));
  } catch {
    // Use the event to keep a current-tab copy if persistence fails.
  }
  window.dispatchEvent(new CustomEvent(HISTORY_CHANGED, { detail: entry }));
}

export function persistHistoryState(browser, ids, state) {
  try {
    const storage = browser.localStorage;
    for (const id of ids) {
      const key = HISTORY_STATE_PREFIX + id;
      if (storage.getItem(key) !== 'hidden') storage.setItem(key, state);
    }
  } catch {
    // The open tab can still use the in-memory state.
  }
}

export async function readPushHistory(browser) {
  try {
    if (!await browser.caches.has(PUSH_HISTORY_CACHE)) return [];
    const cache = await browser.caches.open(PUSH_HISTORY_CACHE);
    const results = await Promise.allSettled((await cache.keys()).map(async key => {
      const entry = await (await cache.match(key))?.json();
      if (['event', 'announcement', 'personal'].includes(entry?.kind) && typeof entry.id === 'string' &&
        typeof entry.title === 'string' && Number.isFinite(entry.timestamp)) return entry;
    }));
    return results.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
  } catch {
    return [];
  }
}

export function combineNotificationHistory(entries, states) {
  return [...new Map(entries.map(entry => [entry.id, entry])).values()]
    .filter(entry => states.get(entry.id) !== 'hidden')
    .sort((a, b) => b.timestamp - a.timestamp)
    .map(entry => ({ ...entry, unread: states.get(entry.id) !== 'read' }));
}
