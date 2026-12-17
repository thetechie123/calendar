import { pathToFileURL } from "node:url";
import { createEventWorkerClient as createWorkerClient } from "./eventWorkerSupabase.mjs";
import { dispatchWebPushNotification, initWebPush, sendClaimedPush } from "./pushDispatcher.mjs";
import { canUseEnglishAnnouncementCopy } from "./src/utils/notificationCopy.js";
import { announcementPushPath } from "./src/utils/announcementLinks.js";

async function attemptAnnouncement({ supabase, id, send, batchSize, signal, siteOrigin }) {
  const token = globalThis.crypto.randomUUID();
  const { data: announcement, error } = await supabase.rpc("begin_announcement_dispatch", { p_id: id, p_token: token });
  if (error) throw new Error("Could not claim announcement dispatch.");
  if (!announcement) return { attempted: 0, accepted: 0, failed: 0, expired: 0, unknown: 0, retryable: 0 };

  const payload = {
    title: announcement.title,
    body: announcement.body.length > 240 ? announcement.body.slice(0, 239) + '…' : announcement.body,
    url: new URL(announcementPushPath(announcement), siteOrigin).href,
    icon: "/logo-64.png",
    type: "admin_announcement",
    tag: `announcement-${announcement.id}`,
    announcement: { id: announcement.id, eventId: announcement.event_id, eventDate: announcement.event_date },
  };
  const allowedCopy = canUseEnglishAnnouncementCopy(announcement.title) && canUseEnglishAnnouncementCopy(announcement.body);
  const outcomes = { attempted: 0, accepted: 0, failed: 0, expired: 0, unknown: 0, retryable: 0 };
  let previous = null;
  let outcome = null;
  for (let index = 0; index <= batchSize; index++) {
    const { data: recipient, error: advanceError } = await supabase.rpc("advance_announcement_dispatch", {
      p_id: id, p_token: token, p_subscription_id: previous, p_outcome: outcome,
      p_continue: index < batchSize && !signal?.aborted,
    });
    if (advanceError) throw new Error("Could not advance announcement dispatch.");
    if (!recipient) return outcomes;
    try {
      outcome = allowedCopy ? await send(supabase, recipient, payload) : 'failed';
    } catch {
      outcome = 'unknown';
    }
    outcomes.attempted++;
    if (Object.hasOwn(outcomes, outcome)) outcomes[outcome]++;
    previous = recipient.id;
  }
  return outcomes;
}

async function readLegacyOutbox(supabase, limit) {
  const pending = columns => supabase
    .from("admin_custom_notifications")
    .select(columns)
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(limit);
  const response = await pending("id, title, body, url, announcement_id").is("announcement_id", null);
  if (response.error?.code !== "42703" || !/\bannouncement_id\b/.test(response.error.message ?? "")) return response;
  // Before migration 3 the column is absent. The atomic legacy RPC still owns the claim if migration 3 commits between the read and the claim.
  return pending("id, title, body, url");
}

function readAnnouncementOutbox(supabase, { managed, rehearsalOutboxId, queueLimit }) {
  const queue = supabase
    .from("admin_custom_notifications")
    .select("id, title, body, url, announcement_id")
    .or(`status.eq.pending,and(announcement_id.not.is.null,status.eq.dispatching,lease_until.lte.${new Date().toISOString()})`)
    .order("created_at", { ascending: true })
    .limit(queueLimit);
  if (managed) queue.not("announcement_id", "is", null);
  if (rehearsalOutboxId) queue.eq("id", rehearsalOutboxId).not("snapshot_at", "is", null);
  return queue;
}

