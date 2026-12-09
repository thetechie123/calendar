import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../utils/supabaseClient';
import { fetchPublicNotifications } from '../utils/publicNotifications.js';
import {
  combineNotificationHistory, HISTORY_CHANGED, HISTORY_ENTRY_PREFIX, HISTORY_STATE_PREFIX,
  persistHistoryState, readHistoryStorage, readPushHistory,
} from '../utils/notificationHistory.js';

export default function useNotificationHistory(open, announcementId) {
  const [stored, setStored] = useState(() => readHistoryStorage(window));
  const [memoryEntries, setMemoryEntries] = useState(new Map());
  const [memoryStates, setMemoryStates] = useState(new Map());
  const [pushEntries, setPushEntries] = useState([]);
  const [feed, setFeed] = useState({ notices: [], loading: true, error: false });
  const [refreshVersion, setRefreshVersion] = useState(0);
  const refresh = useCallback(() => setRefreshVersion(version => version + 1), []);

  useEffect(() => {
    const onEntry = event => {
      setMemoryEntries(previous => new Map(previous).set(event.detail.id, event.detail));
    };
    const onStorage = event => {
      if (event.key === null || event.key.startsWith(HISTORY_ENTRY_PREFIX) ||
        event.key.startsWith(HISTORY_STATE_PREFIX)) {
        setStored(readHistoryStorage(window));
        setMemoryStates(new Map());
        if (event.key === null) setMemoryEntries(new Map());
      }
    };
    let cancelled = false;
    const loadPush = async () => {
      const entries = await readPushHistory(window);
      if (!cancelled) setPushEntries(entries);
    };
    const onPush = event => {
      if (event.data?.type === 'notification-history-changed') void loadPush();
    };
    void loadPush();
    window.addEventListener(HISTORY_CHANGED, onEntry);
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', loadPush);
    navigator.serviceWorker?.addEventListener?.('message', onPush);
    return () => {
      cancelled = true;
      window.removeEventListener(HISTORY_CHANGED, onEntry);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', loadPush);
      navigator.serviceWorker?.removeEventListener?.('message', onPush);
    };
  }, []);

  useEffect(() => {
    window.addEventListener('online', refresh);
    return () => window.removeEventListener('online', refresh);
  }, [refresh]);

  useEffect(() => {
    const controller = new AbortController();
    setFeed(previous => ({ ...previous, loading: true, error: false }));
    fetchPublicNotifications(supabase, controller.signal).then(notices => {
      if (!controller.signal.aborted) setFeed({ notices, loading: false, error: false });
    }).catch(() => {
      if (!controller.signal.aborted) setFeed(previous => ({ ...previous, loading: false, error: true }));
    });
    return () => controller.abort();
  }, [refreshVersion]);

  useEffect(() => {
    if (open) refresh();
  }, [open, refresh]);

  const { history, linkedAnnouncement } = useMemo(() => {
    const states = new Map([...stored.states, ...memoryStates]);
    for (const [id, state] of stored.states) {
      if (state === 'hidden') states.set(id, state);
    }
    const entries = [
      ...stored.entries.values(), ...memoryEntries.values(), ...pushEntries, ...feed.notices,
    ];
    const linked = announcementId && entries.findLast(entry => entry.id === 'announcement:' + announcementId);
    return {
      history: combineNotificationHistory(entries, states),
      linkedAnnouncement: linked ? { ...linked, unread: !states.has(linked.id) } : null,
    };
  }, [stored, memoryEntries, memoryStates, pushEntries, feed.notices, announcementId]);

  function updateState(ids, state) {
    persistHistoryState(window, ids, state);
    setMemoryStates(previous => {
      const next = new Map(previous);
      for (const id of ids) {
        if (next.get(id) !== 'hidden') next.set(id, state);
      }
      return next;
    });
  }

  return {
    history,
    linkedAnnouncement,
    unreadCount: history.filter(entry => entry.unread).length,
    loading: feed.loading,
    error: feed.error,
    refresh,
    markRead: id => updateState([id], 'read'),
    markAllRead: () => updateState(history.filter(entry => entry.unread).map(entry => entry.id), 'read'),
    clearHistory: () => updateState(history.map(entry => entry.id), 'hidden'),
  };
}
