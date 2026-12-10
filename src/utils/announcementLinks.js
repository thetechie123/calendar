import { eventNotificationPath } from './eventNotifications.js';

export function isAnnouncementId(id) {
  return typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
}

export function announcementPath(id) {
  return isAnnouncementId(id) ? '/calendar?announcement=' + id : '/calendar';
}

export function announcementPushPath({ id, event_id, event_date }) {
  const event = eventNotificationPath(event_id, event_date);
  return event && isAnnouncementId(id) ? event + '&announcement=' + id : announcementPath(id);
}
