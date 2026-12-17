/**
 * ISOLATED SERVER-SIDE WEB PUSH DISPATCHER MODULE
 * Used by Scheduled Cron Jobs or Admin Custom Notification Workers.
 * Handles payload signing, atomic duplicate logging, and dead subscription cleanup.
 */

import { Buffer } from "node:buffer";
import process from "node:process";
import { ECDH } from "node:crypto";
import { isSupportedPushEndpoint } from "./src/utils/pushEndpoint.js";

let VAPID_PUBLIC_KEY = process.env.VITE_VAPID_PUBLIC_KEY?.trim() || process.env.VAPID_PUBLIC_KEY?.trim();
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY?.trim();
const VAPID_SUBJECT = process.env.VAPID_SUBJECT?.trim() || "mailto:admin@thetirumalaverse.in";

let webpush = null;
let isVapidConfigured = false;

export function canSendToSubscription({ endpoint, p256dh, auth }) {
  if (!isSupportedPushEndpoint(endpoint)
    || typeof p256dh !== "string" || p256dh.length !== 87 || !/^[A-Za-z0-9_-]+$/.test(p256dh)
    || typeof auth !== "string" || auth.length !== 22 || !/^[A-Za-z0-9_-]+$/.test(auth)) return false;

  const key = Buffer.from(p256dh, "base64url");
  if (key[0] !== 4 || key.toString("base64url") !== p256dh
    || Buffer.from(auth, "base64url").toString("base64url") !== auth) return false;
  try {
    ECDH.convertKey(key, "prime256v1");
    return true;
  } catch {
    return false;
  }
}

export async function initWebPush() {
  if (isVapidConfigured) return true;

  if (!VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
    try {
      const crypto = await import("node:crypto");
      const ecdh = crypto.createECDH("prime256v1");
      ecdh.setPrivateKey(Buffer.from(VAPID_PRIVATE_KEY, "base64url"));
      VAPID_PUBLIC_KEY = ecdh.getPublicKey().toString("base64url");
    } catch {
      console.warn("[PUSH MODULE WARNING] Could not derive the VAPID public key.");
    }
  }

  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
    return false;
  }

  try {
    const importedModule = await import("web-push");
    webpush = importedModule.default || importedModule;

    webpush.setVapidDetails(
      VAPID_SUBJECT,
      VAPID_PUBLIC_KEY,
      VAPID_PRIVATE_KEY
    );
    isVapidConfigured = true;
    return true;
  } catch {
    console.warn("[PUSH MODULE WARNING] Web Push VAPID configuration failed.");
    return false;
  }
}

export async function sendClaimedPush(supabase, sub, payload, ttl, transport = sendPush) {
  if (!canSendToSubscription(sub)) return 'failed';

  let outcome;
  let metadata;
  try {
    await transport(sub, payload, ttl);
    outcome = 'accepted';
    metadata = { last_success_at: new Date().toISOString(), failure_count: 0 };
  } catch (error) {
    const status = error.statusCode;
    if (status === 404 || status === 410) {
      outcome = 'expired';
      metadata = { is_active: false, updated_at: new Date().toISOString() };
    } else {
      // HTTP 429 is a definite refusal. A timeout or upstream error may hide acceptance.
      outcome = status === 429 ? 'retryable' : status >= 400 && status < 500 ? 'failed' : 'unknown';
      metadata = { failure_count: (sub.failure_count || 0) + 1 };
    }
  }

  try {
    await supabase.from('push_subscriptions').update(metadata).eq('id', sub.id);
  } catch {
    // Delivery outcome comes from the provider, independently of subscriber metadata.
  }
  return outcome;
}

