import { STORAGE_KEYS } from '../config/storageKeys.js';

const attempted = new WeakSet();
const nativePicker = 'input:is([type="file"], [type="color"], [type="date"], [type="datetime-local"], [type="month"], [type="time"], [type="week"]), select';

export function needsNotificationHomeScreenApp(browser) {
  const { userAgent, platform, maxTouchPoints, standalone } = browser.navigator;
  const ios = /iPhone|iPad|iPod/.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1);
  return ios && standalone !== true && !browser.matchMedia?.('(display-mode: standalone)').matches;
}

export function rememberNotificationPermissionAttempt(browser) {
  if (attempted.has(browser)) return;
  attempted.add(browser);
  try {
    browser.localStorage.setItem(STORAGE_KEYS.NOTIFICATION_PERMISSION_ATTEMPTED, 'true');
  } catch {
    // Retain the per-page decision when browser storage is unavailable.
  }
}

export function claimFirstNotificationPrompt(browser, event) {
  if (!event.isTrusted || browser.navigator.userActivation?.isActive === false
    || browser.Notification?.permission !== 'default' || attempted.has(browser)) return false;
  // WebKit may consume activation when asking, before a browser-owned click action runs.
  const modifiedClick = event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;
  const usesBrowserAction = event.composedPath().some(node => {
    if (node.matches?.(nativePicker) || node.control?.matches?.(nativePicker)) return true;
    if (!node.matches?.('a[href]')) return false;
    const target = node.target?.toLowerCase();
    return modifiedClick || node.hasAttribute('download') || (target && target !== '_self');
  });
  if (usesBrowserAction) return false;

  try {
    const storage = browser.localStorage;
    // Read at click time so a tab also sees an attempt just made in another tab.
    if (storage.getItem(STORAGE_KEYS.NOTIFICATION_PERMISSION_ATTEMPTED) === 'true'
      || storage.getItem(STORAGE_KEYS.NOTIFICATIONS) === 'false') return false;
  } catch {
    // Fall back to one automatic attempt in this page.
  }

  rememberNotificationPermissionAttempt(browser);
  return true;
}
