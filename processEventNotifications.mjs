import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { initWebPush, sendClaimedPush } from './pushDispatcher.mjs';
import { getISTNowComponents, formatTime12Hr, getConfirmedStartTime } from './src/utils/indiaTime.js';
import { VAIKUNTHA_2026_FESTIVAL } from './src/data/vaikunthaDarshan2026.js';
import { isRetiredEvent } from './src/utils/retiredEvents.js';
import { eventNotificationPath, getEventStartInstant } from './src/utils/eventNotifications.js';
import { getNotificationEventTitle } from './src/utils/notificationCopy.js';

export { getISTNowComponents };
const MINUTE_MS = 60_000;
const TEMPLE = 'tirumala-main';
const SITE = 'https://thetirumalaverse.in';

function ineligibleReason(event) {
  if (isRetiredEvent(event)) return 'retired_event';
  if (event?.id === VAIKUNTHA_2026_FESTIVAL.id) return 'festival_time_unpublished';
  if (event?.temple_id !== TEMPLE) return 'non_eligible_temple';
  if (event.notification_eligible !== true) return 'notification_eligible_false';
  if (event.is_cancelled === true) return 'event_cancelled';
  return null;
}

export function evaluateEventNotificationDue(event, nowIST) {
  const reason = ineligibleReason(event);
  if (reason) return { isDue: false, reason };
  const start = getEventStartInstant(event);
  const remaining = start - nowIST.dateObj.getTime();
  if (start == null || remaining > 30 * MINUTE_MS || remaining <= 15 * MINUTE_MS) {
    return { isDue: false, reason: 'outside_upcoming_window' };
  }
  return {
    isDue: true, notificationType: 'event_30min',
    entityId: event.id + '_' + event.start_date, expiresAt: start - 15 * MINUTE_MS,
    expectedStart: new Date(start).toISOString(),
  };
}

function scheduledEnd(event) {
  if (!event.end_time) return null;
  const end = event.end_time.length === 5 ? event.end_time + ':00' : event.end_time;
  const instant = Date.parse((event.end_date ?? event.start_date) + 'T' + end + '+05:30');
  return Number.isFinite(instant) ? instant : null;
}

export function morningSchedule(events, nowIST) {
  if (nowIST.totalMinutes < 420 || nowIST.totalMinutes >= 450) return [];
  return events.filter(event => {
    if (ineligibleReason(event) || event.start_date > nowIST.dateStr
      || (event.end_date ?? event.start_date) < nowIST.dateStr) return false;
    const end = scheduledEnd(event);
    return end == null || end > nowIST.dateObj.getTime();
  });
}

export function buildEventNotificationPayload(event, siteOrigin = SITE) {
  const title = getNotificationEventTitle(event);
  const start = getConfirmedStartTime(event);
  return {
    title: '🛕 Tirumala Event Reminder',
    body: start ? '"' + title + '" begins soon at ' + formatTime12Hr(start) + ' IST.' : title,
    icon: '/logo-64.png',
    badge: '/logo-64.png',
    url: new URL(eventNotificationPath(event.id, event.start_date), siteOrigin).href,
    tag: 'event-upcoming-' + event.id + '-' + event.start_date,
    type: 'event_reminder',
    event: { id: event.id, date: event.start_date },
  };
}

function morningEntry(event, day, now) {
  const start = getEventStartInstant(event, day);
  const name = getNotificationEventTitle(event);
  if (start == null || start <= now) return name;
  return name + ' (' + formatTime12Hr(event.start_time) + ' IST)';
}

export function buildMorningNotificationPayload(events, nowIST, siteOrigin = SITE) {
  const day = nowIST.dateStr;
  const names = events.map(event => morningEntry(event, day, nowIST.dateObj.getTime()));
  const summary = names.join('; ');
  const preview = summary.length <= 1200 ? summary : summary.slice(0, 1100).replace(/;[^;]*$/, '');
  const body = preview === summary ? summary : preview + '… See the calendar for all ' + names.length + ' events.';
  return {
    title: 'Today at Srivari Temple',
    body,
    icon: '/logo-64.png',
    url: new URL(eventNotificationPath(events[0].id, day), siteOrigin).href,
    type: 'event_morning',
    tag: 'srivari-morning-' + day,
    event: { id: events[0].id, date: day },
  };
}