function sendPush(sub, payload, ttl) {
  return webpush.sendNotification(
    { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
    JSON.stringify(payload),
    { timeout: 10000, ...(ttl == null ? {} : { TTL: ttl }) }
  );
}

export async function dispatchWebPushNotification({
  supabase,
  notificationType,
  entityId,
  payload,
  targetTempleId = null,
  targetSubscriptions = null,
  prepare = initWebPush,
  transport = sendPush,
}) {
  const ready = await prepare();
  if (!ready) {
    console.warn(
      `[PUSH SKIPPED] VAPID keys or web-push library unconfigured for ${notificationType}:${entityId}.`
    );
    return { success: false, reason: "vapid_unconfigured" };
  }

  if (!supabase || !notificationType || !entityId || !payload) {
    console.error("Invalid dispatch parameters for dispatchWebPushNotification.");
    return { success: false, reason: "invalid_params" };
  }

  try {
    let subscriptions = targetSubscriptions;

    if (!subscriptions) {
      const { data: rawSubs, error: fetchError } = await supabase
        .from("push_subscriptions")
        .select("id, endpoint, p256dh, auth, failure_count, subscribed_temples")
        .eq("is_active", true);

      if (fetchError) {
        console.error("Could not read active push subscriptions.");
        return { success: false, error: fetchError };
      }
      subscriptions = rawSubs || [];
    }

    if (targetTempleId && Array.isArray(subscriptions)) {
      subscriptions = subscriptions.filter((sub) => {
        if (!sub.subscribed_temples || !Array.isArray(sub.subscribed_temples)) {
          return true;
        }
        return sub.subscribed_temples.includes(targetTempleId);
      });
    }

    const totalCount = subscriptions ? subscriptions.length : 0;
    if (!subscriptions || totalCount === 0) {
      console.log(`No active push subscriptions to notify for ${notificationType}:${entityId}.`);
      return { success: true, totalCount: 0, sentCount: 0, skippedCount: 0, deactivatedCount: 0, failedCount: 0 };
    }

    console.log(
      `[PUSH DISPATCH] Dispatching ${notificationType}:${entityId} to ${totalCount} active subscription/s...`
    );

    let sentCount = 0;
    let skippedCount = 0;
    let rejectedCount = 0;
    let deactivatedCount = 0;
    let failedCount = 0;

    const stringEntityId = String(entityId);

    for (const sub of subscriptions) {
      if (!canSendToSubscription(sub)) {
        rejectedCount++;
        skippedCount++;
        console.warn("[PUSH SKIPPED] Unsupported subscription destination or keys.");
        continue;
      }
      // 1. ATOMIC DISPATCH CLAIM BEFORE NETWORK DELIVERY
      // Uses database RPC to insert into notification_dispatch_logs.
      // If another worker process already claimed this pair, RPC returns false -> skip dispatching.
      let claimed = false;
      const { data: rpcClaimed, error: claimError } = await supabase.rpc(
        "claim_notification_dispatch",
        {
          p_notification_type: notificationType,
          p_entity_id: stringEntityId,
          p_subscription_id: sub.id,
        }
      );

      if (claimError) {
        // Fallback: If RPC call fails, attempt direct insert with duplicate key handling
        const { error: directInsertErr } = await supabase
          .from("notification_dispatch_logs")
          .insert({
            notification_type: notificationType,
            entity_id: stringEntityId,
            subscription_id: sub.id,
          });

        if (directInsertErr) {
          // Code 23505 indicates unique constraint violation (already claimed)
          if (directInsertErr.code === "23505") {
            skippedCount++;
            continue;
          }
          console.error("Could not claim a push delivery.");
          failedCount++;
          continue;
        }
        claimed = true;
      } else {
        claimed = !!rpcClaimed;
      }

      if (!claimed) {
        skippedCount++;
        continue;
      }

      try {
        await transport(sub, payload);

        sentCount++;

        // 2. Update subscription success metadata
        await supabase
          .from("push_subscriptions")
          .update({
            last_success_at: new Date().toISOString(),
            failure_count: 0,
          })
          .eq("id", sub.id);
      } catch (pushErr) {
        const statusCode = pushErr.statusCode;
        const reportedStatus = Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599
          ? statusCode : "unavailable";
        console.error(`Push delivery failed (HTTP ${reportedStatus}).`);

        // 3. Dead Subscription Cleanup on 404 or 410
        if (statusCode === 404 || statusCode === 410) {
          deactivatedCount++;
          await supabase
            .from("push_subscriptions")
            .update({ is_active: false, updated_at: new Date().toISOString() })
            .eq("id", sub.id);
        } else {
          // Increment failure count for transient errors
          failedCount++;
          await supabase
            .from("push_subscriptions")
            .update({ failure_count: (sub.failure_count || 0) + 1 })
            .eq("id", sub.id);
        }
      }
    }

    console.log(
      `[PUSH DISPATCH COMPLETE] Total: ${totalCount}, Sent: ${sentCount}, Skipped: ${skippedCount}, Rejected: ${rejectedCount}, Deactivated: ${deactivatedCount}, Failed: ${failedCount}`
    );

    return {
      success: true,
      totalCount,
      sentCount,
      skippedCount,
      rejectedCount,
      deactivatedCount,
      failedCount,
    };
  } catch (err) {
    console.error("Push dispatch could not finish.");
    return { success: false, error: err };
  }
}
