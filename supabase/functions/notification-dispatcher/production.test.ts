import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import webPush from 'web-push';
import { productionHandler } from './production.ts';

const origin = 'https://test-only.supabase.co';
const secret = 'a'.repeat(64);
const activation = 'b'.repeat(64);
const instant = Date.parse('2027-01-01T10:00:00.000Z');
const signedPath = '/functions/v1/notification-dispatcher';
const sign = (token: string, at: string, project = origin) =>
  createHmac('sha256', token).update(project + '\n' + signedPath + '\n' + at).digest('hex');
const request = (token = secret, at = instant, method = 'POST', signedAt = new Date(at).toISOString(), project = origin) =>
  new Request('https://test.invalid' + signedPath, {
  method, headers: {
    'x-notification-cron-signature': sign(token, signedAt, project), 'x-notification-scheduled-at': new Date(at).toISOString(),
    authorization: 'Bearer untrusted-from-request',
  },
});
function environment(overrides: Record<string,string> = {}) {
  const vapid = webPush.generateVAPIDKeys();
  const values: Record<string,string> = {
    NOTIFICATION_DISPATCH_PROFILE: 'production', NOTIFICATION_CRON_SECRET: secret,
    NOTIFICATION_ACTIVATION_TOKEN: activation, NOTIFICATION_PRODUCTION_PROJECT_URL: origin, SUPABASE_URL: origin,
    NOTIFICATION_SITE_ORIGIN: 'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-key',
    VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: 'mailto:test@example.invalid',
    ...overrides,
  };
  return (name: string) => values[name];
}

Deno.test('cron auth rejects invalid, stale and future requests before I/O', async () => {
  const unavailable: typeof fetch = async () => assert.fail('unauthorized I/O');
  const handler = productionHandler(environment(), { now: () => instant, databaseFetch: unavailable, providerFetch: unavailable });
  assert.equal((await handler(request('f'.repeat(64)))).status, 401);
  assert.equal((await handler(request(secret, instant-180_000))).status, 409);
  assert.equal((await handler(request(secret, instant+60_000))).status, 409);
  assert.equal((await handler(request(secret, instant, 'POST', new Date(instant - 60_000).toISOString()))).status, 401);
  assert.equal((await handler(request(secret, instant, 'POST', new Date(instant).toISOString(), 'https://wrong.supabase.co'))).status, 401);
  assert.equal((await handler(request(secret, instant, 'GET'))).status, 405);
  assert.equal((await handler(new Request('https://example.invalid', { method: 'POST', headers: {
    'x-notification-cron-secret': secret,
  }}))).status, 401);
});

Deno.test('missing, malformed and repeated cron headers fail before database or provider I/O', async () => {
  const noFetch: typeof fetch = async () => assert.fail('unauthorized I/O');
  const handler = productionHandler(environment(), { now: () => instant, databaseFetch: noFetch, providerFetch: noFetch });
  const signature = 'x-notification-cron-signature';
  const timestamp = 'x-notification-scheduled-at';
  for (const [header, value] of [
    [signature, null], [signature, '0'.repeat(63)], [signature, 'g'.repeat(64)],
    [signature, sign(secret, new Date(instant).toISOString()) + ', ' + '0'.repeat(64)],
    [timestamp, null], [timestamp, '2027-02-30T10:00:00.000Z'],
    [timestamp, '2027-01-01T10:00:01.000Z'], [timestamp, '2027-01-01T10:00:00Z'],
    [timestamp, '2027-01-01T10:00:00.000Z, 2027-01-01T10:01:00.000Z'],
  ] as const) {
    const incoming = request();
    if (value === null) incoming.headers.delete(header);
    else incoming.headers.set(header, value);
    assert.equal((await handler(incoming)).status, 401, header);
  }
});

Deno.test('wrong environment, project mismatch, disabled database or reused secret blocks dispatch', async () => {
  const noFetch: typeof fetch = async () => assert.fail('unexpected provider request');
  const rejected: Record<string, string>[] = [
    { NOTIFICATION_DISPATCH_PROFILE: 'staging-mock' },
    { SUPABASE_URL: 'https://wrong.supabase.co' },
    { NOTIFICATION_ACTIVATION_TOKEN: secret },
    { VAPID_PRIVATE_KEY: webPush.generateVAPIDKeys().privateKey },
    { SUPABASE_SECRET_KEYS: '{"notification-dispatcher":"sb_publishable_fixture"}' },
  ];
  for (const overrides of rejected) {
    assert.equal((await productionHandler(environment(overrides), {
      now: () => instant, databaseFetch: noFetch, providerFetch: noFetch,
    })(request())).status, 503);
  }
  let checks = 0;
  const handler = productionHandler(environment(), {
    now: () => instant, providerFetch: noFetch, databaseFetch: async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      assert.equal(url.origin, origin);
      assert.equal(url.pathname, '/rest/v1/rpc/authorize_notification_dispatcher');
      assert.equal(headers.get('authorization'), 'Bearer synthetic-service-key');
      assert.equal(headers.get('content-profile'), 'public');
      assert.deepEqual(JSON.parse(String(init?.body)), { p_origin: origin, p_token: activation, p_tick: new Date(instant).toISOString() });
      checks++;
      return Response.json('inactive');
    },
  });
  assert.equal((await handler(request())).status, 503);
  assert.equal(checks, 1);
});