/** @param {number | string | Date | null} overrideNowDate */
export async function processEventNotifications(overrideNowDate = null, options = {}) {
  const nowIST = getISTNowComponents(overrideNowDate);
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!options.client && (!url || !key)) return { success: false, reason: 'missing_env_vars' };

  const client = options.client ?? createClient(url, key);
  const ready = options.ready ?? initWebPush;
  const send = options.send ?? sendClaimedPush;
  const clock = options.clock ?? (() => overrideNowDate == null ? Date.now() : nowIST.dateObj.getTime());
  const site = options.siteOrigin ?? SITE;
  const tomorrow = getISTNowComponents(new Date(nowIST.dateObj.getTime() + 86_400_000)).dateStr;
  const today = nowIST.dateStr;
  const events = [];
  // A scheduled scan includes the next day only for advance notices across midnight.
  const eventBudget = options.eventBudget ?? 512;
  for (let offset = 0; ; offset += 250) {
    if (options.signal?.aborted) return { success: false, reason: 'deadline' };
    const pageSize = Math.min(250, eventBudget + 1 - offset);
    const query = client.from('events')
      .select('id,title,temple_id,start_date,end_date,start_time,end_time,timing_source,notification_eligible,is_cancelled')
      .eq('temple_id', TEMPLE).eq('notification_eligible', true)
      .or('and(start_date.lte.' + today + ',or(end_date.gte.' + today + ',start_date.eq.' + today + ')),start_date.eq.' + tomorrow)
      .order('id').range(offset, offset + pageSize - 1);
    if (options.eventPrefix) query.like('id', options.eventPrefix + '%');
    const { data, error } = await query;
    if (error) {
      console.error('Could not read Srivari events.');
      return { success: false };
    }
    events.push(...data);
    if (events.length > eventBudget) return { success: false, reason: 'event_scan_budget' };
    if (data.length < pageSize) break;
  }

  const due = [];
  const morning = morningSchedule(events, nowIST);
  if (morning.length) {
    due.push({
      notificationType: 'event_morning', entityId: today,
      expiresAt: Date.parse(today + 'T07:30:00+05:30'),
      payload: buildMorningNotificationPayload(morning, nowIST, site),
    });
  }
  for (const event of events) {
    const result = evaluateEventNotificationDue(event, nowIST);
    if (result.isDue) due.push({ ...result, eventId: event.id, payload: buildEventNotificationPayload(event, site) });
  }
  const totals = { dueEventsCount: due.length, accepted: 0, expired: 0, failed: 0, unknown: 0, retryable: 0, errors: 0 };
  if (!due.length) return { success: true, ...totals };
  if (!await ready()) return { success: false, reason: 'vapid_unconfigured', ...totals };

  // Recipients with a recorded claim are skipped. Each tick advances by a bounded batch per due alert.
  const list = options.listRecipients ?? (params => client.rpc('list_srivari_push_recipients', params));
  const claim = options.claim ?? (params => client.rpc('claim_srivari_push', params));
  let remaining = options.recipientBudget ?? 128;
  let deferredJobs = 0;
  for (const job of due) {
    if (options.signal?.aborted) break;
    if (clock() >= job.expiresAt) continue;
    if (remaining <= 0) { deferredJobs++; continue; }
    const limit = Math.min(options.limit ?? 128, remaining);
    const args = { p_type: job.notificationType, p_entity: job.entityId };
    const { data: listed, error } = await list({ ...args, p_limit: limit });
    if (error) { totals.errors++; continue; }
    const recipients = listed.slice(0, limit);
    remaining -= recipients.length;
    if (recipients.length === limit) deferredJobs++;
    for (let offset = 0; offset < recipients.length; offset += 8) {
      if (clock() >= job.expiresAt || options.signal?.aborted) break;
      const results = await Promise.allSettled(recipients.slice(offset, offset + 8).map(async sub => {
        const { data: claimed, error: claimError } = await claim({
          ...args, p_subscription: sub.id, p_event_id: job.eventId ?? null, p_start: job.expectedStart ?? null,
        });
        if (claimError) throw new Error('Srivari dispatch claim failed.');
        if (!claimed) return;
        const ttl = Math.floor((job.expiresAt - clock()) / 1000);
        if (ttl <= 0) return 'expired';
        return send(client, sub, job.payload, ttl);
      }));
      for (const result of results) {
        if (result.status === 'rejected') totals.errors++;
        else if (Object.hasOwn(totals, result.value)) totals[result.value]++;
      }
    }
  }
  const earliestCutoffSeconds = Math.max(0, Math.floor((Math.min(...due.map(job => job.expiresAt)) - clock()) / 1000));
  const cutoffWarning = earliestCutoffSeconds <= 120
    && (deferredJobs > 0 || totals.errors > 0 || Boolean(options.signal?.aborted));
  return { success: totals.errors === 0 && !options.signal?.aborted, ...totals, deferredJobs,
    earliestCutoffSeconds, cutoffWarning,
    ...(options.signal?.aborted ? { reason: 'deadline' } : {}) };
}

if (!globalThis.Deno && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = process.argv.includes('--test')
    ? import(new URL('./tests/release12Timing.test.mjs', import.meta.url).href)
    : processEventNotifications().then(result => {
      if (!result.success) process.exitCode = 1;
      console.info('Srivari dispatch:', JSON.stringify(result));
    });
  run.catch(() => {
    console.error('Srivari worker execution failed.');
    process.exitCode = 1;
  });
}
