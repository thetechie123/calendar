import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { dispatchWebPushNotification, initWebPush, sendClaimedPush } from "./pushDispatcher.mjs";
import { canUseEnglishAnnouncementCopy } from "./src/utils/notificationCopy.js";
import { announcementPushPath } from "./src/utils/announcementLinks.js";

const supabaseUrl = process.env.VITE_SUPABASE_URL;
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseServiceRoleKey) {
  console.error(
    "Missing Supabase server environment variables (VITE_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)."
  );
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseServiceRoleKey);
const ANNOUNCEMENT_BATCH_SIZE = 250;

async function attemptAnnouncement(id) {
  const token = randomUUID();
  const { data: announcement, error } = await supabase.rpc("begin_announcement_dispatch", { p_id: id, p_token: token });
  if (error) throw new Error("Could not claim announcement dispatch.");
  if (!announcement) return;

  const payload = {
    title: announcement.title,
    body: announcement.body.length > 240 ? announcement.body.slice(0, 239) + '…' : announcement.body,
    url: new URL(announcementPushPath(announcement), "https://thetirumalaverse.in").href,
    icon: "/logo-64.png",
    type: "admin_announcement",
    tag: `announcement-${announcement.id}`,
    announcement: { id: announcement.id, eventId: announcement.event_id, eventDate: announcement.event_date },
  };
  const allowedCopy = canUseEnglishAnnouncementCopy(announcement.title) && canUseEnglishAnnouncementCopy(announcement.body);
  let previous = null;
  let outcome = null;
  for (let index = 0; index <= ANNOUNCEMENT_BATCH_SIZE; index++) {
    const { data: recipient, error: advanceError } = await supabase.rpc("advance_announcement_dispatch", {
      p_id: id, p_token: token, p_subscription_id: previous, p_outcome: outcome,
      p_continue: index < ANNOUNCEMENT_BATCH_SIZE,
    });
    if (advanceError) throw new Error("Could not advance announcement dispatch.");
    if (!recipient) return;
    outcome = allowedCopy ? await sendClaimedPush(supabase, recipient, payload) : 'failed';
    previous = recipient.id;
  }
}

export async function processPendingAdminNotifications() {
  console.log(
    `\n[${new Date().toISOString()}] Checking pending custom admin notifications...`
  );

  try {
    const { data: pendingNotifs, error: fetchErr } = await supabase
      .from("admin_custom_notifications")
      .select("id, title, body, url, announcement_id")
      .or(`status.eq.pending,and(announcement_id.not.is.null,status.eq.dispatching,lease_until.lte.${new Date().toISOString()})`)
      .order("created_at", { ascending: true })
      .limit(10);

    if (fetchErr) {
      console.error(
        "[ADMIN PUSH ERROR] Failed to fetch pending notifications:",
        fetchErr.message || fetchErr
      );
      return false;
    }

    if (!pendingNotifs || pendingNotifs.length === 0) {
      console.log("[ADMIN PUSH] No pending custom admin notifications found.");
      return true;
    }

    if (!await initWebPush()) {
      console.error("[ADMIN PUSH ERROR] Outbox remains queued until Web Push is configured.");
      return false;
    }

    console.log(
      `[ADMIN PUSH] Found ${pendingNotifs.length} pending custom notification(s). Processing...`
    );

    let completed = true;
    for (const notif of pendingNotifs) {
      if (notif.announcement_id) {
        try {
          await attemptAnnouncement(notif.id);
        } catch {
          completed = false;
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
        console.error(
          `[ADMIN PUSH ERROR] Claim failed for notification ${notif.id}:`,
          claimErr.message || claimErr
        );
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
      const result = await dispatchWebPushNotification({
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
    return completed;
  } catch (err) {
    console.error("[ADMIN PUSH UNHANDLED ERROR]:", err.message || err);
    return false;
  }
}

// Standalone execution entry point
processPendingAdminNotifications()
  .then(success => {
    if (success) console.log("[ADMIN PUSH] Outbox processor execution finished.");
    else process.exitCode = 1;
  })
  .catch((err) => {
    console.error("[ADMIN PUSH FATAL ERROR]:", err);
    process.exit(1);
  });