Deno.test('a named server key goes only to the pinned Data API as an API key', async () => {
  const chosen = 'sb_secret_synthetic';
  let checks = 0;
  const handler = productionHandler(environment({ SUPABASE_SECRET_KEYS: JSON.stringify({ 'notification-dispatcher': chosen }) }), {
    now: () => instant,
    databaseFetch: async (input, init) => {
      assert.equal(new URL(String(input)).origin, origin);
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('apikey'), chosen);
      assert.equal(headers.has('authorization'), false);
      assert.equal(init?.redirect, 'error');
      checks++;
      return Response.json(false);
    },
    providerFetch: async () => assert.fail('unexpected provider request'),
  });
  assert.equal((await handler(request())).status, 503);
  assert.equal(checks, 1);
});

Deno.test('production uses unscoped bounded queues, isolates faults, and encrypts a delivery to an intercepted provider', async () => {
  const pushKey = webPush.generateVAPIDKeys().publicKey;
  const subscriber = { id: 'sub', endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic-only', p256dh: pushKey,
    auth: 'AAAAAAAAAAAAAAAAAAAAAA' };
  const visited = new Set<string>();
  let providerCalls = 0;
  let eventCalls = 0;
  const handler = productionHandler(environment(), {
    now: () => instant,
    providerFetch: async (input, init) => {
      providerCalls++;
      assert.equal(input, subscriber.endpoint);
      assert.equal(init?.redirect, 'error');
      assert.equal(new Headers(init?.headers).get('content-encoding'), 'aes128gcm');
      return new Response(null, { status: 201 });
    },
    databaseFetch: async (input, init) => {
      const url = new URL(String(input));
      const name = url.pathname.split('/').at(-1)!;
      visited.add(name);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      switch (name) {
        case 'authorize_notification_dispatcher': return Response.json('claimed');
        case 'claim_due_event_reminders':
          assert.deepEqual(body, { p_limit: 16 });
          return Response.json([{ id: 'reminder', token: 'synthetic-token' }]);
        case 'begin_event_reminder_send':
          return Response.json({ id: 'reminder', eventId: 'event', eventDate: '2027-01-01', title: 'Seva',
            expiresAt: new Date(Date.now()+60_000).toISOString(), subscription: subscriber });
        case 'finish_event_reminder_send':
          assert.equal(body.p_outcome, 'accepted'); return Response.json(true);
        case 'push_subscriptions': return new Response(null, { status: 204 });
        case 'events':
          eventCalls++;
          return Response.json({ message: 'synthetic events error' }, { status: 503, headers: { 'retry-after': '30' } });
        case 'admin_custom_notifications':
          assert.equal(url.searchParams.get('announcement_id'), 'not.is.null');
          assert.equal(url.searchParams.get('limit'), '4');
          assert.equal(url.searchParams.has('id'), false);
          return Response.json([]);
        default: assert.fail('unexpected database call ' + name);
      }
    },
  });
  const response = await handler(request());
  assert.equal(response.status, 503);
  const report = await response.json();
  assert.equal(report.lanes.personal.result.outcomes.accepted, 1);
  assert.equal(report.lanes.administrator.ok, true);
  assert.equal(report.lanes.srivari.ok, false);
  assert.ok(visited.has('finish_event_reminder_send'));
  assert.equal(providerCalls, 1);
  assert.equal(eventCalls, 1);
});

Deno.test('parallel authorized copies of a minute can process only one set of queues', async () => {
  let gates = 0;
  const actions: string[] = [];
  const handler = productionHandler(environment(), {
    now: () => instant,
    databaseFetch: async (input) => {
      const name = new URL(String(input)).pathname.split('/').at(-1)!;
      if (name === 'authorize_notification_dispatcher') {
        return Response.json(gates++ === 0 ? 'claimed' : 'duplicate');
      }
      actions.push(name);
      return Response.json([]);
    },
    providerFetch: async () => assert.fail('no recipients were claimed'),
  });
  const responses = await Promise.all([handler(request()), handler(request())]);
  assert.ok(responses.every(response => response.status === 200));
  const outcomes = await Promise.all(responses.map(response => response.json()));
  assert.equal(outcomes.filter(result => result.outcome === 'duplicate_tick').length, 1);
  const replay = await handler(request());
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { outcome: 'duplicate_tick' });
  assert.deepEqual(actions.sort(), ['admin_custom_notifications', 'claim_due_event_reminders', 'events']);
});

