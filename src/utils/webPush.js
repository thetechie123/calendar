import { disablePushSubscription, savePushSubscription } from "./ownedPushSubscription.js";
import { forgetPushOwner, getOrCreatePushOwner, getPushOwner } from "./pushOwnershipStore.js";

const owners = { get: getPushOwner, getOrCreate: getOrCreatePushOwner, forget: forgetPushOwner };
const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY?.trim();
const SRIVARI_TEMPLES = ['tirumala-main'];

function supportsPush() {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator &&
    'PushManager' in window && 'Notification' in window;
}

export function canConfigureNotifications() {
  return supportsPush() && Boolean(VAPID_PUBLIC_KEY);
}

function applicationServerKey() {
  const padded = VAPID_PUBLIC_KEY.padEnd(Math.ceil(VAPID_PUBLIC_KEY.length / 4) * 4, '=');
  return Uint8Array.from(window.atob(padded.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
}

export async function getWebPushStatus(client) {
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
  // The Enable button calls this before any other asynchronous work.
  let permission = Notification.permission;
  if (permission === 'default') permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Allow notifications in your browser settings to enable Web Push.');

  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) await navigator.serviceWorker.register('/sw.js');
  const ready = await navigator.serviceWorker.ready;
  return savePushSubscription({
    client, manager: ready.pushManager, owners,
    applicationServerKey: applicationServerKey(), temples: SRIVARI_TEMPLES,
  });
}

export async function unsubscribeFromWebPush(client) {
  if (!supportsPush()) throw new Error('Web Push is unavailable on this browser.');
  const registration = await navigator.serviceWorker.getRegistration();
  if (registration) await disablePushSubscription({ client, manager: registration.pushManager, owners });
}
