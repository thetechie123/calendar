import React, { useRef, useState } from 'react';
import { isCalendarDate } from '../../utils/eventNotifications.js';
import { canUseEnglishAnnouncementCopy, getNotificationEventTitle } from '../../utils/notificationCopy.js';
import { supabase } from '../../utils/supabaseClient';
import { toast } from '../../utils/toast.js';

const field = 'w-full rounded-lg border border-[var(--border-gold)] bg-[var(--bg-main)] p-2 text-[var(--text-main)]';

export default function AdminAnnouncementForm({ events = [] }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [englishReviewed, setEnglishReviewed] = useState(false);
  const [eventId, setEventId] = useState('');
  const publishing = useRef(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState(null);
  const eligible = events.filter(event => isCalendarDate(event.startDate));
  const event = eligible.find(item => String(item.id) === eventId);
  const validCopy = canUseEnglishAnnouncementCopy(title) && canUseEnglishAnnouncementCopy(body);
  const canPublish = validCopy && englishReviewed && (!eventId || event);

  async function publish(submitEvent) {
    submitEvent.preventDefault();
    if (publishing.current || !canPublish) return;
    publishing.current = true;
    setPending(true);
    setResult(null);
    try {
      const { error } = await supabase.rpc('publish_public_notification', {
        p_title: title.trim(), p_body: body.trim(),
        p_event_id: eventId || null, p_event_date: event?.startDate ?? null,
        p_english_reviewed: englishReviewed,
      });
      if (error) throw error;
      setTitle('');
      setBody('');
      setEventId('');
      setEnglishReviewed(false);
      setResult({ message: 'Announcement published.' });
      toast.success('Announcement published.');
    } catch {
      setResult({ error: true, message: 'Could not confirm publication. Check History before trying again.' });
    } finally {
      publishing.current = false;
      setPending(false);
    }
  }

  return (
    <form onSubmit={publish} className="glass-card space-y-3 p-4 text-sm">
      <h3 className="font-serif font-bold">Publish a public announcement</h3>
      <p className="text-[var(--text-muted)]">Publish an English announcement to Notification History for all visitors. This action publishes to the site only.</p>
      <fieldset className="space-y-3" disabled={pending}>
        <label className="block space-y-1"><span>English title</span>
          <input className={field} value={title} onChange={event => {
            setTitle(event.target.value);
            setEnglishReviewed(false);
          }} maxLength={120} required />
        </label>
        <label className="block space-y-1"><span>English message</span>
          <textarea className={field} rows={4} value={body} onChange={event => {
            setBody(event.target.value);
            setEnglishReviewed(false);
          }} maxLength={1200} required />
        </label>
        <label className="block space-y-1"><span>Related calendar event (optional)</span>
          <select className={field} value={eventId} onChange={event => setEventId(event.target.value)}>
            <option value="">No event</option>
            {eligible.map(event => <option key={event.id} value={String(event.id)}>{event.startDate} · {getNotificationEventTitle(event)}</option>)}
          </select>
        </label>
        {title.trim() && body.trim() && !validCopy && (
          <p role="status">Use English letters, numbers, and standard punctuation in both fields.</p>
        )}
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={englishReviewed} disabled={!validCopy}
            onChange={event => setEnglishReviewed(event.target.checked)} className="mt-1" />
          <span>I reviewed the title and message in English.</span>
        </label>
        <button type="submit" className="btn-gold" disabled={!canPublish}>
          {pending ? 'Publishing…' : 'Publish to History'}
        </button>
      </fieldset>
      {result && <p role={result.error ? 'alert' : 'status'}>{result.message}</p>}
    </form>
  );
}
