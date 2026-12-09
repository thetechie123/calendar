import { useEffect, useState } from 'react';
import { isRetiredEvent } from '../utils/retiredEvents.js';
import { eventNotificationPath, getReminderStart, getReminderTime } from '../utils/eventNotifications.js';
import { recordNotification } from '../utils/notificationHistory.js';
import { getNotificationEventTitle } from '../utils/notificationCopy.js';
import { toast } from '../utils/toast.js';

const STORAGE_KEY = 'tirumala_verse_reminders';
const REMINDERS_CHANGED = 'tirumala-reminders-changed';
const MAX_TIMER_DELAY = 2_100_000_000;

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

async function requestNotificationPermission() {
  if (typeof Notification === 'undefined') return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') return false;
  try {
    return await Notification.requestPermission() === 'granted';
  } catch {
    return false;
  }
}

function fireNotification({ title, body, eventId, eventDate }) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    const notification = new Notification('🛕 Reminder: ' + title, { body, icon: '/favicon.ico', badge: '/favicon.ico' });
    const path = eventNotificationPath(eventId, eventDate);
    if (path) notification.onclick = () => {
      window.focus();
      window.location.assign(path);
    };
  } catch {
    // Some browsers disable the Notification constructor.
  }
}

// One scheduler per app, independent of which calendar cards happen to be mounted.
export function useEventReminderScheduler(events, enabled) {
  useEffect(() => {
    if (!enabled) return;
    const byId = new Map(events.map(event => [String(event.id), event]));
    const timers = new Map();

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
        const event = byId.get(id);
        const start = getReminderStart(event);
        if (start != null && pending.remindAt < start && Date.now() < pending.remindAt) {
          arm(id, pending);
          return;
        }
        delete reminders[id];
        if (saveReminders(reminders) && start != null && Date.now() < start && pending.remindAt < start) {
          const entry = {
            id: `reminder:${id}:${pending.remindAt}`,
            kind: 'reminder',
            title: getNotificationEventTitle(event),
            body: 'Your scheduled reminder is due.',
            eventId: id,
            eventDate: event.startDate ?? event.start_date,
            timestamp: Date.now(),
          };
          fireNotification(entry);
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
        const event = byId.get(id);
        const start = event ? getReminderStart(event, now) : null;
        if (isRetiredEvent({ id }) || !Number.isFinite(reminder?.remindAt) || reminder.remindAt < now
          || (event && (start == null || reminder.remindAt >= start))
          || (reminder?.startsAt != null && reminder.startsAt <= now)) {
          delete reminders[id];
          discarded = true;
        }
      }
      if (discarded) {
        saveReminders(reminders);
        return;
      }
      for (const [id, reminder] of Object.entries(reminders)) {
        if (byId.has(id)) arm(id, reminder);
      }
    }

    const unobserve = observeReminders(refresh);
    refresh();
    return () => {
      unobserve();
      clearTimers();
    };
  }, [events, enabled]);
}

export function cancelEventReminder(id) {
  const reminders = loadReminders();
  if (!Object.hasOwn(reminders, id)) return true;
  delete reminders[id];
  return saveReminders(reminders);
}

export function useUpcomingReminders(events) {
  const [reminders, setReminders] = useState(loadReminders);
  useEffect(() => observeReminders(() => setReminders(loadReminders())), []);
  const byId = new Map(events.map(event => [String(event.id), event]));
  const now = Date.now();
  return Object.entries(reminders).flatMap(([id, reminder]) => {
    if (!Number.isFinite(reminder?.remindAt) || reminder.remindAt < now || isRetiredEvent({ id })) return [];
    const event = byId.get(id);
    const start = event ? getReminderStart(event, now) : reminder.startsAt;
    if (event && (start == null || reminder.remindAt >= start)) return [];
    return [{
      id,
      remindAt: reminder.remindAt,
      title: getNotificationEventTitle(event),
      eventDate: event?.startDate ?? event?.start_date ?? reminder.eventDate,
    }];
  }).sort((a, b) => a.remindAt - b.remindAt);
}

export default function useRemindMe(event) {
  const eventId = event?.id != null ? String(event.id) : null;
  const [isReminded, setIsReminded] = useState(() => Boolean(eventId && Object.hasOwn(loadReminders(), eventId)));

  useEffect(() => {
    const refresh = () => setIsReminded(Boolean(eventId && Object.hasOwn(loadReminders(), eventId)));
    const unobserve = observeReminders(refresh);
    refresh();
    return unobserve;
  }, [eventId]);

  async function toggleReminder() {
    if (!eventId) return;
    const reminders = loadReminders();
    if (Object.hasOwn(reminders, eventId)) {
      if (!cancelEventReminder(eventId)) toast.error('Could not cancel the reminder.');
      return;
    }

    if (getReminderStart(event) == null) return;
    const permissionGranted = await requestNotificationPermission();
    const now = Date.now();
    const start = getReminderStart(event, now);
    const remindAt = start == null ? null : getReminderTime(start, now);
    if (remindAt == null) return;

    const current = loadReminders();
    const reminder = {
      title: getNotificationEventTitle(event),
      eventDate: event.startDate ?? event.start_date,
      remindAt,
      startsAt: start
    };
    if (!saveReminders({ ...current, [eventId]: reminder })) toast.error('Could not save the reminder.');
    else if (!permissionGranted) toast.info('Reminder saved. It will appear in History while this site is open.');
  }

  return { isReminded, toggleReminder, canRemind: getReminderStart(event) != null };
}
