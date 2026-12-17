import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import vm from 'node:vm';
import { buildEventNotificationPayload } from '../processEventNotifications.mjs';
import { processDueReminders } from '../processPersonalReminders.mjs';
import { announcementPushPath } from '../src/utils/announcementLinks.js';
import { eventNotificationPath, findDailyAlertEvent, formatNotificationTime } from '../src/utils/eventNotifications.js';
import { canUseEnglishAnnouncementCopy, getNotificationEventTitle } from '../src/utils/notificationCopy.js';
import { claimFirstNotificationPrompt, needsNotificationHomeScreenApp } from '../src/utils/notificationPermission.js';
import { STORAGE_KEYS } from '../src/config/storageKeys.js';
import { fetchPublicNotifications } from '../src/utils/publicNotifications.js';
import { savePushSubscription } from '../src/utils/ownedPushSubscription.js';
import {
  combineNotificationHistory, HISTORY_ENTRY_PREFIX, HISTORY_STATE_PREFIX, persistHistoryState, readHistoryStorage,
} from '../src/utils/notificationHistory.js';

const notice = (n, time) => ({
  id: '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  title: 'Announcement ' + n, body: 'Details', published_at: time,
});

test('automatic permission is claimed only by a trusted, eligible click and is remembered across pages and tabs', () => {
  const rows = new Map();
  const storage = { getItem: key => rows.get(key) ?? null, setItem: (key, value) => rows.set(key, value) };
  const browser = () => ({ Notification: { permission: 'default' }, localStorage: storage,
    navigator: { userActivation: { isActive: true } } });
  const click = { isTrusted: true, composedPath: () => [] };
  const tab = browser();
  assert.equal(claimFirstNotificationPrompt(tab, { ...click, isTrusted: false }), false);
  tab.navigator.userActivation.isActive = false;
  assert.equal(claimFirstNotificationPrompt(tab, click), false);
  tab.navigator.userActivation.isActive = true;
  for (const permission of ['denied', 'granted']) {
    tab.Notification.permission = permission;
    assert.equal(claimFirstNotificationPrompt(tab, click), false);
  }
  tab.Notification.permission = 'default';
  rows.set(STORAGE_KEYS.NOTIFICATIONS, 'false');
  assert.equal(claimFirstNotificationPrompt(tab, click), false);
  rows.delete(STORAGE_KEYS.NOTIFICATIONS);
  const newTabLink = { matches: selector => selector === 'a[href]', hasAttribute: () => false, target: '_blank' };
  const nativeSelect = { matches: selector => selector.includes('select') };
  assert.equal(claimFirstNotificationPrompt(tab, { ...click, composedPath: () => [newTabLink] }), false);
  assert.equal(claimFirstNotificationPrompt(tab, { ...click, composedPath: () => [nativeSelect] }), false);
  assert.equal(claimFirstNotificationPrompt(tab, click), true);
  assert.equal(claimFirstNotificationPrompt(tab, click), false);
  assert.equal(claimFirstNotificationPrompt(browser(), click), false);
  assert.equal(rows.get(STORAGE_KEYS.NOTIFICATION_PERMISSION_ATTEMPTED), 'true');

  const noStorage = browser();
  Object.defineProperty(noStorage, 'localStorage', { get() { throw new Error('Storage blocked'); } });
  assert.equal(claimFirstNotificationPrompt(noStorage, click), true);
  assert.equal(claimFirstNotificationPrompt(noStorage, click), false);
});

