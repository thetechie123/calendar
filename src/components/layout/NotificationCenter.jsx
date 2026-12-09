import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Bell, CalendarDays, Check, ChevronDown, Clock, Megaphone, RefreshCw, Settings, X } from 'lucide-react';
import { eventNotificationPath, formatNotificationTime } from '../../utils/eventNotifications.js';
import { isModifiedClick } from '../../utils/navigation.js';
import './notification-center.css';

const labels = {
  announcement: 'Announcement', daily: 'In-app daily alert',
  event: 'Tirumala event alert', reminder: 'In-app reminder', personal: 'Personal reminder',
};
const tabs = ['history', 'reminders'];
const actions = 'notification-actions';

function EventLink({ entry, onOpen, label = entry.title }) {
  const path = eventNotificationPath(entry.eventId ?? entry.id, entry.eventDate);
  if (!path) return <span className="font-semibold">{label}</span>;
  return (
    <a href={path} className="notification-event-link" onClick={event => {
      if (isModifiedClick(event)) return;
      event.preventDefault();
      onOpen(entry, path);
    }}>
      <span>{label}</span><ArrowUpRight aria-hidden="true" size={16} />
    </a>
  );
}

function HistoryItem({ entry, markRead, onEvent, highlighted }) {
  const Icon = entry.kind === 'announcement' ? Megaphone : ['reminder', 'personal'].includes(entry.kind) ? Clock : CalendarDays;
  return (
    <li className="notification-item" data-unread={entry.unread}>
      <span className="notification-kind"><Icon aria-hidden="true" size={17} /></span>
      <div className="min-w-0 flex-1">
        <div className="notification-meta">
          <span>{labels[entry.kind]}</span>
          <time dateTime={new Date(entry.timestamp).toISOString()}>{formatNotificationTime(entry.timestamp)}</time>
        </div>
        {entry.kind === 'announcement' ? (
          <details open={highlighted || undefined} onToggle={event => {
            if (event.currentTarget.open && entry.unread) markRead(entry.id);
          }}>
            <summary><span>{entry.title}</span><ChevronDown aria-hidden="true" size={16} /></summary>
            <p className="notification-message">{entry.body}</p>
            {eventNotificationPath(entry.eventId, entry.eventDate) && (
              <EventLink entry={entry} label="Open calendar event" onOpen={onEvent} />
            )}
          </details>
        ) : (
          <>
            <EventLink entry={entry} onOpen={(item, path) => {
              markRead(item.id);
              onEvent(item, path);
            }} />
            <p className="notification-message">{entry.body}</p>
          </>
        )}
      </div>
      <button type="button" className="notification-icon"
        aria-label={entry.unread ? 'Mark as read — ' + entry.title : 'Read — ' + entry.title}
        aria-disabled={!entry.unread} title={entry.unread ? 'Mark as read' : 'Read'}
        onClick={() => { if (entry.unread) markRead(entry.id); }}
      ><Check aria-hidden="true" size={17} /></button>
    </li>
  );
}

