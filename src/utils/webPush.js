import { disablePushSubscription, savePushSubscription } from "./ownedPushSubscription.js";
import { forgetPushOwner, getOrCreatePushOwner, getPushOwner, listOwnedPushEndpoints } from "./pushOwnershipStore.js";
import { needsNotificationHomeScreenApp } from "./notificationPermission.js";

const owners = { get: getPushOwner, getOrCreate: getOrCreatePushOwner, forget: forgetPushOwner, list: listOwnedPushEndpoints };
const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY?.trim();
const SRIVARI_TEMPLES = ['tirumala-main'];

function supportsPush() {
  return typeof window !== 'undefined' && window.isSecureContext &&
    'serviceWorker' in navigator && 'PushManager' in window &&
    typeof window.Notification?.requestPermission === 'function' && !needsNotificationHomeScreenApp(window);
}

function changeSubscription(operation) {
  return navigator.locks?.request ? navigator.locks.request('tirumala-push-subscription', operation) : operation();
}

export function canConfigureNotifications() {
  return supportsPush() && Boolean(VAPID_PUBLIC_KEY);
}

export async function ownedReminderRequest(client, method, params = {}) {
  const registration = await navigator.serviceWorker?.getRegistration?.();
  const subscription = await registration?.pushManager.getSubscription();
  const owner = subscription && await owners.get(subscription.endpoint);
  if (!owner) throw new Error('Enable Notifications to use background reminders.');
  const { data, error } = await client.rpc(`${method}_owned_event_reminder${method === 'list' ? 's' : ''}`, {
    p_endpoint: subscription.endpoint, p_owner_token: owner, ...params,
  });
  if (error?.code === 'PT422') throw new Error('Background reminders are unavailable for this event occurrence.');
  if (error?.code === 'PT429') throw new Error('Reminder limit reached. Cancel an upcoming reminder or try again later.');
  if (error) throw new Error('Could not reach the reminder service. Please try again.');
  return data;
}

function applicationServerKey() {
  const padded = VAPID_PUBLIC_KEY.padEnd(Math.ceil(VAPID_PUBLIC_KEY.length / 4) * 4, '=');
  return Uint8Array.from(window.atob(padded.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
}

export async function getWebPushStatus(client) {
  if (needsNotificationHomeScreenApp(window)) {
    return { permission: 'unavailable', subscription: 'unsupported', requiresHomeScreen: true };
  }
  if (!supportsPush()) return { permission: 'unavailable', subscription: 'unsupported' };
  const permission = Notification.permission;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return {
    permission, subscription: 'disabled', canEnable: Boolean(VAPID_PUBLIC_KEY),
  };

  const owner = await owners.get(subscription.endpoint);
  if (!owner) return { permission, subscription: 'legacy', canEnable: Boolean(VAPID_PUBLIC_KEY), hasSubscription: true };

  const { data, error } = await client.rpc('get_owned_push_subscription', {
    p_endpoint: subscription.endpoint, p_owner_token: owner,
  });
  return {
    permission,
    subscription: error ? 'unknown' : !data?.active ? 'inactive'
      : SRIVARI_TEMPLES.every(temple => data.temples?.includes(temple)) ? 'enabled' : 'needs-update',
    canEnable: Boolean(VAPID_PUBLIC_KEY),
    hasSubscription: true,
  };
}

export async function subscribeToWebPush(client) {
  if (!canConfigureNotifications()) throw new Error('Notifications are unavailable on this browser.');
  // Request permission before asynchronous setup so an explicit click keeps its activation.
  let permission = Notification.permission;
  if (permission === 'default') permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Allow notifications in your browser settings to enable Web Push.');

  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) await navigator.serviceWorker.register('/sw.js');
  const ready = await navigator.serviceWorker.ready;
  return changeSubscription(() => savePushSubscription({
    client, manager: ready.pushManager, owners,
    applicationServerKey: applicationServerKey(), temples: SRIVARI_TEMPLES,
  }));
}

export async function unsubscribeFromWebPush(client) {
  if (!supportsPush()) throw new Error('Web Push is unavailable on this browser.');
  const registration = await navigator.serviceWorker.getRegistration();
  if (registration) await changeSubscription(() => disablePushSubscription({ client, manager: registration.pushManager, owners }));
}
