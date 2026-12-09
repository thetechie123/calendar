import React, { useCallback, useEffect, useRef, useState } from 'react';
import { isAnnouncementId } from '../../utils/announcementLinks.js';
import { formatNotificationTime, isCalendarDate } from '../../utils/eventNotifications.js';
import { canUseEnglishAnnouncementCopy, getNotificationEventTitle } from '../../utils/notificationCopy.js';
import { supabase } from '../../utils/supabaseClient';

const field = 'w-full rounded-lg border border-[var(--border-gold)] bg-[var(--bg-main)] p-2 text-[var(--text-main)]';
const button = 'rounded-lg border border-[var(--border-gold)] px-3 py-2 disabled:opacity-50';
const sessionKey = 'tirumala_active_announcement';

function getActiveId() {
  try {
    const id = sessionStorage.getItem(sessionKey);
    return isAnnouncementId(id) ? id : null;
  } catch {
    return null;
  }
}

function rememberActiveId(id) {
  try {
    if (id) sessionStorage.setItem(sessionKey, id);
    else sessionStorage.removeItem(sessionKey);
  } catch {
    // The current form still holds its ID if session storage is unavailable.
  }
}

function publicationLabel(item) {
  if (!item.publication_mode) return 'Draft';
  if (!item.published_at) return 'Withdrawn';
  if (item.publication_mode === 'history') return 'History only';
  switch (item.push_status) {
    case 'pending': return item.retry_version > 0 ? 'Retry queued' : 'Web Push queued';
    case 'dispatching': return 'Sending Web Push';
    case 'completed': return item.success_count > 0 ? 'Delivered to push service' : 'No eligible subscribers';
    case 'failed': return item.retryable_count > 0 ? 'Retry available'
      : item.unknown_count > 0 ? 'Delivery unconfirmed' : 'Delivery failed';
    default: return 'Delivery status unavailable';
  }
}

