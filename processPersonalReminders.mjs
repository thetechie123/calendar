import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import { initWebPush, sendClaimedPush } from './pushDispatcher.mjs';
import { eventNotificationPath } from './src/utils/eventNotifications.js';
import { getNotificationEventTitle } from './src/utils/notificationCopy.js';

const POLL_MS = 2000;
const BATCH_SIZE = 8;

async function rpc(client, name, params) {
  const { data, error } = await client.rpc(name, params);
  if (error) throw new Error(`${name} failed.`);
  return data;
}

export async function processDueReminders({ client, siteOrigin, send = sendClaimedPush, signal, subscriptionId = /** @type {string | undefined} */ (undefined), limit = BATCH_SIZE }) {
  if (signal?.aborted) return { success: false, reason: 'deadline' };
  const params = { p_limit: limit };
  if (subscriptionId) params.p_subscription_id = subscriptionId;
  const claims = await rpc(client, 'claim_due_event_reminders', params);
  const results = await Promise.allSettled(claims.map(async ({ id, token }) => {
    if (signal?.aborted) return;
    const key = { p_id: id, p_token: token };
    const job = await rpc(client, 'begin_event_reminder_send', key);
    if (!job) return;

    const path = eventNotificationPath(job.eventId, job.eventDate);
    const ttl = Math.floor((Date.parse(job.expiresAt) - Date.now()) / 1000);
    // A timeout after the durable send transition is safe to retry only if transport has not started.
    let outcome = path && ttl > 0 && signal?.aborted ? 'retryable' : 'expired';
    if (path && ttl > 0 && !signal?.aborted) {
      const payload = {
        type: 'personal_reminder',
        title: 'Tirumala Event Reminder',
        body: getNotificationEventTitle(job),
        reminderId: job.id,
        event: { id: job.eventId, date: job.eventDate },
        tag: `reminder:${job.id}`,
        url: new URL(path, siteOrigin).href,
      };
      try {
        outcome = await send(client, job.subscription, payload, ttl);
      } catch {
        outcome = 'unknown';
      }
    }
    if (!await rpc(client, 'finish_event_reminder_send', { ...key, p_outcome: outcome })) {
      throw new Error('Reminder no longer has its send lease.');
    }
    return outcome;
  }));
  const outcomes = { accepted: 0, failed: 0, expired: 0, unknown: 0, retryable: 0 };
  let errors = 0;
  for (const result of results) {
    if (result.status === 'rejected') errors++;
    else if (Object.hasOwn(outcomes, result.value)) outcomes[result.value]++;
  }
  return { claimed: claims.length, errors, outcomes, ...(signal?.aborted ? { success: false, reason: 'deadline' } : {}) };
}

async function run() {
  const supabaseUrl = process.env.VITE_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const site = new URL(process.env.NOTIFICATION_SITE_ORIGIN || 'https://thetirumalaverse.in');
  if (!supabaseUrl || !serviceKey || site.protocol !== 'https:' || site.href !== `${site.origin}/` || !await initWebPush()) {
    throw new Error('Reminders require Supabase, VAPID credentials and an HTTPS site origin.');
  }
  const client = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(8000) }) },
  });
  const shutdown = new AbortController();
  process.once('SIGTERM', () => shutdown.abort());
  process.once('SIGINT', () => shutdown.abort());
  console.info('Personal reminders worker running.');
  while (!shutdown.signal.aborted) {
    try {
      const { claimed, errors, outcomes } = await processDueReminders({ client, siteOrigin: site.origin, signal: shutdown.signal });
      if (claimed) console.info('Personal reminders batch outcomes:', JSON.stringify({ claimed, ...outcomes, errors }));
      if (errors) console.error('Personal reminders batch contained unfinished jobs:', errors);
      if (claimed === BATCH_SIZE && !errors) continue;
    } catch {
      console.error('Personal reminders queue is unavailable.');
    }
    await delay(POLL_MS, undefined, { signal: shutdown.signal }).catch(error => {
      if (error.name !== 'AbortError') throw error;
    });
  }
}

if (!globalThis.Deno && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch(() => {
    console.error('Personal reminders worker could not start. Check server configuration.');
    process.exitCode = 1;
  });
}
