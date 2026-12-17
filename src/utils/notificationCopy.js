// Keep the public feed's database constraint aligned with this rule.
export function canUseEnglishAnnouncementCopy(value) {
  return typeof value === 'string' && /[A-Za-z]/.test(value) &&
    !/[^ -~\t\r\n‘’“”–—…₹]/u.test(value);
}

export function getNotificationEventTitle(event) {
  // Both the calendar and Supabase event records use "title" for English.
  const title = typeof event?.title === 'string' ? event.title.trim() : '';
  return /\p{Script=Latin}/u.test(title) && !/(?=\p{Letter})\P{Script=Latin}/u.test(title)
    ? title : 'Calendar event';
}
