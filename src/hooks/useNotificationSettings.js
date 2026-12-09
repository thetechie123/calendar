import { useCallback, useEffect, useRef, useState } from 'react';
import { STORAGE_KEYS } from '../config/storageKeys.js';
import { supabase } from '../utils/supabaseClient';
import { toast } from '../utils/toast.js';
import { getWebPushStatus, subscribeToWebPush, unsubscribeFromWebPush } from '../utils/webPush.js';

function readFlag(key) {
  try { return localStorage.getItem(key) === 'true'; } catch { return false; }
}

function saveFlag(key, value) {
  try { localStorage.setItem(key, String(value)); } catch { /* Keep the in-memory preference. */ }
}

export default function useNotificationSettings(open) {
  const [status, setStatus] = useState({ subscription: 'checking', permission: 'checking' });
  const [dismissed, setDismissed] = useState(() => readFlag(STORAGE_KEYS.PUSH_PROMPT_DISMISSED));
  const [dailyEnabled, setDailyEnabled] = useState(() => readFlag(STORAGE_KEYS.NOTIFICATIONS));
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const requestVersion = useRef(0);
  const pending = useRef(false);

  const refreshStatus = useCallback(async () => {
    const version = ++requestVersion.current;
    let next;
    try {
      next = await getWebPushStatus(supabase);
    } catch {
      next = { subscription: 'unknown', permission: window.Notification?.permission || 'unavailable' };
    }
    if (version === requestVersion.current) setStatus(next);
  }, []);

  useEffect(() => {
    void refreshStatus();
    const onStorage = event => {
      if (event.key === null || event.key === STORAGE_KEYS.NOTIFICATIONS ||
        event.key === STORAGE_KEYS.PUSH_PROMPT_DISMISSED) {
        setDailyEnabled(readFlag(STORAGE_KEYS.NOTIFICATIONS));
        setDismissed(readFlag(STORAGE_KEYS.PUSH_PROMPT_DISMISSED));
        void refreshStatus();
      }
    };
    const serviceWorker = navigator.serviceWorker;
    serviceWorker?.addEventListener?.('controllerchange', refreshStatus);
    window.addEventListener('focus', refreshStatus);
    window.addEventListener('storage', onStorage);
    let permissionStatus;
    let cancelled = false;
    navigator.permissions?.query({ name: 'notifications' }).then(result => {
      if (cancelled) return;
      permissionStatus = result;
      result.addEventListener('change', refreshStatus);
    }).catch(() => {});
    return () => {
      requestVersion.current++;
      cancelled = true;
      permissionStatus?.removeEventListener('change', refreshStatus);
      serviceWorker?.removeEventListener?.('controllerchange', refreshStatus);
      window.removeEventListener('focus', refreshStatus);
      window.removeEventListener('storage', onStorage);
    };
  }, [refreshStatus]);

  useEffect(() => {
    if (open) void refreshStatus();
  }, [open, refreshStatus]);

  const dismissPrompt = () => {
    saveFlag(STORAGE_KEYS.PUSH_PROMPT_DISMISSED, true);
    setDismissed(true);
  };

  async function changePush(enabled, fromPrompt = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      if (enabled) await subscribeToWebPush(supabase);
      else await unsubscribeFromWebPush(supabase);
      saveFlag(STORAGE_KEYS.NOTIFICATIONS, enabled);
      setDailyEnabled(enabled);
      dismissPrompt();
      const message = enabled ? 'Web Push enabled.' : 'Web Push disabled.';
      setFeedback({ message });
      if (fromPrompt) toast.success(message, 2500);
    } catch (error) {
      const permission = window.Notification?.permission;
      const message = enabled && permission !== 'granted'
        ? 'Enable browser notification permission to use Web Push.'
        : 'Could not update Web Push. Check your connection and try again.';
      setFeedback({ message, error: true });
      if (fromPrompt) toast.error(message);
    } finally {
      await refreshStatus();
      pending.current = false;
      setBusy(false);
    }
  }

  return {
    ...status, dailyEnabled, busy, feedback, changePush, dismissPrompt, refreshStatus,
    showPrompt: !dismissed && status.subscription === 'disabled' &&
      status.canEnable && status.permission !== 'denied',
  };
}