test('iOS browser tabs require the Home Screen app, including iPad with a desktop user agent', () => {
  const device = (navigator, matches = false) => ({ navigator, matchMedia: () => ({ matches }) });
  assert(needsNotificationHomeScreenApp(device({ userAgent: 'iPhone' })));
  assert(needsNotificationHomeScreenApp(device({ userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 5 })));
  assert(!needsNotificationHomeScreenApp(device({ userAgent: 'iPhone', standalone: true })));
  assert(!needsNotificationHomeScreenApp(device({ userAgent: 'iPad' }, true)));
  assert(!needsNotificationHomeScreenApp(device({ userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 0 })));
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

test('announcement links prefer their related event and carry a safe History fallback', () => {
  const id = '00000000-0000-4000-8000-000000000011';
  assert.equal(announcementPushPath({ id }), '/calendar?announcement=' + id);
  assert.equal(announcementPushPath({ id, event_id: 'a&b', event_date: '2026-12-09' }),
    '/calendar?event=a%26b&eventDay=2026-12-09&announcement=' + id);
  assert.equal(announcementPushPath({ id: '//example.test' }), '/calendar');
});

test('notification copy uses the English event title and a generic fallback for missing or non-Latin titles', () => {
  assert.equal(getNotificationEventTitle({ title: 'Garuda Sēva', titleTe: 'గరుడ సేవ' }), 'Garuda Sēva');
  assert.equal(getNotificationEventTitle({ title: 'గరుడ సేవ', titleTe: 'గరుడ సేవ' }), 'Calendar event');
  assert.equal(getNotificationEventTitle({ title: 'Garuda Seva (గరుడ సేవ)' }), 'Calendar event');
  assert.equal(getNotificationEventTitle({ title_te: 'గరుడ సేవ' }), 'Calendar event');
  assert.equal(canUseEnglishAnnouncementCopy('Pilgrims’ desk — ₹50.\nFrom 9 am.'), true);
  assert.equal(canUseEnglishAnnouncementCopy('Garuda Seva గరుడ సేవ'), false);
  assert.equal(canUseEnglishAnnouncementCopy('Pilgrim desk \u202E'), false);
  assert.equal(canUseEnglishAnnouncementCopy('123…'), false);
  // The character guard is not a language detector.
  assert.equal(canUseEnglishAnnouncementCopy('Hola peregrinos'), true);
});

test('automatic worker payload uses the English source title regardless of the Telugu event title', () => {
  const event = { id: 'fixture', start_date: '2026-12-09', title_te: 'గరుడ సేవ' };
  const timed = buildEventNotificationPayload({ ...event, title: 'Garuda Seva', start_time: '18:30:00' });
  assert.equal(timed.title, '🛕 Tirumala Event Reminder');
  assert.equal(timed.body, '"Garuda Seva" begins soon at 6:30 PM IST.');
  assert.equal(timed.url, 'https://thetirumalaverse.in/calendar?event=fixture&eventDay=2026-12-09');
  const untimed = buildEventNotificationPayload(event);
  assert.equal(untimed.body, 'Calendar event');
});

test('legacy admin CLI skips managed jobs and checks copy before looking up recipients', async () => {
  const fixture = `
    import assert from 'node:assert/strict';
    import { createECDH } from 'node:crypto';
    const keys = createECDH('prime256v1');
    keys.setPrivateKey(Buffer.alloc(32, 1));
    process.env.VAPID_PRIVATE_KEY = keys.getPrivateKey().toString('base64url');
    process.env.VITE_VAPID_PUBLIC_KEY = keys.getPublicKey().toString('base64url');
    process.env.VAPID_SUBJECT = 'mailto:fixture@example.invalid';
    process.env.VITE_SUPABASE_URL = 'https://outbox-fixture.invalid';
    const key = process.argv[2];
    const modern = key.startsWith('sb_secret_');
    process.env.SUPABASE_SERVICE_ROLE_KEY = key;
    const calls = [];
    globalThis.fetch = async (input, init) => {
      const url = new URL(input);
      assert.equal(url.origin, 'https://outbox-fixture.invalid');
      const headers = new Headers(init.headers);
      assert.equal(headers.get('apikey'), key);
      assert.equal(headers.get('authorization'), modern ? null : 'Bearer ' + key);
      assert.equal(init.redirect, 'error');
      const payload = init.body ? JSON.parse(init.body) : null;
      let result;
      if (url.pathname === '/rest/v1/admin_custom_notifications' && init.method === 'GET') {
        assert.equal(url.searchParams.get('announcement_id'), 'is.null');
        result = [
          { id: 'managed', announcement_id: 'managed-announcement' },
          { id: 'ineligible', title: 'Mixed గరుడ సేవ', body: 'Announcement' },
          { id: 'eligible', title: 'Pilgrim assistance', body: 'Visit the information desk.' },
        ];
      } else if (url.pathname === '/rest/v1/rpc/claim_admin_notification') {
        calls.push(['claim', payload.p_notification_id]);
        result = true;
      } else if (url.pathname === '/rest/v1/push_subscriptions') {
        calls.push(['read subscriptions']);
        result = [];
      } else if (url.pathname === '/rest/v1/admin_custom_notifications' && init.method === 'PATCH') {
        calls.push(['update', url.searchParams.get('id'), payload.status]);
        return new Response(null, { status: 204 });
      } else {
        assert.fail('Unexpected worker request: ' + url.pathname);
      }
      return Response.json(result);
    };
    process.on('exit', () => {
      assert.deepEqual(calls, [
        ['claim', 'ineligible'], ['update', 'eq.ineligible', 'failed'],
        ['claim', 'eligible'], ['read subscriptions'], ['update', 'eq.eligible', 'completed'],
      ]);
    });
  `;
  const args = [
    '--import=data:text/javascript;base64,' + Buffer.from(fixture).toString('base64'),
    fileURLToPath(new URL('../processAdminNotifications.mjs', import.meta.url)),
  ];
  for (const key of ['synthetic.legacy.jwt', 'sb_secret_!TEST-ONLY:admin-worker!']) {
    await promisify(execFile)(process.execPath, [...args, key], { timeout: 10_000 });
  }
});

test('legacy admin can read an older schema but never broadens a claim or retries an authentication failure', async t => {
  const { createEventWorkerClient } = await import('../eventWorkerSupabase.mjs');
  const { processPendingAdminNotifications } = await import('../processAdminNotifications.mjs');
  const key = 'sb_secret_!TEST-ONLY:admin-schema!';
  const client = createEventWorkerClient('https://outbox-fixture.invalid', key);
  let scenario = 'before-migration';
  const calls = [];
  t.mock.method(console, 'log', () => {});
  const errors = t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    assert.equal(url.origin, 'https://outbox-fixture.invalid');
    assert.equal(headers.get('apikey'), key);
    assert.equal(headers.get('authorization'), null);
    assert.equal(init.redirect, 'error');
    if (url.pathname.endsWith('/admin_custom_notifications')) {
      assert.equal(init.method, 'GET');
      assert.equal(url.searchParams.get('status'), 'eq.pending');
      const filter = url.searchParams.get('announcement_id');
      calls.push(filter);
      if (!filter) return Response.json([{ id: 'possible-race', title: 'Update', body: 'Details' }]);
      if (scenario === 'before-migration') {
        return Response.json({ code: '42703', message: 'column announcement_id does not exist' }, { status: 400 });
      }
      return Response.json({ code: 'PGRST301', message: key }, { status: 401 });
    }
    assert.equal(url.pathname, '/rest/v1/rpc/claim_admin_notification');
    assert.equal(JSON.parse(init.body).p_notification_id, 'possible-race');
    calls.push('legacy claim');
    return Response.json(false);
  });
  const opts = { supabase: client, legacyOnly: true, ready: async () => true, dispatch: () => assert.fail('No send after refused claim') };
  assert.equal(await processPendingAdminNotifications(opts), true);
  assert.deepEqual(calls, ['is.null', null, 'legacy claim']);
  calls.length = 0;
  scenario = 'denied';
  assert.equal(await processPendingAdminNotifications(opts), false);
  assert.deepEqual(calls, ['is.null']);
  assert.ok(errors.mock.calls.every(call => !JSON.stringify(call.arguments).includes(key)));
});

