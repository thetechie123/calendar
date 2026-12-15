import { VAIKUNTHA_2026_FESTIVAL } from '../data/vaikunthaDarshan2026.js';
import { getConfirmedStartTime, getISTNowComponents } from './indiaTime.js';
import { isRetiredEvent } from './retiredEvents.js';

export const REMINDER_MINIMUM_MS = 15 * 60_000;
const REMINDER_TARGET_MS = 20 * 60_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isCalendarDate(date) {
  if (typeof date !== 'string' || !DATE.test(date)) return false;
  const midnight = Date.parse(date + 'T00:00:00+05:30');
  return Number.isFinite(midnight) && getISTNowComponents(new Date(midnight)).dateStr === date;
}

export function eventNotificationPath(eventId, date) {
  if (typeof eventId !== 'string' || !eventId.trim() || !isCalendarDate(date)) return null;
  return '/calendar?' + new URLSearchParams({ event: eventId, eventDay: date }).toString();
}

const notificationTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
});

export function formatNotificationTime(time) {
  return notificationTime.format(time) + ' IST';
}

export function normalizeEventFlag(value, fallback) {
  if (value == null) return fallback;
  const normalized = String(value).trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}

export function canUseEventNotifications(event) {
  return Boolean(event?.id && !isRetiredEvent(event)
    && !normalizeEventFlag(event.isCancelled ?? event.is_cancelled, false));
}

export function getEventStartInstant(event, occurrence = event?.calendarDate ?? event?.startDate ?? event?.start_date) {
  const date = event?.startDate ?? event?.start_date;
  const time = getConfirmedStartTime(event);
  if (!time || date !== occurrence || !isCalendarDate(date)) return null;
  return Date.parse(date + 'T' + (time.length === 5 ? time + ':00' : time) + '+05:30');
}

export function getReminderStart(event, now = Date.now(), occurrence) {
  if (!canUseEventNotifications(event)) return null;
  const start = getEventStartInstant(event, occurrence);
  return start != null && start - now >= REMINDER_MINIMUM_MS ? start : null;
}

export function getReminderTime(start, now) {
  if (!Number.isFinite(start) || start - now < REMINDER_MINIMUM_MS) return null;
  return Math.max(start - REMINDER_TARGET_MS, now);
}

export function getReminderUnavailableReason(event, occurrence, now = Date.now()) {
  if (!canUseEventNotifications(event)) return 'This event is unavailable for reminders.';
  const start = getEventStartInstant(event, occurrence);
  if (start == null) return 'A confirmed start time is required.';
  return start - now < REMINDER_MINIMUM_MS ? 'The 15-minute advance reminder window has passed.' : '';
}

export function findDailyAlertEvent(events, now = Date.now()) {
  const today = getISTNowComponents(new Date(now)).dateStr;
  return events.find(event => {
    if (event?.id === VAIKUNTHA_2026_FESTIVAL.id || !canUseEventNotifications(event)
      || !normalizeEventFlag(event.notificationEligible ?? event.notification_eligible, true)) return false;
    const temple = event.templeId ?? event.temple_id;
    const startDate = event.startDate ?? event.start_date;
    const endDate = event.endDate ?? event.end_date ?? startDate;
    if (!startDate || temple !== 'tirumala-main' || today < startDate || today > endDate) return false;
    return event.category !== 'quota-release' || getEventStartInstant(event) > now;
  });
}