Deno.test('administrator backlog starts after personal acknowledgement and Srivari processing', async () => {
  const subscriber = {
    id: 'fixture-subscriber', endpoint: 'https://fcm.googleapis.com/fcm/send/priority-fixture',
    p256dh: webPush.generateVAPIDKeys().publicKey, auth: 'AAAAAAAAAAAAAAAAAAAAAA',
  };
  const personalSending = Promise.withResolvers<void>();
  const releasePersonal = Promise.withResolvers<void>();
  const personalAcknowledged = Promise.withResolvers<void>();
  const srivariReading = Promise.withResolvers<void>();
  const releaseSrivari = Promise.withResolvers<void>();
  const administratorSending = Promise.withResolvers<void>();
  const releaseAdministrator = Promise.withResolvers<void>();
  let administratorReads = 0;
  let administratorBegins = 0;
  const handler = productionHandler(environment(), {
    now: () => instant,
    providerFetch: async () => {
      if (administratorBegins === 0) {
        personalSending.resolve();
        await releasePersonal.promise;
        return new Response(null, { status: 201 });
      }
      administratorSending.resolve();
      await releaseAdministrator.promise;
      return new Response(null, { status: 429 });
    },
    databaseFetch: async (input, init) => {
      const name = new URL(String(input)).pathname.split('/').at(-1);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      switch (name) {
        case 'authorize_notification_dispatcher': return Response.json('claimed');
        case 'claim_due_event_reminders': return Response.json([{ id: 'reminder', token: 'synthetic-token' }]);
        case 'begin_event_reminder_send': return Response.json({
          id: 'reminder', eventId: 'event', eventDate: '2027-01-01', title: 'Seva',
          expiresAt: new Date(Date.now() + 60_000).toISOString(), subscription: subscriber,
        });
        case 'push_subscriptions': return new Response(null, { status: 204 });
        case 'finish_event_reminder_send':
          assert.equal(body.p_outcome, 'accepted');
          personalAcknowledged.resolve();
          return Response.json(true);
        case 'events':
          srivariReading.resolve();
          await releaseSrivari.promise;
          return Response.json([]);
        case 'admin_custom_notifications':
          administratorReads++;
          return Response.json([{ id: 'outbox', announcement_id: 'announcement' }]);
        case 'begin_announcement_dispatch':
          administratorBegins++;
          return Response.json({ id: 'announcement', title: 'Pilgrim notice', body: 'The desk opens at noon.' });
        case 'advance_announcement_dispatch':
          return Response.json(body.p_subscription_id ? null : subscriber);
        default: assert.fail('unexpected request ' + name);
      }
    },
  });

  const invocation = handler(request());
  try {
    await Promise.race([
      Promise.all([personalSending.promise, srivariReading.promise]),
      administratorSending.promise.then(() => assert.fail('administrator started before personal acknowledgement')),
    ]);
    assert.equal(administratorReads, 0);
    releasePersonal.resolve();
    await personalAcknowledged.promise;
    assert.equal(administratorReads, 0, 'Srivari still owns the priority window');
    releaseSrivari.resolve();
    await administratorSending.promise;
    assert.equal(administratorReads, 1);
    releaseAdministrator.resolve();
    const response = await invocation;
    assert.equal(response.status, 200);
    const report = await response.json();
    assert.equal(report.lanes.personal.result.outcomes.accepted, 1);
    assert.equal(report.lanes.administrator.result.retryable, 1);
  } finally {
    releasePersonal.resolve();
    releaseSrivari.resolve();
    releaseAdministrator.resolve();
    await invocation;
  }
});

Deno.test('late authenticated tick leaves the administrator window closed and runs both time-sensitive lanes', async () => {
  const actions: string[] = [];
  const handler = productionHandler(environment(), {
    now: () => instant + 30_000,
    databaseFetch: async (input) => {
      const name = new URL(String(input)).pathname.split('/').at(-1)!;
      if (name === 'authorize_notification_dispatcher') return Response.json('claimed');
      actions.push(name);
      return Response.json([]);
    },
    providerFetch: async () => assert.fail('no recipients were claimed'),
  });
  const response = await handler(request());
  assert.equal(response.status, 200);
  assert.deepEqual(actions.sort(), ['claim_due_event_reminders', 'events']);
  assert.equal((await response.json()).lanes.administrator.result.deferred, true);
});