test('managed worker skips legacy jobs and reports refusal and uncertain outcomes separately', async () => {
  const fixture = `
    import assert from 'node:assert/strict';
    import { createECDH } from 'node:crypto';
    import { createRequire } from 'node:module';
    import { pathToFileURL } from 'node:url';
    const keys = createECDH('prime256v1');
    keys.setPrivateKey(Buffer.alloc(32, 1));
    process.env.VAPID_PRIVATE_KEY = keys.getPrivateKey().toString('base64url');
    process.env.VITE_VAPID_PUBLIC_KEY = keys.getPublicKey().toString('base64url');
    process.env.VAPID_SUBJECT = 'mailto:fixture@example.invalid';
    process.env.VITE_SUPABASE_URL = 'https://outbox-fixture.invalid';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture-service-key';
    const announcementId = '00000000-0000-4000-8000-000000000011';
    const subs = ['accepted', 'limited', 'lost']
      .map(id => ({ id, endpoint: 'https://fcm.googleapis.com/fcm/send/' + id,
        p256dh: process.env.VITE_VAPID_PUBLIC_KEY, auth: Buffer.alloc(16).toString('base64url') }));
    const sends = [];
    const outcomes = [];
    const webPush = createRequire(process.cwd() + '/package.json')('web-push');
    webPush.sendNotification = async (subscription, body) => {
      const id = subscription.endpoint.split('/').at(-1);
      sends.push(id);
      assert.equal(JSON.parse(body).type, 'admin_announcement');
      assert.equal(JSON.parse(body).url, 'https://thetirumalaverse.in/calendar?announcement=' + announcementId);
      if (id === 'limited') throw Object.assign(new Error('Provider limit'), { statusCode: 429 });
      if (id === 'lost') throw new Error('Mock timeout');
    };
    let lease;
    globalThis.fetch = async (input, init) => {
      const url = new URL(input);
      assert.equal(url.origin, 'https://outbox-fixture.invalid');
      const payload = init.body ? JSON.parse(init.body) : null;
      if (url.pathname.endsWith('/admin_custom_notifications')) {
        assert.equal(url.searchParams.get('announcement_id'), 'not.is.null');
        return Response.json([{ id: 'legacy', announcement_id: null }, { id: 'job', announcement_id: announcementId }]);
      }
      if (url.pathname.endsWith('/begin_announcement_dispatch')) {
        lease = payload.p_token;
        return Response.json({ id: announcementId, title: 'Tirumala update', body: 'Visit the information desk.' });
      }
      if (url.pathname.endsWith('/advance_announcement_dispatch')) {
        assert.equal(payload.p_token, lease);
        if (payload.p_subscription_id) outcomes.push([payload.p_subscription_id, payload.p_outcome]);
        return Response.json(subs.shift() ?? null);
      }
      if (url.pathname.endsWith('/push_subscriptions') && init.method === 'PATCH') return new Response(null, { status: 204 });
      assert.fail('Unexpected request: ' + url.pathname);
    };
    const { createClient } = createRequire(process.cwd() + '/package.json')('@supabase/supabase-js');
    const { processPendingAdminNotifications } = await import(pathToFileURL(process.cwd() + '/processAdminNotifications.mjs').href);
    const supabase = createClient(process.env.VITE_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    assert.equal((await processPendingAdminNotifications({ supabase, managedOnly: true })).success, true);
    assert.deepEqual(sends, ['accepted', 'limited', 'lost']);
    assert.deepEqual(outcomes, [['accepted', 'accepted'], ['limited', 'retryable'], ['lost', 'unknown']]);
  `;
  await promisify(execFile)(process.execPath, [
    '--import=data:text/javascript;base64,' + Buffer.from(fixture).toString('base64'),
    '--eval', '',
  ], { timeout: 10_000 });
});

