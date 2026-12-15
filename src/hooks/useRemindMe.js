import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { isRetiredEvent } from '../utils/retiredEvents.js';
import { getEventStartInstant, getReminderStart, getReminderTime, getReminderUnavailableReason, isCalendarDate, REMINDER_MINIMUM_MS } from '../utils/eventNotifications.js';
import { recordNotification } from '../utils/notificationHistory.js';
import { getNotificationEventTitle } from '../utils/notificationCopy.js';
import { toast } from '../utils/toast.js';
import { supabase } from '../utils/supabaseClient.js';
import { ownedReminderRequest } from '../utils/webPush.js';

const STORAGE_KEY = 'tirumala_verse_reminders';
const REMINDERS_CHANGED = 'tirumala-reminders-changed';
const MAX_TIMER_DELAY = 2_100_000_000;
const SERVER_CHANGED = 'tirumala-server-reminders-changed';

export const RemindersContext = createContext(null);

function eventOccurrence(event) {
  const first = event?.startDate ?? event?.start_date;
  const last = event?.endDate ?? event?.end_date ?? first;
  const day = event?.calendarDate;
  return isCalendarDate(day) && day >= first && day <= last ? day : first;
}

function loadReminders() {
  try {
    const reminders = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return reminders && typeof reminders === 'object' && !Array.isArray(reminders) ? reminders : {};
  } catch {
    return {};
  }
}

function saveReminders(reminders) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(reminders));
    window.dispatchEvent(new Event(REMINDERS_CHANGED));
    return true;
  } catch {
    return false;
  }
}

function observeReminders(refresh) {
  const onStorage = event => {
    if (event.key === STORAGE_KEY || event.key === null) refresh();
  };
  window.addEventListener(REMINDERS_CHANGED, refresh);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(REMINDERS_CHANGED, refresh);
    window.removeEventListener('storage', onStorage);
  };
}

// One scheduler per app, independent of which calendar cards happen to be mounted.
export function useEventReminderScheduler(events, enabled, serverReminders) {
  useEffect(() => {
    if (!enabled) return;
    const byId = new Map(events.map(event => [String(event.id), event]));
    const timers = new Map();
    const covered = (eventId, date) => serverReminders.some(row => row.eventId === eventId && row.eventDate === date);

    function clearTimers() {
      timers.forEach(clearTimeout);
      timers.clear();
    }

    function arm(id, reminder) {
      const delay = Math.max(0, reminder.remindAt - Date.now());
      timers.set(id, setTimeout(() => {
        const reminders = loadReminders();
        const pending = reminders[id];
        if (!pending || pending.remindAt !== reminder.remindAt) return;
        const eventId = pending.eventId ?? id;
        const event = byId.get(eventId);
        const eventDate = pending.eventDate ?? eventOccurrence(event);
        const start = getReminderStart(event, Date.now(), eventDate);
        if (Date.now() < pending.remindAt) {
          arm(id, pending);
          return;
        }
        delete reminders[id];
        if (saveReminders(reminders) && start != null && start === pending.startsAt
          && !covered(eventId, eventDate)) {
          const entry = {
            id: `reminder:${id}:${pending.remindAt}`,
            kind: 'reminder',
            title: getNotificationEventTitle(event),
            body: 'Your scheduled reminder is due.',
            eventId,
            eventDate,
            timestamp: Date.now(),
          };
          recordNotification(entry);
        }
      }, Math.min(delay, MAX_TIMER_DELAY)));
    }

    function refresh() {
      clearTimers();
      const now = Date.now();
      const reminders = loadReminders();
      let discarded = false;
      for (const [id, reminder] of Object.entries(reminders)) {
        const eventId = reminder?.eventId ?? id;
        const event = byId.get(eventId);
        const date = reminder?.eventDate ?? eventOccurrence(event);
        const start = getEventStartInstant(event, date);
        if (isRetiredEvent({ id: eventId }) || covered(eventId, date) || reminder?.policy !== 2
          || !Number.isFinite(reminder?.remindAt) || (event && !getReminderStart(event, now, date))
          || (reminder.startsAt < now + REMINDER_MINIMUM_MS && !event)) {
          delete reminders[id];
          discarded = true;
        } else if (event && start !== reminder.startsAt) {
          reminders[id] = { ...reminder, startsAt: start, remindAt: getReminderTime(start, now) };
          discarded = true;
        }
      }
      if (discarded) {
        saveReminders(reminders);
        return;
      }
      for (const [id, reminder] of Object.entries(reminders)) {
        if (byId.has(reminder.eventId ?? id)) arm(id, reminder);
      }
    }

    const unobserve = observeReminders(refresh);
    refresh();
    return () => {
      unobserve();
      clearTimers();
    };
  }, [events, enabled, serverReminders]);
}

