import process from 'node:process';
import { timingSafeEqual } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { processDueReminders } from '../../../processPersonalReminders.mjs';
import { processEventNotifications } from '../../../processEventNotifications.mjs';
import { processPendingAdminNotifications } from '../../../processAdminNotifications.mjs';
import { sendClaimedPush } from '../../../pushDispatcher.mjs';
import { runNotificationLanes } from './lanes.mjs';

const STAGING_URL = 'https://ygdcbtjkzwoslpijuqxw.supabase.co';
const STAGING_SCHEMA = 'tirumala_release12';
const encoder = new TextEncoder();
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function cpuUsage() {
  try { return process.cpuUsage(); } catch { return null; }
}

Deno.serve(async req => {
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  const expected = encoder.encode(Deno.env.get('NOTIFICATION_CRON_SECRET') ?? '');
  const actual = encoder.encode(req.headers.get('x-notification-cron-secret') ?? '');
  if (expected.length < 32 || expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return new Response(null, { status: 401 });
  }

  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const eventPrefix = Deno.env.get('NOTIFICATION_FIXTURE_EVENT_PREFIX') ?? '';
  const subscriptionId = Deno.env.get('NOTIFICATION_FIXTURE_SUBSCRIPTION_ID') ?? '';
  const rehearsalOutboxId = Deno.env.get('NOTIFICATION_FIXTURE_OUTBOX_ID') ?? '';
  const fixtureDay = Deno.env.get('NOTIFICATION_FIXTURE_MORNING_DAY') ?? '';
  if (Deno.env.get('SUPABASE_URL')?.replace(/\/$/, '') !== STAGING_URL || !serviceKey
      || !/^release12-rehearsal-[a-z0-9]+-$/.test(eventPrefix)
      || !uuid.test(subscriptionId) || !uuid.test(rehearsalOutboxId) || !/^\d{4}-\d{2}-\d{2}$/.test(fixtureDay)) {
    return Response.json({ error: 'Staging fixture configuration unavailable.' }, { status: 503 });
  }

  const started = Date.now();
  const initialCpu = cpuUsage();
  let dbRequests = 0;
  // The rehearsal has one HTTP destination and never constructs a provider request.
  const client = createClient(STAGING_URL, serviceKey, {
    db: { schema: STAGING_SCHEMA },
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => {
      const target = new URL(input instanceof Request ? input.url : input);
      if (target.origin !== STAGING_URL || !target.pathname.startsWith('/rest/v1/')) {
        throw new Error('Unexpected rehearsal request destination.');
      }
      dbRequests++;
      return fetch(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) });
    } },
  });
  const scenario = new URL(req.url).searchParams.get('case');
  if (scenario !== null && scenario !== 'morning-catchup' && scenario !== 'morning-stale') {
    return new Response(null, { status: 400 });
  }
  const fixtureEndpoint = 'https://fcm.googleapis.com/fcm/send/' + eventPrefix + 'mock';
  const { data: fixture, error: fixtureError } = await client.from('push_subscriptions')
    .select('id').eq('id', subscriptionId).eq('endpoint', fixtureEndpoint).eq('is_active', true).maybeSingle();
  if (fixtureError || !fixture) return Response.json({ error: 'Synthetic recipient unavailable.' }, { status: 503 });
  const runId = crypto.randomUUID();
  const send = (db: typeof client, sub: { id: string; endpoint: string }, payload: { type: string; tag: string }, ttl?: number) =>
    sendClaimedPush(db, sub, payload, ttl, async () => {
      if (sub.id !== subscriptionId || sub.endpoint !== fixtureEndpoint) {
        throw Object.assign(new Error('Unexpected rehearsal recipient.'), { statusCode: 400 });
      }
      const { data, error } = await client.rpc('record_release12_rehearsal_delivery', {
        p_run: runId, p_subscription: subscriptionId, p_type: payload.type, p_tag: payload.tag,
      });
      if (error || !data) throw new Error('Mock receipt could not be recorded.');
      if (data === 'retryable') throw Object.assign(new Error('Synthetic throttling.'), { statusCode: 429 });
    });
  const signal = AbortSignal.timeout(35_000);
  const ready = async () => true;
  const srivari = { client, siteOrigin: 'https://staging.example.invalid', ready, send, signal, limit: 32, subscriptionId, eventPrefix };
  const lanes = scenario ? {
    srivari: () => processEventNotifications(fixtureDay + (scenario === 'morning-catchup' ? 'T07:07:00+05:30' : 'T07:31:00+05:30'), {
      ...srivari, claim: (args: { p_type: string; p_entity: string; p_subscription: string }) =>
        client.rpc('claim_release12_rehearsal_morning', {
          p_type: args.p_type, p_day: args.p_entity, p_subscription: args.p_subscription,
        }),
    }),
  } : {
    personal: () => processDueReminders({ client, siteOrigin: srivari.siteOrigin, send, signal, subscriptionId }),
    srivari: () => processEventNotifications(null, srivari),
    administrator: () => processPendingAdminNotifications({
      supabase: client, siteOrigin: srivari.siteOrigin, ready, send, signal, batchSize: 12, rehearsalOutboxId,
      dispatch: async () => ({ success: false, reason: 'legacy_outbox_disabled' }),
    }),
  };

  const summary = await runNotificationLanes(lanes);
  const tick = Date.parse(req.headers.get('x-notification-scheduled-at') ?? '');
  const finalCpu = cpuUsage();
  const elapsedCpu = initialCpu && finalCpu
    ? finalCpu.user + finalCpu.system - initialCpu.user - initialCpu.system : null;
  const metrics = {
    ...summary, runId, scenario: scenario ?? (Number.isFinite(tick) ? 'cron' : 'manual'),
    startedAt: new Date(started).toISOString(), tickAt: Number.isFinite(tick) ? new Date(tick).toISOString() : null,
    startDelayMs: Number.isFinite(tick) ? started - tick : null,
    cpuUs: elapsedCpu, memory: Deno.memoryUsage(), dbRequests: dbRequests + 1,
  };
  const receipt = await client.rpc('record_release12_rehearsal_run', { p_report: metrics });
  console.info(JSON.stringify({ ...metrics, metricsRecorded: !receipt.error }));
  return Response.json(metrics, { status: summary.ok && !receipt.error ? 200 : 503 });
});