test('scheduler CLI reports an unavailable database instead of a successful exit', async () => {
  const fixture = `
    import assert from 'node:assert/strict';
    process.env.VITE_SUPABASE_URL = 'https://scheduler-fixture.invalid';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture-service-key';
    let requests = 0;
    globalThis.fetch = async input => {
      assert.equal(new URL(input).origin, 'https://scheduler-fixture.invalid');
      requests++;
      return Response.json({ message: 'Synthetic database outage' }, { status: 503 });
    };
    process.on('exit', () => assert(requests > 0));
  `;
  for (const filename of ['processLegacyEventNotifications.mjs', 'processAdminNotifications.mjs']) {
    await assert.rejects(promisify(execFile)(process.execPath, [
      '--import=data:text/javascript;base64,' + Buffer.from(fixture).toString('base64'),
      fileURLToPath(new URL('../' + filename, import.meta.url)),
    ], { timeout: 15_000 }), error => error.code === 1
      && /Failed to fetch legacy events|Failed to fetch pending notifications/.test(error.stderr)
      && !error.stderr.includes('Synthetic database outage'));
  }
});

test('a missing VAPID key leaves administrator jobs queued and fails the worker run', async () => {
  const fixture = `
    import assert from 'node:assert/strict';
    process.env.VITE_SUPABASE_URL = 'https://scheduler-fixture.invalid';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture-service-key';
    for (const key of ['VAPID_PRIVATE_KEY', 'VAPID_PUBLIC_KEY', 'VITE_VAPID_PUBLIC_KEY']) delete process.env[key];
    globalThis.fetch = async (input, init) => {
      const url = new URL(input);
      assert.equal(url.origin, 'https://scheduler-fixture.invalid');
      assert.equal(url.pathname, '/rest/v1/admin_custom_notifications');
      assert.equal(init.method, 'GET');
      return Response.json([{ id: 'job' }]);
    };
  `;
  await assert.rejects(promisify(execFile)(process.execPath, [
    '--import=data:text/javascript;base64,' + Buffer.from(fixture).toString('base64'),
    fileURLToPath(new URL('../processAdminNotifications.mjs', import.meta.url)),
  ], { timeout: 10_000 }), error => error.code === 1 && error.stderr.includes('Outbox remains queued'));
});