function PushSettings({ settings }) {
  const { permission, subscription, canEnable, hasSubscription, busy, feedback, changePush } = settings;
  const checking = subscription === 'checking';
  const enabled = subscription === 'enabled' && permission === 'granted';
  const blocked = permission === 'denied';
  const canDisable = enabled || (blocked && hasSubscription);
  return (
    <section className="notification-settings" aria-label="Notification settings">
      <h3 className="font-bold" aria-live="polite">
        {checking ? 'Checking notifications…' : enabled ? 'Notifications On' : 'Notifications Off'}
      </h3>
      <p>Get Srivari Temple alerts and administrator announcements even when this site is closed.</p>
      {canDisable && <p>Disabling notifications cancels background reminders on this device.</p>}
      {blocked && <p>Notifications are blocked. Allow them in your browser settings.</p>}
      {!checking && !blocked && !canEnable && !enabled && <p>Notifications are unavailable on this browser.</p>}
      {subscription === 'unknown' && canEnable && !feedback && <p>Could not check notifications. Try enabling them again.</p>}
      <div className={actions}>
        {canEnable && !checking && !blocked && !enabled && (
          <button type="button" className="notification-primary" disabled={busy} onClick={() => changePush(true)}>
            Enable Notifications
          </button>
        )}
        {canDisable && <button type="button" disabled={busy} onClick={() => changePush(false)}>Disable Notifications</button>}
      </div>
      {busy && <p role="status">Updating notifications…</p>}
      {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
    </section>
  );
}

export function NotificationOptIn({ settings }) {
  if (!settings.showPrompt) return null;
  return (
    <section className="notification-opt-in" lang="en" aria-label="Tirumala alert invitation">
      <Bell aria-hidden="true" size={19} className="shrink-0" />
      <div className="min-w-0 flex-1">
        <h2 className="font-bold">Get Tirumala alerts</h2>
        <p>Receive Srivari Temple alerts and administrator announcements on this device.</p>
      </div>
      <div className={actions}>
        <button className="notification-primary" type="button" disabled={settings.busy}
          onClick={() => settings.changePush(true, true)}>Enable Notifications</button>
        <button type="button" disabled={settings.busy} onClick={settings.dismissPrompt}>Not now</button>
      </div>
    </section>
  );
}

export default function NotificationCenter({
  history, settings, personalReminders, onEvent, onDismiss, desktopBellRef, announcementId,
}) {
  const dialogRef = useRef(null);
  const tabsRef = useRef({});
  const panelRef = useRef(null);
  const [tab, setTab] = useState('history');
  const [showSettings, setShowSettings] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [reminderFeedback, setReminderFeedback] = useState(null);
  const [canceling, setCanceling] = useState(null);
  const { reminders, enabled, loading: remindersLoading, error: remindersError, refresh, cancel } = personalReminders;
  const [clearedLink, setClearedLink] = useState(null);
  const activeLink = announcementId !== clearedLink ? announcementId : null;
  const linked = activeLink ? history.linkedAnnouncement : null;
  const entries = linked ? [linked, ...history.history.filter(entry => entry.id !== linked.id)] : history.history;

  const dismiss = () => {
    dialogRef.current.close();
    onDismiss();
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    const position = () => {
      const anchor = desktopBellRef.current?.getBoundingClientRect();
      if (!anchor?.width) return;
      dialog.style.setProperty('--notification-right', Math.max(12, document.documentElement.clientWidth - anchor.right) + 'px');
      dialog.style.setProperty('--notification-top', anchor.bottom + 8 + 'px');
    };
    position();
    dialog.showModal();
    window.addEventListener('resize', position);
    return () => {
      dialog.close();
      window.removeEventListener('resize', position);
    };
  }, [desktopBellRef]);

  const selectTab = next => {
    setTab(next);
    setConfirmClear(false);
  };

  function moveTabFocus(event) {
    const other = tab === 'history' ? 'reminders' : 'history';
    const target = { ArrowLeft: other, ArrowRight: other, Home: tabs[0], End: tabs[1] }[event.key];
    if (!target) return;
    event.preventDefault();
    selectTab(target);
    tabsRef.current[target]?.focus();
  }

  return (
    <dialog id="notification-center" ref={dialogRef} className="notification-center" lang="en"
      aria-labelledby="notification-center-heading"
      onCancel={event => { event.preventDefault(); dismiss(); }}
      onClick={event => { if (event.target === event.currentTarget) dismiss(); }}
    >
      <div className="notification-shell">
        <div className="notification-top">
          <h2 id="notification-center-heading">{showSettings ? 'Notification settings' : 'Notifications'}</h2>
          <button type="button" className="notification-icon" aria-label="Notification settings" aria-pressed={showSettings}
            onClick={() => { setShowSettings(value => !value); setConfirmClear(false); }}
          ><Settings aria-hidden="true" size={19} /></button>
          <button type="button" autoFocus className="notification-icon" aria-label="Close notifications"
            onClick={dismiss}><X aria-hidden="true" size={20} /></button>
        </div>
        {!showSettings && (
          <div className="notification-tabs" role="tablist" aria-label="Notifications" onKeyDown={moveTabFocus}>
            {tabs.map(value => (
              <button type="button" key={value} ref={node => { tabsRef.current[value] = node; }}
                role="tab" id={'notification-tab-' + value} aria-controls="notification-tab-panel"
                aria-selected={tab === value} tabIndex={tab === value ? 0 : -1} onClick={() => selectTab(value)}
              >
                {value === 'history' ? 'History' : 'My reminders'}
                {value === 'history' && history.unreadCount > 0 && <span>{history.unreadCount}</span>}
              </button>
            ))}
          </div>
        )}
        <div className="notification-content" ref={panelRef} tabIndex={-1} id="notification-tab-panel"
          role={showSettings ? undefined : 'tabpanel'}
          aria-labelledby={showSettings ? undefined : 'notification-tab-' + tab}
        >
          {!showSettings && tab === 'reminders' && !enabled && (
            <p className="notification-status">Enable Notifications for reminders when the site is closed. In-app reminders appear while the site is open.</p>
          )}
          {!showSettings && tab === 'reminders' && remindersLoading && (
            <p className="notification-status" role="status">Loading reminders…</p>
          )}
          {!showSettings && tab === 'reminders' && remindersError && (
            <div className={actions}>
              <p className="notification-status" role="alert">Could not load background reminders.</p>
              <button type="button" onClick={refresh}>Retry</button>
            </div>
          )}
          {!showSettings && tab === 'reminders' && reminderFeedback && (
            <p className="notification-status" role={reminderFeedback.error ? 'alert' : 'status'}>
              {reminderFeedback.message}
            </p>
          )}
          {showSettings ? <PushSettings settings={settings} /> : tab === 'history' ? (
            <>
              <div className={actions + ' mb-2'}>
                <button type="button" aria-disabled={history.unreadCount === 0}
                  onClick={() => { if (history.unreadCount) history.markAllRead(); }}>Mark all as read</button>
                <button type="button" aria-disabled={history.history.length === 0}
                  onClick={() => { if (history.history.length) setConfirmClear(value => !value); }}>Clear history</button>
                <button type="button" className="notification-icon ml-auto" aria-label="Refresh history"
                  aria-disabled={history.loading} onClick={() => { if (!history.loading) history.refresh(); }}
                ><RefreshCw aria-hidden="true" size={17} /></button>
              </div>
              {confirmClear && (
                <div className="notification-clear">
                  <p>Clear notification history on this browser?</p>
                  <div className={actions}>
                    <button type="button" onClick={() => { setConfirmClear(false); panelRef.current.focus(); }}>Keep history</button>
                    <button type="button" className="notification-primary" onClick={() => {
                      history.clearHistory();
                      setClearedLink(announcementId);
                      setConfirmClear(false);
                      panelRef.current.focus();
                    }}>Clear history now</button>
                  </div>
                </div>
              )}
              {history.loading && <p className="notification-status" role="status">Loading announcements…</p>}
              {history.error && <p className="notification-status" role="alert">Could not load announcements. Try refreshing history.</p>}
              {activeLink && !linked && !history.loading && !history.error && (
                <p className="notification-status" role="status">This announcement is no longer available.</p>
              )}
              {entries.length > 0 ? (
                <ul className="notification-list">
                  {entries.map(entry => <HistoryItem key={entry.id} entry={entry} highlighted={entry.id === linked?.id}
                    markRead={history.markRead} onEvent={onEvent} />)}
                </ul>
              ) : !history.loading && (
                <div className="notification-empty"><Bell aria-hidden="true" size={23} /><p>No notifications in your history.</p></div>
              )}
              <span className="sr-only" aria-live="polite">{history.unreadCount} unread notifications</span>
            </>
          ) : reminders.length ? (
            <ul className="notification-list">
              {reminders.map(reminder => (
                <li className="notification-item" key={reminder.id}>
                  <span className="notification-kind"><Clock aria-hidden="true" size={17} /></span>
                  <div className="min-w-0 flex-1">
                    <EventLink entry={reminder} onOpen={onEvent} />
                    <time className="notification-meta" dateTime={new Date(reminder.remindAt).toISOString()}>
                      {formatNotificationTime(reminder.remindAt)}
                    </time>
                    <p className="notification-meta">{reminder.local ? 'In-app reminder' : 'Background reminder'}</p>
                    <div className={actions + ' mt-1'}>
                      <button type="button" aria-disabled={canceling !== null || reminder.status === 'sending'} onClick={async () => {
                        if (canceling !== null || reminder.status === 'sending') return;
                        setCanceling(reminder.id);
                        try {
                          await cancel(reminder);
                          setReminderFeedback({ message: 'Reminder canceled.' });
                          panelRef.current?.focus();
                        } catch (error) {
                          setReminderFeedback({ message: error.message, error: true });
                        } finally {
                          setCanceling(null);
                        }
                      }}>{reminder.status === 'sending' ? 'Sending reminder' : 'Cancel reminder'}<span className="sr-only"> for {reminder.title}</span></button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : !remindersLoading && !remindersError && (
            <div className="notification-empty"><Clock aria-hidden="true" size={23} />
              <p>No upcoming reminders.</p><p>Choose Remind Me on a calendar event to add one.</p>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
