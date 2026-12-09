import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { eventNotificationPath, findDailyAlertEvent, formatNotificationTime } from '../src/utils/eventNotifications.js';
import { fetchPublicNotifications } from '../src/utils/publicNotifications.js';
import {
  combineNotificationHistory, HISTORY_ENTRY_PREFIX, HISTORY_STATE_PREFIX, persistHistoryState, readHistoryStorage,
} from '../src/utils/notificationHistory.js';

const notice = (n, time) => ({
  id: '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  title: 'Announcement ' + n, body: 'Details', published_at: time,
});

function mockFeed(...responses) {
  const calls = [];
  const client = {
    from(table) {
      calls.push(['from', table]);
      const query = {
        then(resolve) { return Promise.resolve(responses.shift()).then(resolve); },
      };
      for (const method of ['select', 'not', 'order', 'limit', 'or', 'abortSignal']) {
        query[method] = (...args) => { calls.push([method, ...args]); return query; };
      }
      return query;
    },
  };
  return { client, calls };
}

test('public feed requests published, display-only columns and sorts valid notices newest first', async () => {
  const { client, calls } = mockFeed({ data: [
    notice(1, '2026-12-08T05:00:00+00:00'), notice(2, null),
    notice(3, '2026-12-09T05:00:00.123456+00:00'),
  ] });
  const rows = await fetchPublicNotifications(client);
  assert.deepEqual(rows.map(row => row.title), ['Announcement 3', 'Announcement 1']);
  assert.equal(calls[0][1], 'public_notifications');
  assert.deepEqual(calls[1], ['select', 'id,title,body,event_id,event_date,published_at']);
  assert.deepEqual(calls[2], ['not', 'published_at', 'is', null]);
  assert.deepEqual(calls.slice(3, 5), [['order', 'published_at', { ascending: false }], ['order', 'id', { ascending: false }]]);
});

test('public feed paginates a timestamp tie and surfaces Supabase and malformed-response failures', async () => {
  const time = '2026-12-09T05:00:00.123456+00:00';
  const firstPage = Array.from({ length: 100 }, (_, index) => notice(101 - index, time));
  const { client, calls } = mockFeed({ data: firstPage }, { data: [notice(1, time)] });
  assert.equal((await fetchPublicNotifications(client)).length, 101);
  const cursor = calls.find(([method]) => method === 'or')[1];
  assert(cursor.includes(time) && cursor.endsWith(firstPage.at(-1).id + ')'));
  await assert.rejects(fetchPublicNotifications(mockFeed({ error: new Error('offline') }).client), /offline/);
  await assert.rejects(fetchPublicNotifications(mockFeed({ data: null }).client), /Invalid announcement feed/);
});

test('read and clear states persist independently by ID and tolerate corrupt or blocked storage', () => {
  const rows = new Map([
    [HISTORY_ENTRY_PREFIX + 'bad', '{'],
    [HISTORY_STATE_PREFIX + 'bad', 'invalid'],
    ['tirumala_verse_reminders', '{"fixture":{}}'],
    ['tirumala_notifications_enabled', 'true'],
  ]);
  const browser = { localStorage: {
    get length() { return rows.size; },
    key: index => [...rows.keys()][index],
    getItem: key => rows.get(key),
    setItem: (key, value) => rows.set(key, value),
  } };
  const entries = [{ id: 'notice', timestamp: 1 }, { id: 'event', timestamp: 2 }];
  persistHistoryState(browser, ['notice'], 'read');
  persistHistoryState(browser, ['event'], 'hidden');
  persistHistoryState(browser, ['event'], 'read');
  const { states } = readHistoryStorage(browser);
  assert.deepEqual(combineNotificationHistory(entries, states), [{ ...entries[0], unread: false }]);
  assert.deepEqual(readHistoryStorage(browser).entries.size, 0);
  assert.equal(rows.get('tirumala_verse_reminders'), '{"fixture":{}}');
  assert.equal(rows.get('tirumala_notifications_enabled'), 'true');
  const blocked = { get localStorage() { throw new Error('Storage denied'); } };
  assert.doesNotThrow(() => persistHistoryState(blocked, ['notice'], 'read'));
  assert.equal(readHistoryStorage(blocked).states.size, 0);
});

test('event links carry safe parameters, preserve the occurrence, and use IST', () => {
  const path = eventNotificationPath('event&day=bad', '2026-12-09');
  const url = new URL(path, 'https://example.test');
  assert.equal(url.pathname, '/calendar');
  assert.deepEqual(Object.fromEntries(url.searchParams), { event: 'event&day=bad', eventDay: '2026-12-09' });
  assert.equal(eventNotificationPath('fixture', '2026-02-30'), null);
  assert.equal(eventNotificationPath('fixture', '//example.test'), null);
  assert.equal(eventNotificationPath('', '2026-12-09'), null);
  assert.match(formatNotificationTime(Date.parse('2026-12-08T20:00:00Z')), /9 Dec 2026, 1:30 am IST/i);
  const event = { id: 'main', title: 'Event', startDate: '2026-12-09', templeId: 'tirumala-main' };
  assert.equal(findDailyAlertEvent([{ ...event, templeId: 'tiruchanur' }, event], Date.parse('2026-12-09T04:00Z')), event);
});

test('service worker records only new structured event pushes and preserves native delivery and cache', async () => {
  const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
  const handlers = new Map();
  const records = new Map();
  const shown = [];
  const messages = [];
  const deleted = [];
  const historyCache = 'tirumala-push-history-v1';
  vm.runInNewContext(source, {
    URL, Response,
    caches: {
      keys: async () => [historyCache, 'old-cache'],
      delete: async key => deleted.push(key),
      open: async key => {
        assert.equal(key, historyCache);
        return { match: async url => records.get(url), put: async (url, response) => records.set(url, response) };
      },
    },
    self: {
      location: { origin: 'https://example.test' },
      addEventListener: (event, handler) => handlers.set(event, handler),
      registration: { showNotification: async (...args) => shown.push(args) },
      clients: { matchAll: async () => [{ postMessage: message => messages.push(message) }], claim: async () => {} },
    },
  });
  let pending;
  const dispatch = async (event, data) => {
    handlers.get(event)({ data: { json: () => data }, waitUntil: work => { pending = work; } });
    await pending;
  };
  await dispatch('activate');
  assert.deepEqual(deleted, ['old-cache']);
  await dispatch('push', { type: 'admin_custom', title: 'Private push' });
  assert.equal(records.size, 0);
  const event = {
    type: 'event_reminder', title: 'Tirumala Event Reminder', body: 'The event begins soon.',
    event: { id: 'fixture', date: '2026-12-09' },
    url: 'https://example.test/calendar?event=fixture&eventDay=2026-12-09',
  };
  await dispatch('push', event);
  await dispatch('push', event);
  assert.equal(shown.length, 3);
  assert.equal(shown[1][1].data.url, event.url);
  assert.equal(messages.length, 1);
  assert.equal(records.size, 1);
  assert.equal((await [...records.values()][0].json()).eventId, 'fixture');
});