const eventPush = {
  type: 'event_reminder', title: 'Tirumala Event Reminder | తిరుమల', body: 'The event begins soon.',
  event: { id: 'fixture', date: '2026-12-09' },
  url: 'https://example.test/calendar?event=fixture&eventDay=2026-12-09',
};

async function mockServiceWorker({ display, beforeSave, closedSite = false, origin = 'https://example.test' } = {}) {
  const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
  const handlers = new Map();
  const records = new Map();
  const shown = [];
  const messages = [];
  const deleted = [];
  const writes = [];
  const opened = [];
  const historyCache = 'tirumala-push-history-v1';
  const clients = {
    matchAll: async () => closedSite ? [] : [{ postMessage: message => messages.push(message) }],
    claim: async () => {},
    openWindow: async url => opened.push(url),
  };
  vm.runInNewContext(source, {
    URL, Response, clients,
    caches: {
      keys: async () => [historyCache, 'old-cache'],
      delete: async key => deleted.push(key),
      open: async key => {
        assert.equal(key, historyCache);
        return {
          match: async url => records.get(url),
          put: async (url, response) => {
            writes.push(url);
            await beforeSave?.();
            records.set(url, response);
          },
        };
      },
    },
    self: {
      location: { origin },
      addEventListener: (event, handler) => handlers.set(event, handler),
      registration: { showNotification: async (...args) => {
        await display?.();
        shown.push(args);
      } },
      clients,
    },
  });
  const dispatch = async (event, data) => {
    let pending;
    handlers.get(event)({
      data: { json: () => data },
      notification: { data, close() {} },
      waitUntil: work => { pending = work; },
    });
    await pending;
  };
  return { dispatch, deleted, shown, records, messages, writes, opened };
}

test('a push announcement displays with the site closed and opens the intended destination', async () => {
  const { dispatch, shown, records, opened, messages } = await mockServiceWorker({ closedSite: true });
  const id = '00000000-0000-4000-8000-000000000011';
  const payload = { type: 'admin_announcement', announcement: { id }, title: 'Temple update',
    body: 'Visit the information desk.', tag: 'announcement-' + id, url: 'https://thetirumalaverse.in/calendar?announcement=' + id };
  await dispatch('push', payload);
  await dispatch('notificationclick', shown[0][1].data);
  assert.deepEqual(opened, [payload.url]);
  assert.equal(shown[0][1].renotify, false);
  assert.equal(messages.length, 0);
  assert.equal((await [...records.values()][0].json()).id, 'announcement:' + id);
});

const reminderJob = {
  id: notice(31).id, eventId: 'pilgrim-procession', eventDate: '2026-12-21',
  title: 'Temple procession', expiresAt: new Date(Date.now() + 90_000).toISOString(),
  subscription: { endpoint: 'https://push.example.test/synthetic', p256dh: 'fixture', auth: 'fixture' },
};

function reminderQueue(claims, jobs) {
  const outcomes = [];
  const client = {
    async rpc(name, params) {
      if (name === 'claim_due_event_reminders') return { data: claims };
      if (name === 'begin_event_reminder_send') return jobs.get(params.p_id);
      assert.equal(name, 'finish_event_reminder_send');
      outcomes.push(params);
      return { data: true };
    },
  };
  return { client, outcomes };
}