export default function AdminAnnouncementForm({ events = [] }) {
  const [activeId, setActiveId] = useState(getActiveId);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [eventId, setEventId] = useState('');
  const [revision, setRevision] = useState(0);
  const [englishReviewed, setEnglishReviewed] = useState(false);
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [ready, setReady] = useState(false);
  const [items, setItems] = useState([]);
  const [message, setMessage] = useState(null);
  const [listError, setListError] = useState(false);
  const inFlight = useRef(false);
  const selectedRef = useRef(activeId);
  const initialLoad = useRef(false);
  const listRequest = useRef(0);
  const selected = items.find(row => row.id === activeId);
  const eventsWithDate = events.filter(event => isCalendarDate(event.startDate));
  const event = eventsWithDate.find(item => String(item.id) === eventId);
  const validCopy = canUseEnglishAnnouncementCopy(title) && canUseEnglishAnnouncementCopy(body);
  const canSave = validCopy && (!eventId || event) && !selected?.publication_mode;
  const canPublish = canSave && englishReviewed;

  function select(item) {
    const id = item?.id ?? null;
    selectedRef.current = id;
    rememberActiveId(id);
    setActiveId(id);
    setTitle(item?.title ?? '');
    setBody(item?.body ?? '');
    setEventId(item?.event_id ?? '');
    setRevision(item?.revision ?? 0);
    setEnglishReviewed(false);
    setConfirming(false);
    setMessage(null);
  }

  const refresh = useCallback(async () => {
    const request = ++listRequest.current;
    try {
      const { data, error } = await supabase.rpc('list_notification_announcements');
      if (error || !Array.isArray(data)) throw new Error('Announcement list unavailable');
      const id = selectedRef.current;
      if (id && !data.some(item => item.id === id)) {
        const specific = await supabase.rpc('list_notification_announcements', { p_id: id });
        if (specific.error) throw specific.error;
        data.unshift(...(specific.data || []));
      }
      if (request !== listRequest.current) return data;
      setItems(data);
      setListError(false);
      if (!initialLoad.current) {
        const restored = data.find(row => row.id === selectedRef.current);
        if (restored) {
          setTitle(restored.title);
          setBody(restored.body);
          setEventId(restored.event_id ?? '');
          setRevision(restored.revision);
        }
        initialLoad.current = true;
        setReady(true);
      }
      return data;
    } catch {
      if (request === listRequest.current) setListError(true);
      return null;
    }
  }, []);

  useEffect(() => {
    void refresh();
    const interval = setInterval(() => void refresh(), 5000);
    return () => {
      clearInterval(interval);
      listRequest.current++;
    };
  }, [refresh]);

  async function save(action) {
    if (inFlight.current || (action === 'draft' ? !canSave : !canPublish)) return;
    const id = selectedRef.current ?? crypto.randomUUID();
    selectedRef.current = id;
    setActiveId(id);
    rememberActiveId(id);
    inFlight.current = true;
    setPending(true);
    setConfirming(false);
    setMessage(null);
    try {
      const { error } = await supabase.rpc('save_notification_announcement', {
        p_id: id, p_revision: revision, p_title: title.trim(), p_body: body.trim(),
        p_event_id: eventId || null, p_event_date: event?.startDate ?? null,
        p_action: action, p_english_reviewed: englishReviewed,
      });
      if (error) throw error;
      const rows = await refresh();
      const saved = rows?.find(item => item.id === id);
      if (saved) setRevision(saved.revision);
      setMessage(saved
        ? { text: saved.publication_mode ? 'Announcement published. ' + publicationLabel(saved) + '.' : 'Draft saved.' }
        : { text: 'Announcement saved. Refresh to check its status.' });
    } catch {
      // Keep the ID so an ambiguous response can be retried without queuing another dispatch.
      setMessage({ error: true, text: 'Could not confirm the change. Refresh the list or retry this announcement.' });
      await refresh();
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  async function retry(item) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setMessage(null);
    try {
      const { data, error } = await supabase.rpc('retry_notification_announcement', {
        p_id: item.id, p_retry_version: item.retry_version,
      });
      if (error) throw error;
      setMessage({ text: data ? 'Retry queued for eligible failed attempts.' : 'Delivery status has changed. Check the announcement below.' });
      await refresh();
    } catch {
      setMessage({ error: true, text: 'Could not confirm the retry. Refresh the list to check its status.' });
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <section className="glass-card space-y-4 p-4 text-sm" lang="en">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-serif font-bold">Publish a public announcement</h3>
        <button type="button" className={button} disabled={pending || !ready} onClick={() => select(null)}>New announcement</button>
      </div>
      <form onSubmit={submit => {
        submit.preventDefault();
        if (canPublish && !pending) setConfirming(true);
      }}>
        <fieldset className="space-y-3" disabled={pending || !ready || Boolean(selected?.publication_mode)}>
          <label className="block space-y-1"><span>English title</span>
            <input className={field} value={title} onChange={input => {
              setTitle(input.target.value);
              setEnglishReviewed(false);
              setConfirming(false);
            }} maxLength={120} required />
          </label>
          <label className="block space-y-1"><span>English message</span>
            <textarea className={field} rows={4} value={body} onChange={input => {
              setBody(input.target.value);
              setEnglishReviewed(false);
              setConfirming(false);
            }} maxLength={1200} required />
          </label>
          <label className="block space-y-1"><span>Related calendar event (optional)</span>
            <select className={field} value={eventId} onChange={input => {
              setEventId(input.target.value);
              setConfirming(false);
            }}>
              <option value="">No event</option>
              {eventId && !event && <option value={eventId}>Unavailable calendar event</option>}
              {eventsWithDate.map(item => <option key={item.id} value={String(item.id)}>
                {item.startDate} · {getNotificationEventTitle(item)}
              </option>)}
            </select>
          </label>
          {title.trim() && body.trim() && !validCopy && (
            <p role="status">Use English letters, numbers, and standard punctuation in both fields.</p>
          )}
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={englishReviewed} disabled={!validCopy}
              onChange={input => { setEnglishReviewed(input.target.checked); setConfirming(false); }} className="mt-1" />
            <span>I reviewed the title and message in English.</span>
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn-gold disabled:opacity-50" disabled={!canPublish || confirming}>Publish &amp; notify</button>
            <button type="button" className={button} disabled={!canPublish} onClick={() => save('history')}>Publish to History only</button>
            <button type="button" className={button} disabled={!canSave} onClick={() => save('draft')}>Save draft</button>
          </div>
          {confirming && (
            <div role="group" aria-label="Confirm announcement publication" className="space-y-2 rounded-lg border border-[var(--border-gold)] p-3">
              <p>Publish this announcement to History and queue Web Push for active subscribers?</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-gold" onClick={() => save('notify')}>Confirm publish &amp; notify</button>
                <button type="button" className={button} onClick={() => setConfirming(false)}>Cancel</button>
              </div>
            </div>
          )}
        </fieldset>
      </form>
      {message && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-bold">Drafts and delivery status</h4>
        <button className={button} type="button" disabled={pending} onClick={refresh}>Refresh status</button>
      </div>
      {listError ? <p role="alert">Could not load announcement status.</p> : !ready ? <p role="status">Loading announcements…</p> :
        items.length === 0 && <p>No announcements yet.</p>}
      <ul className="space-y-2">
        {items.map(item => (
          <li className="space-y-1 rounded-lg border border-[var(--border-gold)] p-2.5" key={item.id}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold [overflow-wrap:anywhere]">{item.title}</span>
              <span>{publicationLabel(item)}</span>
            </div>
            {item.published_at && <time className="block text-xs" dateTime={item.published_at}>{formatNotificationTime(Date.parse(item.published_at))}</time>}
            {item.publication_mode === 'notify' && (
              <p className="text-xs text-[var(--text-muted)]">
                {item.success_count} accepted by the push service · {item.failure_count + item.deactivated_count} failed
                {' · '}{item.retryable_count} eligible for retry · {item.unknown_count} unconfirmed · {item.skipped_count} skipped
              </p>
            )}
            {!item.publication_mode && (
              <button type="button" className={button} disabled={pending} onClick={() => select(item)}>Edit draft<span className="sr-only"> {item.title}</span></button>
            )}
            {item.published_at && item.push_status === 'failed' && item.retryable_count > 0 && (
              <button type="button" className={button} disabled={pending} onClick={() => retry(item)}>Retry failed attempts<span className="sr-only"> for {item.title}</span></button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