function cancelLocalReminder(id) {
  const reminders = loadReminders();
  if (!Object.hasOwn(reminders, id)) return true;
  delete reminders[id];
  return saveReminders(reminders);
}

function useLocalReminders(events) {
  const [reminders, setReminders] = useState(loadReminders);
  useEffect(() => observeReminders(() => setReminders(loadReminders())), []);
  const byId = new Map(events.map(event => [String(event.id), event]));
  const now = Date.now();
  return Object.entries(reminders).flatMap(([id, reminder]) => {
    const eventId = reminder?.eventId ?? id;
    if (reminder?.policy !== 2 || !Number.isFinite(reminder.remindAt) || isRetiredEvent({ id: eventId })) return [];
    const event = byId.get(eventId);
    const date = reminder.eventDate ?? eventOccurrence(event);
    const start = event ? getReminderStart(event, now, date) : reminder.startsAt;
    if (!start || start < now + REMINDER_MINIMUM_MS) return [];
    return [{
      id,
      remindAt: reminder.remindAt,
      title: getNotificationEventTitle(event ?? reminder),
      eventId,
      eventDate: date,
      local: true,
    }];
  }).sort((a, b) => a.remindAt - b.remindAt);
}

export function usePersonalReminders(events, settings, open) {
  const local = useLocalReminders(events);
  const [server, setServer] = useState([]);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const version = useRef(0);
  const channel = useRef(null);
  const pending = useRef(new Set());
  const enabled = settings.subscription === 'enabled' && settings.permission === 'granted';
  const uncertain = ['unknown', 'checking', 'needs-update'].includes(settings.subscription) && settings.permission !== 'denied';
  // A pilgrim with browser permission blocked can still see or cancel their existing server reminders.
  const canList = enabled || settings.hasSubscription && ['enabled', 'unknown', 'needs-update'].includes(settings.subscription);

  const refresh = useCallback(async () => {
    const request = ++version.current;
    if (!canList) {
      setServer([]);
      setError(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const rows = await ownedReminderRequest(supabase, 'list');
      if (request !== version.current) return;
      setServer(rows.map(row => ({ ...row, remindAt: Date.parse(row.remindAt) })));
      setError(false);
    } catch {
      if (request === version.current) setError(true);
    } finally {
      if (request === version.current) setLoading(false);
    }
  }, [canList]);

  useEffect(() => {
    void refresh();
    channel.current = typeof BroadcastChannel === 'function' ? new BroadcastChannel(SERVER_CHANGED) : null;
    channel.current?.addEventListener('message', refresh);
    const storage = event => { if (event.key === SERVER_CHANGED || event.key === null) void refresh(); };
    window.addEventListener('storage', storage);
    window.addEventListener('focus', refresh);
    const timer = canList ? setInterval(refresh, 30_000) : null;
    return () => {
      version.current++;
      clearInterval(timer);
      channel.current?.close();
      channel.current = null;
      window.removeEventListener('storage', storage);
      window.removeEventListener('focus', refresh);
    };
  }, [canList, refresh]);

  useEffect(() => { if (open) void refresh(); }, [open, refresh]);

  function publishChange() {
    if (channel.current) channel.current.postMessage('changed');
    else {
      try { localStorage.setItem(SERVER_CHANGED, String(Date.now())); } catch { /* Refresh on focus. */ }
    }
    void refresh();
  }

  async function cancel(reminder) {
    if (pending.current.has(reminder.id)) throw new Error('A reminder change is already in progress.');
    pending.current.add(reminder.id);
    try {
      if (reminder.local) {
        if (!cancelLocalReminder(reminder.id)) throw new Error('Could not cancel the reminder.');
        return;
      }
      const result = await ownedReminderRequest(supabase, 'cancel', { p_id: reminder.id });
      if (result === 'too_late') throw new Error('This reminder has already entered delivery and cannot be canceled.');
      if (result !== 'cancelled') throw new Error('This reminder is no longer available.');
      setServer(rows => rows.filter(row => row.id !== reminder.id));
    } finally {
      pending.current.delete(reminder.id);
      if (!reminder.local) publishChange();
    }
  }

  async function save(event, date) {
    const eventId = String(event.id);
    const key = JSON.stringify([eventId, date]);
    if (pending.current.has(key)) return;
    pending.current.add(key);
    try {
      if (enabled || uncertain) {
        const row = await ownedReminderRequest(supabase, 'save', { p_event_id: eventId, p_day: date });
        if (!['pending', 'claimed', 'sending'].includes(row.status)) {
          throw new Error('This occurrence has already gone through reminder delivery.');
        }
        const localCopy = local.find(item => item.eventId === eventId && item.eventDate === date);
        if (localCopy) cancelLocalReminder(localCopy.id);
        setServer(rows => [...rows.filter(item => item.id !== row.id), { ...row, remindAt: Date.parse(row.remindAt) }]);
        publishChange();
        toast.success('Background reminder saved.');
        return;
      }
      const now = Date.now();
      const startsAt = getReminderStart(event, now, date);
      const remindAt = startsAt == null ? null : getReminderTime(startsAt, now);
      if (remindAt == null) throw new Error('This event is no longer available for reminders.');
      const reminder = { policy: 2, eventId, eventDate: date, remindAt, startsAt, title: getNotificationEventTitle(event) };
      const localId = date === (event.startDate ?? event.start_date) ? eventId : key;
      if (!saveReminders({ ...loadReminders(), [localId]: reminder })) throw new Error('Could not save the reminder.');
      toast.info('In-app reminder saved. Enable Notifications for reminders when the site is closed.');
    } finally {
      pending.current.delete(key);
    }
  }

  const reminders = [...server, ...local.filter(item =>
    !server.some(row => row.eventId === item.eventId && row.eventDate === item.eventDate))]
    .sort((a, b) => a.remindAt - b.remindAt);
  return { reminders, server, enabled, loading, error, refresh, save, cancel };
}

export default function useRemindMe(event) {
  const personal = useContext(RemindersContext);
  const date = eventOccurrence(event);
  const reminder = personal.reminders.find(row => row.eventId === String(event?.id) && row.eventDate === date);

  const start = getEventStartInstant(event, date);
  const [, refreshWindow] = useState(0);
  useEffect(() => {
    let timer;
    function updateAtCutoff() {
      const delay = start - REMINDER_MINIMUM_MS - Date.now() + 1;
      if (delay <= 0) {
        refreshWindow(version => version + 1);
        return;
      }
      timer = setTimeout(updateAtCutoff, Math.min(delay, MAX_TIMER_DELAY));
    }
    if (start != null && start - Date.now() >= REMINDER_MINIMUM_MS) updateAtCutoff();
    return () => clearTimeout(timer);
  }, [start]);
  const unavailableReason = getReminderUnavailableReason(event, date);

  async function toggleReminder() {
    try {
      if (reminder) await personal.cancel(reminder);
      else if (!getReminderUnavailableReason(event, date)) await personal.save(event, date);
    } catch (error) {
      toast.error(error.message);
    }
  }

  return { isReminded: Boolean(reminder), toggleReminder,
    canRemind: !unavailableReason, unavailableReason };
}
