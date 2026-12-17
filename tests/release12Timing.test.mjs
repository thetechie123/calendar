import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMorningNotificationPayload, evaluateEventNotificationDue,
  getISTNowComponents, morningSchedule, processEventNotifications,
} from '../processEventNotifications.mjs';
import { processPendingAdminNotifications } from '../processAdminNotifications.mjs';
import { runNotificationLanes } from '../supabase/functions/notification-dispatcher/lanes.mjs';
import { getEventStartInstant, getReminderTime, getReminderUnavailableReason } from '../src/utils/eventNotifications.js';

const day = '2027-01-02';
const at = (time, date = day) => Date.parse(date + 'T' + time + '+05:30');
const ist = (time, date) => getISTNowComponents(at(time, date));
const event = (id, fields = {}) => ({
  id, title: id, start_date: day, temple_id: 'tirumala-main', start_time: '13:00:00',
  notification_eligible: true, ...fields,
});

test('personal reminder uses confirmed IST time and the 15 to 20 minute window', () => {
  const timed = event('Procession');
  const start = getEventStartInstant(timed);
  assert.equal(new Date(start).toISOString(), day + 'T07:30:00.000Z');
  assert.equal(getReminderTime(start, at('10:00:00')), at('12:40:00'));
  assert.equal(getReminderTime(start, at('12:43:00')), at('12:43:00'));
  assert.equal(getReminderTime(start, at('12:45:01')), null);
  assert.match(getReminderUnavailableReason(timed, day, at('12:45:01')), /window has passed/);
  assert.match(getReminderUnavailableReason(event('Unknown', { start_time: null }), day, at('10:00:00')), /confirmed/);
  assert.equal(getEventStartInstant({ ...timed, startTime: null }), null);
  assert.equal(getEventStartInstant(event('Legacy', { start_time: '07:00', timing_source: 'default' })), null);
  assert.equal(getEventStartInstant(event('Verified 07:00', { start_time: '07:00', timing_source: 'admin' })), at('07:00:00'));
  assert.equal(getEventStartInstant({ ...timed, end_date: '2027-01-03' }, '2027-01-03'), null);
});

const evening = event('Evening Seva', { start_time: '18:30:00' });
const night = event('Night Seva', { start_time: '23:00:00' });
const unknown = event('Unknown Seva', { start_time: null });
const continuation = event('Festival', { start_date: '2027-01-01', end_date: day });
const cancelled = event('Cancelled Seva', { is_cancelled: true });
const finished = event('Finished Seva', { start_time: '05:00:00', end_time: '06:00:00' });
const blocked = event('Excluded Seva', { notification_eligible: false });

test('morning includes evening, night, unknown and continuing events through a bounded catch-up window', () => {
  const events = [continuation, evening, night, unknown, cancelled, finished, blocked];
  const now = ist('07:07:00');
  const morning = morningSchedule(events, now);
  assert.deepEqual(morning, [continuation, evening, night, unknown]);
  const payload = buildMorningNotificationPayload(morning, now);
  assert.ok(payload.body.includes('Evening Seva (6:30 PM IST)'));
  assert.ok(payload.body.includes('Night Seva (11:00 PM IST)'));
  assert.match(payload.body, /Unknown Seva$/);
  assert.ok(!payload.body.includes('Festival ('));
  assert.match(payload.url, /event=Festival&eventDay=2027-01-02/);
  assert.deepEqual(morningSchedule(events, ist('07:30:00')), []);
  assert.deepEqual(morningSchedule(events, ist('06:59:59')), []);
});

test('upcoming expires on delay and uses the current confirmed start, including across midnight', () => {
  assert.equal(evaluateEventNotificationDue(evening, ist('18:04:00')).isDue, true);
  assert.equal(evaluateEventNotificationDue(evening, ist('18:16:00')).isDue, false);
  assert.equal(evaluateEventNotificationDue(unknown, ist('07:00:00')).isDue, false);
  assert.equal(evaluateEventNotificationDue(cancelled, ist('12:30:00')).isDue, false);
  assert.equal(evaluateEventNotificationDue(continuation, ist('12:30:00')).isDue, false);
  const revised = { ...evening, start_time: '19:30:00' };
  assert.equal(evaluateEventNotificationDue(revised, ist('18:00:00')).isDue, false);
  assert.equal(evaluateEventNotificationDue(revised, ist('19:00:00')).entityId,
    evaluateEventNotificationDue(evening, ist('18:00:00')).entityId);
  assert.equal(evaluateEventNotificationDue(event('Midnight', { start_time: '00:10:00' }),
    ist('23:40:00', '2027-01-01')).isDue, true);
});