export async function processPendingAdminNotifications({
  supabase, ready = initWebPush, send = sendClaimedPush, dispatch = dispatchWebPushNotification,
  batchSize = 250, signal, rehearsalOutboxId = /** @type {string | undefined} */ (undefined), managedOnly = false, legacyOnly = false, queueLimit = 10,
  recipientBudget = managedOnly ? 32 : Number.POSITIVE_INFINITY, siteOrigin = "https://thetirumalaverse.in",
}) {
  console.log(
    `\n[${new Date().toISOString()}] Checking pending custom admin notifications...`
  );

  const managed = managedOnly || Boolean(rehearsalOutboxId);
  const totals = { attempted: 0, accepted: 0, failed: 0, expired: 0, unknown: 0, retryable: 0 };
  const result = (success, reason) => managed ? { success, ...totals, ...(reason ? { reason } : {}) } : success;
  if (signal?.aborted) return result(false, 'deadline');
  try {
    const { data: pendingNotifs, error: fetchErr } = await (legacyOnly && !managed
      ? readLegacyOutbox(supabase, queueLimit)
      : readAnnouncementOutbox(supabase, { managed, rehearsalOutboxId, queueLimit }));

    if (fetchErr) {
      console.error("[ADMIN PUSH ERROR] Failed to fetch pending notifications.");
      return result(false, 'outbox_read');
    }

    let jobs = pendingNotifs ?? [];
    if (managed || legacyOnly) jobs = jobs.filter(job => Boolean(job.announcement_id) === managed);
    if (jobs.length === 0) {
      console.log("[ADMIN PUSH] No pending custom admin notifications found.");
      return result(true);
    }

    if (!await ready()) {
      console.error("[ADMIN PUSH ERROR] Outbox remains queued until Web Push is configured.");
      return result(false, 'transport_unavailable');
    }

    console.log(
      `[ADMIN PUSH] Found ${jobs.length} pending custom notification(s). Processing...`
    );

    let completed = true;
    let remaining = recipientBudget;
    for (const notif of jobs) {
      if (signal?.aborted) return result(false, 'deadline');
      if (remaining <= 0) break;
      if (notif.announcement_id) {
        try {
          const limit = Math.min(batchSize, remaining);
          const outcomes = await attemptAnnouncement({ supabase, id: notif.id, send, batchSize: limit, signal, siteOrigin });
          remaining -= outcomes.attempted;
          for (const key of Object.keys(totals)) totals[key] += outcomes[key];
        } catch {
          completed = false;
          remaining -= Math.min(batchSize, remaining);
          console.error(`[ADMIN PUSH] Announcement ${notif.id} paused. Its lease allows safe recovery.`);
        }
        continue;
      }

      // 1. Atomically claim notification row to prevent duplicate worker processing
      const { data: claimed, error: claimErr } = await supabase.rpc(
        "claim_admin_notification",
        { p_notification_id: notif.id }
      );

      if (claimErr) {
        completed = false;
        console.error("[ADMIN PUSH ERROR] Could not claim a legacy notification.");
        continue;
      }

      if (!claimed) {
        console.log(
          `[ADMIN PUSH] Notification ${notif.id} already claimed by another process. Skipping.`
        );
        continue;
      }

      if (!canUseEnglishAnnouncementCopy(notif.title) || !canUseEnglishAnnouncementCopy(notif.body)) {
        const { error } = await supabase
          .from("admin_custom_notifications")
          .update({ status: "failed" })
          .eq("id", notif.id);
        if (error) {
          completed = false;
          console.error(`[ADMIN PUSH ERROR] Could not mark notification ${notif.id} as failed.`);
        }
        else console.warn(`[ADMIN PUSH] Notification ${notif.id} failed the English copy check.`);
        continue;
      }

      console.log(
        `[ADMIN PUSH DISPATCH START] Claimed notification ${notif.id}: "${notif.title}"`
      );

      // 2. Execute Web Push dispatch via generic dispatcher
      const result = await dispatch({
        supabase,
        notificationType: "admin_custom",
        entityId: notif.id,
        payload: {
          title: notif.title,
          body: notif.body,
          url: notif.url || "https://thetirumalaverse.in/",
          icon: "/logo-64.png",
          type: "admin_custom",
        },
      });

      // 3. Update notification record status & execution stats
      const rejectedCount = result.rejectedCount || 0;
      const sentCount = result.sentCount || 0;
      const finalStatus = result.success && (rejectedCount === 0 || sentCount > 0)
        ? "completed" : "failed";
      const { error: statusError } = await supabase
        .from("admin_custom_notifications")
        .update({
          status: finalStatus,
          recipient_count: result.totalCount || 0,
          success_count: result.sentCount || 0,
          failure_count: (result.failedCount || 0) + rejectedCount,
          deactivated_count: result.deactivatedCount || 0,
        })
        .eq("id", notif.id);

      if (statusError) {
        completed = false;
        console.error(`[ADMIN PUSH ERROR] Could not record status for notification ${notif.id}.`);
        continue;
      }
      if (!result.success) completed = false;

      console.log(
        `[ADMIN PUSH DISPATCH COMPLETE] Notification ${notif.id} marked ${finalStatus}. Sent: ${
          result.sentCount || 0
        }, Deactivated: ${result.deactivatedCount || 0}`
      );
    }
    return result(completed && !signal?.aborted, signal?.aborted ? 'deadline' : completed ? undefined : 'dispatch_error');
  } catch {
    console.error("[ADMIN PUSH ERROR] Notification queue processing failed.");
    return result(false, 'dispatch_error');
  }
}

if (!globalThis.Deno && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('Missing server configuration for administrator dispatch.');
    process.exitCode = 1;
  } else {
    // GitHub Actions keeps serving the legacy outbox until its approved handoff.
    processPendingAdminNotifications({ supabase: createWorkerClient(url, key), legacyOnly: true })
      .then(success => { if (!success) process.exitCode = 1; })
      .catch(() => {
        console.error('Administrator outbox processor execution failed.');
        process.exitCode = 1;
      });
  }
}