test('an owned reminder reaches a closed-site service worker through a mocked provider', async () => {
  const worker = await mockServiceWorker({ closedSite: true });
  const job = { ...reminderJob, titleTe: 'తిరుమల ఊరేగింపు' };
  const claim = { id: job.id, token: 'fixture-claim' };
  const { client, outcomes } = reminderQueue([claim], new Map([[job.id, { data: job }]]));
  const payloads = [];
  const result = await processDueReminders({ client, siteOrigin: 'https://example.test',
    send: async (_, subscriber, payload, ttl) => {
      assert.equal(subscriber, job.subscription);
      assert(ttl > 0 && ttl <= 90);
      assert.equal(payload.body, job.title);
      assert(!JSON.stringify(payload).includes('p256dh'));
      payloads.push(payload);
      // Simulate provider acceptance before the browser has displayed anything.
      return 'accepted';
    },
  });
  assert.deepEqual(result, { claimed: 1, errors: 0,
    outcomes: { accepted: 1, failed: 0, expired: 0, unknown: 0, retryable: 0 } });
  assert.deepEqual(outcomes, [{ p_id: claim.id, p_token: claim.token, p_outcome: 'accepted' }]);
  assert.equal(worker.records.size, 0);
  const [payload] = payloads;
  await Promise.all([worker.dispatch('push', payload), worker.dispatch('push', payload)]);
  assert.equal(worker.records.size, 1);
  assert.equal(worker.writes.length, 1);
  assert.equal(worker.messages.length, 0);
  const [, display] = worker.shown[0];
  assert.equal(display.tag, `reminder:${job.id}`);
  assert.equal(display.renotify, false);
  await worker.dispatch('notificationclick', display.data);
  assert.deepEqual(worker.opened, ['https://example.test/calendar?event=pilgrim-procession&eventDay=2026-12-21']);
  const entry = await [...worker.records.values()][0].json();
  assert.equal(entry.id, `reminder:${job.id}`);
  assert.equal(entry.kind, 'personal');
  assert.equal(entry.title, job.title);
  assert.equal(entry.eventDate, job.eventDate);
  const rejected = await mockServiceWorker({ display: () => { throw new Error('native display rejected'); } });
  await assert.rejects(rejected.dispatch('push', payload));
  assert.equal(rejected.records.size, 0);
});

test('notification clicks keep local personal reminders on the staging origin and reject other HTTP destinations', async () => {
  const origin = 'http://127.0.0.1:4173';
  const worker = await mockServiceWorker({ origin, closedSite: true });
  await worker.dispatch('push', {
    type: 'personal_reminder', reminderId: reminderJob.id, body: reminderJob.title,
    event: { id: reminderJob.eventId, date: reminderJob.eventDate },
  });
  await worker.dispatch('notificationclick', worker.shown[0][1].data);
  await worker.dispatch('notificationclick', { type: 'personal_reminder', url: 'http://example.com/' });
  assert.deepEqual(worker.opened, [
    origin + '/calendar?event=pilgrim-procession&eventDay=2026-12-21',
    origin + '/',
  ]);
});

test('reminder dispatcher isolates jobs and preserves late, failed, retryable and uncertain outcomes', async () => {
  const cases = [
    ['cancelled', { data: null }], ['missing', { error: 'fixture outage' }],
    ['late', { data: { expiresAt: '2020-01-01' } }],
    ...['retryable', 'failed', 'unknown', 'expired'].map(status => [status, { data: reminderJob }]),
  ];
  const { client, outcomes } = reminderQueue(cases.map(([id]) => ({ id, token: id })), new Map(cases));
  const sends = ['retryable', 'failed', 'unknown', 'expired'];
  let count = 0;
  const result = await processDueReminders({ client, siteOrigin: 'https://example.test', send: async () => {
    const outcome = sends[count++];
    if (outcome === 'unknown') throw new Error('fixture connection reset');
    return outcome;
  } });
  assert.equal(count, 4);
  assert.deepEqual(result, { claimed: 7, errors: 1,
    outcomes: { accepted: 0, failed: 1, expired: 2, unknown: 1, retryable: 1 } });
  assert.deepEqual(Object.fromEntries(outcomes.map(row => [row.p_id, row.p_outcome])), {
    late: 'expired', retryable: 'retryable', failed: 'failed', unknown: 'unknown', expired: 'expired',
  });
});

test('deadline after a personal reminder claim records a retry only when transport has not started', async () => {
  const key = { id: 'deadline', token: 'deadline' };
  const { client, outcomes } = reminderQueue([key], new Map([[key.id, { data: reminderJob }]]));
  const controller = new AbortController();
  const result = await processDueReminders({
    client: { rpc: async (name, params) => {
      const response = await client.rpc(name, params);
      if (name === 'begin_event_reminder_send') controller.abort();
      return response;
    } },
    signal: controller.signal,
    siteOrigin: 'https://example.test',
    send: async () => assert.fail('transport started after deadline'),
  });
  assert.equal(result.reason, 'deadline');
  assert.equal(result.outcomes.retryable, 1);
  assert.deepEqual(outcomes, [{ p_id: key.id, p_token: key.token, p_outcome: 'retryable' }]);
});