test('overlapping scheduler runs use independent claims for morning and upcoming', async () => {
  const claims = new Set();
  const sent = [];
  const jobs = [event('First Seva', { start_time: '07:25:00' }), evening, unknown];
  const chain = { select: () => chain, eq: () => chain, or: () => chain, order: () => chain,
    range: async () => ({ data: jobs }) };
  const client = {
    from: () => chain,
    async rpc(name, params) {
      if (name === 'list_srivari_push_recipients') return { data: [{ id: 'mock-recipient' }] };
      assert.equal(name, 'claim_srivari_push');
      const identity = [params.p_type, params.p_entity, params.p_subscription].join(':');
      if (claims.has(identity)) return { data: false };
      claims.add(identity);
      return { data: true };
    },
  };
  const options = { client, ready: async () => true, send: async (_, __, payload) => {
    sent.push(payload);
    return 'accepted';
  } };
  await Promise.all([1, 2].map(() => processEventNotifications(at('07:00:00'), options)));
  assert.deepEqual(sent.map(p => p.type).sort(), ['event_morning', 'event_reminder']);
  assert.match(sent.find(p => p.type === 'event_reminder').body, /begins soon/);

  // One delayed job may expire while another alert still has useful advance notice.
  claims.clear();
  sent.length = 0;
  jobs[0].start_time = '07:50:00';
  await processEventNotifications(at('07:29:00'), { ...options, clock: () => at('07:30:04') });
  assert.deepEqual(sent.map(p => p.type), ['event_reminder']);
});

test('standalone event worker authenticates both key formats without changing delivery claims', async t => {
  const origin = 'https://event-worker.example.invalid';
  const previousEnv = process.env;
  t.after(() => { process.env = previousEnv; });

  const timed = event('Worker fixture', { start_time: '07:25:00' });
  const sent = [];
  const claims = new Set();
  const paths = [];
  let key;
  let modern;
  let denied = false;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new URL(input instanceof Request ? input.url : input);
    assert.equal(request.origin, origin);
    const headers = new Headers(init.headers);
    assert.equal(headers.get('apikey'), key);
    assert.equal(headers.get('authorization'), modern ? null : 'Bearer ' + key);
    assert.ok(!request.href.includes(key));
    if (modern) assert.equal(init.redirect, 'error');
    paths.push(request.pathname);

    if (request.pathname === '/rest/v1/events') {
      assert.equal(request.searchParams.get('temple_id'), 'eq.tirumala-main');
      assert.equal(request.searchParams.get('notification_eligible'), 'eq.true');
      if (denied) return Response.json({ message: key }, { status: 401 });
      return Response.json([timed, unknown, cancelled]);
    }
    if (request.pathname === '/rest/v1/rpc/list_srivari_push_recipients') {
      return Response.json([{ id: 'fixture-recipient' }]);
    }
    assert.equal(request.pathname, '/rest/v1/rpc/claim_srivari_push');
    const params = JSON.parse(init.body);
    assert.equal(params.p_subscription, 'fixture-recipient');
    const identity = params.p_type + ':' + params.p_entity;
    const accepted = !claims.has(identity);
    claims.add(identity);
    return Response.json(accepted);
  });

  const options = { ready: async () => true, send: async (_, __, payload) => {
    sent.push(payload.type);
    return 'accepted';
  } };
  for (const fixture of ['sb_secret_!TEST-ONLY:srivari-worker!', 'synthetic.legacy.jwt']) {
    key = fixture;
    modern = key.startsWith('sb_secret_');
    process.env = { SUPABASE_URL: origin, SUPABASE_SERVICE_ROLE_KEY: key };
    claims.clear();
    sent.length = 0;
    paths.length = 0;
    const first = await processEventNotifications(at('07:00:00'), options);
    const duplicate = await processEventNotifications(at('07:00:00'), options);
    assert.equal(first.success, true);
    assert.equal(first.accepted, 2);
    assert.equal(duplicate.success, true);
    assert.equal(duplicate.accepted, 0);
    assert.deepEqual(sent, ['event_morning', 'event_reminder']);
    assert.deepEqual([...claims], ['event_morning:' + day, 'event_30min:' + timed.id + '_' + day]);
    assert.equal(paths.filter(path => path === '/rest/v1/events').length, 2);
  }

  // A rejected request can echo input headers. Keep the upstream error out of worker logs.
  const warning = t.mock.method(console, 'error', () => {});
  key = 'sb_secret_!TEST-ONLY:rejected-worker!';
  modern = true;
  process.env = { SUPABASE_URL: origin, SUPABASE_SERVICE_ROLE_KEY: key };
  denied = true;
  const failure = await processEventNotifications(at('07:00:00'), options);
  assert.deepEqual(failure, { success: false });
  assert.deepEqual(warning.mock.calls.map(call => call.arguments), [['Could not read Srivari events.']]);
});

test('administrator dispatch completes despite another lane and Telegram being unavailable', async () => {
  const completed = [];
  let advanced = false;
  const chain = { select: () => chain, or: () => chain, order: () => chain,
    limit: async () => ({ data: [{ id: 'custom', announcement_id: 'announcement' }] }) };
  const supabase = { from: () => chain, async rpc(name, params) {
    if (name === 'begin_announcement_dispatch') return { data: { id: 'announcement', title: 'Temple update', body: 'Visit the information desk.' } };
    assert.equal(name, 'advance_announcement_dispatch');
    if (advanced) {
      completed.push(params.p_outcome);
      return { data: null };
    }
    advanced = true;
    return { data: { id: 'mock-recipient' } };
  } };
  const result = await runNotificationLanes({
    personal: async () => { throw new Error('Simulated queue failure'); },
    srivari: async () => ({ success: true }),
    administrator: () => processPendingAdminNotifications({
      supabase, ready: async () => true, send: async () => 'accepted',
    }),
  });
  assert.deepEqual(completed, ['accepted']);
  assert.equal(result.ok, false);
  assert.equal(result.lanes.administrator.ok, true);
  assert.equal(result.lanes.srivari.ok, true);
});
