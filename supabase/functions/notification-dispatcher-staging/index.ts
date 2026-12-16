import { cronRequest, exactProjectOrigin } from '../_shared/notification-request.mjs';
import { createNotificationDatabase } from '../_shared/notification-database.ts';
import { processDueReminders } from '../../../processPersonalReminders.mjs';
import { processEventNotifications } from '../../../processEventNotifications.mjs';
import { processPendingAdminNotifications } from '../../../processAdminNotifications.mjs';
import { runNotificationLanes } from '../notification-dispatcher/lanes.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const env = (name: string) => Deno.env.get(name);

Deno.serve(async req => {
  const started = Date.now();
  const auth = cronRequest(req, env('NOTIFICATION_STAGING_CRON_SECRET'), { requireTick: false, now: started });
  if (auth.response) return auth.response;

  const origin = exactProjectOrigin(env('SUPABASE_URL'), env('NOTIFICATION_STAGING_PROJECT_URL'));
  const schema = env('NOTIFICATION_STAGING_SCHEMA') ?? '';
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  const eventPrefix = env('NOTIFICATION_FIXTURE_EVENT_PREFIX') ?? '';
  const subscriptionId = env('NOTIFICATION_FIXTURE_SUBSCRIPTION_ID') ?? '';
  const rehearsalOutboxId = env('NOTIFICATION_FIXTURE_OUTBOX_ID') ?? '';
  const fixtureDay = env('NOTIFICATION_FIXTURE_MORNING_DAY') ?? '';
  if (env('NOTIFICATION_DISPATCH_PROFILE') !== 'staging-mock' || !origin || !key
      || schema === 'public' || !/^[a-z][a-z0-9_]{1,62}$/.test(schema)
      || !/^release12-rehearsal-[a-f0-9]{8,32}-$/.test(eventPrefix)
      || !uuid.test(subscriptionId) || !uuid.test(rehearsalOutboxId) || !/^\d{4}-\d{2}-\d{2}$/.test(fixtureDay)) {
    return Response.json({ error: 'staging_configuration_unavailable' }, { status: 503 });
  }
  const scenario = new URL(req.url).searchParams.get('case');
  if (scenario !== null && !['morning-catchup', 'morning-stale'].includes(scenario)) return new Response(null, { status: 400 });

  const { client, count } = createNotificationDatabase(origin, key, schema);
  const endpointPrefix = 'https://fcm.googleapis.com/fcm/send/' + eventPrefix + 'mock-';
  const { data: fixtures, error: fixtureError } = await client.from('push_subscriptions')
    .select('id,endpoint').like('endpoint', endpointPrefix + '%').eq('is_active', true).limit(129);
  if (fixtureError || !fixtures?.length || fixtures.length > 128 || !fixtures.some(row => row.id === subscriptionId)) {
    return Response.json({ error: 'staging_fixtures_unavailable' }, { status: 503 });
  }
  const recipients = new Map(fixtures.map(row => [row.id, row.endpoint]));
  const runId = crypto.randomUUID();
  // This entrypoint records synthetic receipts through PostgREST. It has no provider transport.
  const send = async (_db: typeof client, sub: { id: string; endpoint: string }, payload: { type: string; tag: string }) => {
    if (!recipients.has(sub.id) || recipients.get(sub.id) !== sub.endpoint) return 'failed';
    const { data, error } = await client.rpc('record_release12_rehearsal_delivery', {
      p_run: runId, p_subscription: sub.id, p_type: payload.type, p_tag: payload.tag,
    });
    if (error || (data !== 'accepted' && data !== 'retryable')) return 'unknown';
    return data;
  };
  const signal = AbortSignal.timeout(29_000);
  const ready = async () => true;
  const siteOrigin = 'https://staging.example.invalid';
  const eventOptions = { client, siteOrigin, ready, send, signal, limit: 32, recipientBudget: 64, eventBudget: 512, eventPrefix,
    listRecipients: (args: Record<string, unknown>) => client.rpc('list_release12_rehearsal_recipients', args),
  };
  const lanes = scenario ? {
    srivari: () => processEventNotifications(fixtureDay + (scenario === 'morning-catchup' ? 'T07:07:00+05:30' : 'T07:31:00+05:30'), {
      ...eventOptions, claim: (args: { p_type: string; p_entity: string; p_subscription: string }) =>
        client.rpc('claim_release12_rehearsal_morning', {
          p_type: args.p_type, p_day: args.p_entity, p_subscription: args.p_subscription,
        }),
    }),
  } : {
    personal: () => processDueReminders({ client, siteOrigin, send, signal, subscriptionId, limit: 16 }),
    srivari: () => processEventNotifications(null, eventOptions),
    administrator: () => processPendingAdminNotifications({
      supabase: client, siteOrigin, ready, send, signal, batchSize: 16, queueLimit: 4, recipientBudget: 32,
      rehearsalOutboxId, dispatch: async () => ({ success: false, reason: 'legacy_outbox_disabled' }),
    }),
  };

  const summary = await runNotificationLanes(lanes);
  const metrics = {
    ...summary, runId, mockVersion: 3, scenario: scenario ?? (auth.tick === null ? 'manual' : 'cron'),
    startedAt: new Date(started).toISOString(), tickAt: auth.tick === null ? null : new Date(auth.tick).toISOString(),
    startDelayMs: auth.tick === null ? null : started - auth.tick, memory: Deno.memoryUsage(), dbRequests: count() + 1,
  };
  const receipt = await client.rpc('record_release12_rehearsal_run', { p_report: metrics });
  console.info(JSON.stringify({ ...metrics, metricsRecorded: !receipt.error }));
  return Response.json(metrics, { status: summary.ok && !receipt.error ? 200 : 503 });
});