test('renewing a missing browser endpoint retires the verified old subscription before registering the replacement', async () => {
  const old = 'https://fcm.googleapis.com/fcm/send/old-fixture';
  const replacement = 'https://fcm.googleapis.com/fcm/send/replacement-fixture';
  const tokens = new Map([[old, 'old-device-owner']]);
  const called = [];
  const subscription = { toJSON: () => ({ endpoint: replacement, keys: { p256dh: 'synthetic', auth: 'synthetic' } }) };
  const owners = { list: () => [...tokens.keys()], get: endpoint => tokens.get(endpoint),
    forget: endpoint => tokens.delete(endpoint), getOrCreate: () => 'replacement-owner' };
  await savePushSubscription({ owners, temples: ['tirumala-main'], manager: {
    getSubscription: async () => null, subscribe: async () => subscription,
  }, client: { async rpc(method, input) {
    called.push(method);
    if (method === 'get_owned_push_subscription') {
      assert.equal(input.p_endpoint, old);
      assert.equal(input.p_owner_token, 'old-device-owner');
      return { data: { active: true, revision: 7 } };
    }
    if (method === 'change_owned_push_subscription') {
      assert.equal(input.p_subscribed_temples, null);
      assert.equal(input.p_expected_revision, 7);
      return { data: true };
    }
    assert.equal(input.p_endpoint, replacement);
    return { data: { active: true, temples: ['tirumala-main'] } };
  } } });
  assert.deepEqual(called, ['get_owned_push_subscription', 'change_owned_push_subscription', 'register_owned_push_subscription']);
  assert.equal(tokens.has(old), false);
});

test('service worker records only new structured event pushes and preserves native delivery and cache', async () => {
  const { dispatch, deleted, shown, records, messages } = await mockServiceWorker();
  await dispatch('activate');
  assert.deepEqual(deleted, ['old-cache']);
  await dispatch('push', { type: 'admin_custom', title: 'Private push' });
  assert.equal(records.size, 0);
  await dispatch('push', eventPush);
  await dispatch('push', eventPush);
  assert.equal(shown.length, 3);
  assert.equal(shown[1][0], '🛕 Tirumala Event Reminder');
  assert.equal(shown[1][1].data.url, eventPush.url);
  assert.equal(messages.length, 1);
  assert.equal(records.size, 1);
  assert.equal((await [...records.values()][0].json()).eventId, 'fixture');
});

test('service worker waits for display and a rejected display leaves no history', async () => {
  const native = Promise.withResolvers();
  const { dispatch, records, messages, writes } = await mockServiceWorker({ display: () => native.promise });
  const work = dispatch('push', eventPush);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.length, 0);
  native.reject(new Error('Display failed'));
  await assert.rejects(work, /Display failed/);
  assert.equal(records.size, 0);
  assert.equal(messages.length, 0);
});

test('history persistence failure leaves native display intact and a later push can record it', async () => {
  let rejectWrite = true;
  const { dispatch, records, shown, messages } = await mockServiceWorker({
    beforeSave: () => { if (rejectWrite) throw new Error('Cache unavailable'); },
  });
  await dispatch('push', eventPush);
  assert.equal(shown.length, 1);
  assert.equal(records.size, 0);
  assert.equal(messages.length, 0);
  rejectWrite = false;
  await dispatch('push', eventPush);
  assert.equal(shown.length, 2);
  assert.equal(records.size, 1);
  assert.equal(messages.length, 1);
});

test('concurrent duplicate pushes perform one history write and one history update', async () => {
  const save = Promise.withResolvers();
  const { dispatch, records, messages, writes } = await mockServiceWorker({ beforeSave: () => save.promise });
  const first = dispatch('push', eventPush);
  const duplicate = dispatch('push', eventPush);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.length, 1);
  save.resolve();
  await Promise.all([first, duplicate]);
  assert.equal(records.size, 1);
  assert.equal(messages.length, 1);
});
