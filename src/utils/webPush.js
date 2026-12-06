import { toast } from "./toast";
import { disablePushSubscription, savePushSubscription } from "./ownedPushSubscription.js";
import { forgetPushOwner, getOrCreatePushOwner, getPushOwner } from "./pushOwnershipStore.js";

const owners = { get: getPushOwner, getOrCreate: getOrCreatePushOwner, forget: forgetPushOwner };

const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY?.trim();

export const ELIGIBLE_NOTIFICATION_TEMPLES = ["tirumala-main"];

export function validateNotificationTemples(templeIds) {
  if (!Array.isArray(templeIds)) return [...ELIGIBLE_NOTIFICATION_TEMPLES];
  const filtered = ELIGIBLE_NOTIFICATION_TEMPLES.filter((id) => templeIds.includes(id));
  return filtered.length > 0 ? filtered : [...ELIGIBLE_NOTIFICATION_TEMPLES];
}

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding)
    .replace(/-/g, "+")
    .replace(/_/g, "/");

  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);

  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function isPushSupported() {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export async function getExistingPushSubscription() {
  if (!(await isPushSupported())) return null;

  try {
    const registration = await navigator.serviceWorker.ready;
    return await registration.pushManager.getSubscription();
  } catch (error) {
    console.warn("Could not check existing push subscription:", error);
    return null;
  }
}

export async function subscribeToWebPush(supabaseClient, selectedTemples, lang = "en") {
  if (!(await isPushSupported()) || !VAPID_PUBLIC_KEY || !supabaseClient) {
    throw new Error("Push notifications are unavailable in this browser.");
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Allow notifications in your browser settings.");

  let registration = await navigator.serviceWorker.getRegistration();
  if (!registration) await navigator.serviceWorker.register("/sw.js");
  registration = await navigator.serviceWorker.ready;

  const subscription = await savePushSubscription({
    client: supabaseClient,
    manager: registration.pushManager,
    owners,
    applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
    temples: validateNotificationTemples(selectedTemples),
  });
  toast.success(lang === "te" ? "నోటిఫికేషన్ ప్రాధాన్యతలు సేవ్ అయ్యాయి." : "Notification preferences saved.");
  return subscription;
}

export async function unsubscribeFromWebPush(supabaseClient, lang = "en") {
  if (!(await isPushSupported()) || !supabaseClient) {
    throw new Error("Push notifications are unavailable in this browser.");
  }

  const registration = await navigator.serviceWorker.getRegistration();
  if (registration) {
    await disablePushSubscription({ client: supabaseClient, manager: registration.pushManager, owners });
  }
  toast.info(lang === "te" ? "నోటిఫికేషన్లు నిలిపివేయబడ్డాయి." : "Push notifications disabled.");
}
