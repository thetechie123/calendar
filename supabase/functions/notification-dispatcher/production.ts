import { signedCronRequest, exactProjectOrigin, httpsOrigin, isDispatcherCredential } from '../_shared/notification-request.mjs';
import { createNotificationDatabase } from '../_shared/notification-database.ts';
import { processDueReminders } from '../../../processPersonalReminders.mjs';
import { processEventNotifications } from '../../../processEventNotifications.mjs';
import { processPendingAdminNotifications } from '../../../processAdminNotifications.mjs';
import { sendClaimedPush } from '../../../pushDispatcher.mjs';
import { createEdgeTransport } from './transport.ts';
import { runNotificationLanes } from './lanes.mjs';

type Env = (name: string) => string | undefined;
type Subscriber = { id: string; endpoint: string; p256dh: string; auth: string; failure_count?: number };
const ADMISSION_BUDGET_MS = 29_000;

function productionDatabaseKey(env: Env) {
  const namedKeys = env('SUPABASE_SECRET_KEYS');
  if (namedKeys) {
    try {
      const key = JSON.parse(namedKeys)?.['notification-dispatcher'];
      if (key !== undefined) return typeof key === 'string' && key.startsWith('sb_secret_') ? key : undefined;
    } catch {
      return undefined;
    }
  }
  return env('SUPABASE_SERVICE_ROLE_KEY');
}

export function productionHandler(env: Env, options: {
  databaseFetch?: typeof fetch; providerFetch?: typeof fetch; now?: () => number;
} = {}) {
  const now = options.now ?? Date.now;
  const unavailable = (reason: string) => {
    console.error(JSON.stringify({ event: 'notification_dispatcher_unavailable', reason }));
    return Response.json({ error: 'dispatcher_unavailable' }, { status: 503 });
  };
  return async (req: Request) => {
    const started = now();
    const auth = signedCronRequest(req, env('NOTIFICATION_CRON_SECRET'), {
      origin: httpsOrigin(env('NOTIFICATION_PRODUCTION_PROJECT_URL')), now: started,
    });
    if (auth.response) return auth.response;

    const origin = exactProjectOrigin(env('SUPABASE_URL'), env('NOTIFICATION_PRODUCTION_PROJECT_URL'));
    const site = httpsOrigin(env('NOTIFICATION_SITE_ORIGIN'));
    const key = productionDatabaseKey(env);
    const activation = env('NOTIFICATION_ACTIVATION_TOKEN');
    if (env('NOTIFICATION_DISPATCH_PROFILE') !== 'production' || !origin || !site || !key
        || !isDispatcherCredential(activation) || activation === env('NOTIFICATION_CRON_SECRET')) {
      return unavailable('invalid_environment');
    }

    let transport;
    try {
      transport = createEdgeTransport({
        subject: env('VAPID_SUBJECT') ?? '',
        publicKey: env('VAPID_PUBLIC_KEY') ?? '',
        privateKey: env('VAPID_PRIVATE_KEY') ?? '',
      }, options.providerFetch);
    } catch {
      return unavailable('invalid_vapid_configuration');
    }

    // Leave time for one in-flight claim, provider request, metadata update and acknowledgement.
    const signal = AbortSignal.timeout(ADMISSION_BUDGET_MS);
    const { client, count } = createNotificationDatabase(origin, key, 'public', options.databaseFetch);
    const { data, error } = await client.rpc('authorize_notification_dispatcher', {
      p_origin: origin, p_token: activation, p_tick: auth.timestamp,
    });
    if (error) return unavailable('activation_rpc_failed');
    if (data === 'duplicate') {
      console.info(JSON.stringify({ event: 'notification_dispatcher_duplicate', tickAt: auth.timestamp }));
      return Response.json({ outcome: 'duplicate_tick' });
    }
    if (data !== 'claimed') return unavailable('inactive_dispatcher');

    const ready = async () => true;
    const send = (db: typeof client, sub: Subscriber, payload: unknown, ttl?: number) =>
      sendClaimedPush(db, sub, payload, ttl, transport);
    const summary = await runNotificationLanes({
      personal: () => processDueReminders({ client, siteOrigin: site, signal, send, limit: 16 }),
      srivari: () => processEventNotifications(null, {
        client, siteOrigin: site, ready, send, signal, limit: 32, recipientBudget: 64, eventBudget: 512,
      }),
      administrator: () => {
        // Use the scheduled minute to leave finalization time before the next priority tick.
        const remainingMs = auth.tick! + ADMISSION_BUDGET_MS - now();
        if (signal.aborted || remainingMs <= 0) {
          return { deferred: true, reason: 'administrator_window_closed' };
        }
        const administratorSignal = AbortSignal.any([signal, AbortSignal.timeout(remainingMs)]);
        return processPendingAdminNotifications({
          supabase: client, siteOrigin: site, ready, send, signal: administratorSignal, batchSize: 16,
          queueLimit: 4, recipientBudget: 32, managedOnly: true,
        });
      },
    });
    const report = {
      ...summary, event: 'notification_dispatcher_tick',
      tickAt: new Date(auth.tick!).toISOString(), startedAt: new Date(started).toISOString(),
      durationMs: now() - started,
      startDelayMs: started - auth.tick!, dbRequests: count(),
    };
    console.info(JSON.stringify(report));
    return Response.json(report, { status: summary.ok ? 200 : 503 });
  };
}
