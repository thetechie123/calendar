import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import webpush from 'web-push';
import { createEventWorkerClient } from '../eventWorkerSupabase.mjs';

const credentials = [
  { name: 'legacy', key: 'synthetic.service-role.jwt', bearer: true },
  { name: 'modern', key: 'sb_secret_!TEST-ONLY:legacy-event!', bearer: false },
];
const origin = 'https://worker-fixture.invalid';
const day = '2027-01-02';
const at = time => day + 'T' + time + '+05:30';
const event = (id, start_time, options = {}) => ({
  id, title: id, temple_id: 'tirumala-main', start_date: day, start_time,
  notification_eligible: true, is_cancelled: false, ...options,
});
const events = [
  event('fixture-timed', '07:30:00'),
  event('fixture-untimed', null),
  event('fixture-cancelled', null, { is_cancelled: true }),
  event('fixture-ineligible', null, { notification_eligible: false }),
  event('fixture-other-temple', null, { temple_id: 'unrelated-temple' }),
];
const vapid = webpush.generateVAPIDKeys();
const subscriber = {
  id: 'fixture-recipient', endpoint: 'https://fcm.googleapis.com/fcm/send/fixture-only',
  p256dh: vapid.publicKey, auth: randomBytes(16).toString('base64url'),
  subscribed_temples: ['tirumala-main'], failure_count: 0,
};
const originalEnv = process.env;
process.env = {
  ...(originalEnv.NODE_TEST_CONTEXT && { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT }),
  SUPABASE_URL: origin,
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  VAPID_SUBJECT: 'mailto:fixture@example.invalid',
};
const { processEventNotifications } = await import('../processLegacyEventNotifications.mjs');
test.after(() => { process.env = originalEnv; });

for (const fixture of credentials) {
  test('legacy event worker preserves timing, isolation and provider handling with a ' + fixture.name + ' key', async t => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = fixture.key;
    const claims = new Set();
    const providerAttempts = [];
    const patches = [];
    let fallback = false;
    let transientFailure = false;
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'error', () => {});
    t.mock.method(webpush, 'sendNotification', async (_sub, description, options) => {
      const payload = JSON.parse(description);
      assert.equal(options.timeout, 10000);
      providerAttempts.push(payload.tag);
      if (transientFailure && payload.tag === 'event-fixture-timed') {
        throw Object.assign(new Error('synthetic provider failure'), { statusCode: 503 });
      }
      return {};
    });

    t.mock.method(globalThis, 'fetch', async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      assert.equal(url.origin, origin, 'only intercepted fixture traffic is allowed');
      const headers = new Headers(init.headers);
      assert.ok(headers.get('apikey') === fixture.key, 'API key header matches the fixture');
      assert.ok(headers.get('authorization') === (fixture.bearer ? 'Bearer ' + fixture.key : null),
        'legacy bearer is preserved and modern secret stays out of Authorization');
      assert.equal(init.redirect, 'error');
      assert.ok(!url.href.includes(fixture.key));
      if (url.pathname === '/rest/v1/events') {
        assert.equal(url.searchParams.get('temple_id'), 'in.(tirumala-main)');
        assert.equal(url.searchParams.get('notification_eligible'), 'eq.true');
        assert.equal(url.searchParams.get('start_date'), 'eq.' + day);
        return Response.json(events);
      }
      if (url.pathname === '/rest/v1/push_subscriptions') {
        if (init.method === 'PATCH') {
          patches.push(JSON.parse(init.body));
          return new Response(null, { status: 204 });
        }
        assert.equal(url.searchParams.get('is_active'), 'eq.true');
        return Response.json([subscriber]);
      }
      if (url.pathname === '/rest/v1/rpc/claim_notification_dispatch') {
        if (fallback) return Response.json({ code: 'PGRST202', message: 'fixture RPC unavailable' }, { status: 404 });
        const data = JSON.parse(init.body);
        assert.equal(data.p_subscription_id, subscriber.id);
        const id = data.p_notification_type + ':' + data.p_entity_id;
        const inserted = !claims.has(id);
        claims.add(id);
        return Response.json(inserted);
      }
      assert.equal(url.pathname, '/rest/v1/notification_dispatch_logs');
      assert.equal(init.method, 'POST');
      const data = JSON.parse(init.body);
      assert.equal(data.subscription_id, subscriber.id);
      const id = data.notification_type + ':' + data.entity_id;
      if (claims.has(id)) return Response.json({ code: '23505', message: 'fixture duplicate' }, { status: 409 });
      claims.add(id);
      return new Response(null, { status: 201 });
    });

    assert.equal((await processEventNotifications(at('06:59:00'))).dueEventsCount, 0);
    const first = await processEventNotifications(at('07:00:00'));
    const duplicate = await processEventNotifications(at('07:00:00'));
    assert.equal(first.dueEventsCount, 2);
    assert.equal(first.totalSent, 2);
    assert.equal(duplicate.totalSent, 0);
    assert.equal(duplicate.totalSkipped, 2);
    assert.equal((await processEventNotifications(at('07:31:00'))).dueEventsCount, 0);
    assert.deepEqual(providerAttempts, ['event-fixture-timed','event-fixture-untimed']);
    assert.deepEqual([...claims], ['event_30min:fixture-timed_30min', 'event_date:fixture-untimed_' + day]);

    fallback = true;
    transientFailure = true;
    claims.clear();
    patches.length = 0;
    providerAttempts.length = 0;
    const failedDelivery = await processEventNotifications(at('07:00:00'));
    const fallbackDuplicate = await processEventNotifications(at('07:00:00'));
    assert.equal(failedDelivery.totalSent, 1);
    assert.equal(failedDelivery.totalFailed, 1);
    assert.equal(fallbackDuplicate.totalSkipped, 2);
    assert.deepEqual(providerAttempts, ['event-fixture-timed','event-fixture-untimed']);
    assert.equal(patches.filter(patch => patch.failure_count === 1).length, 1);
    assert.equal(patches.filter(patch => patch.failure_count === 0).length, 1);
  });
}

test('both credential types stop a redirect at the first HTTP response', async () => {
  const paths = [];
  const server = createServer((req, res) => {
    paths.push(req.url);
    if (req.url.startsWith('/rest/v1/redirect_fixture?')) {
      res.writeHead(307, { location: '/rest/v1/redirect_target' }).end();
    } else {
      res.writeHead(200, { 'content-type': 'application/json' }).end('[]');
    }
  });
  await new Promise((ready, reject) => server.once('error',reject).listen(0,'127.0.0.1',ready));
  try {
    const localUrl = 'http://127.0.0.1:' + server.address().port;
    for (const fixture of credentials) {
      const client = createEventWorkerClient(localUrl, fixture.key);
      const before = paths.length;
      const response = await client.from('redirect_fixture').select('id').abortSignal(AbortSignal.timeout(2500));
      assert.ok(paths.length > before, 'the initial request reached the fixture');
      assert.ok(response.error, 'redirect must fail');
    }

    assert.ok(paths.every(path => path.startsWith('/rest/v1/redirect_fixture?')));
  } finally {
    await new Promise(ready => server.close(ready));
  }
});
