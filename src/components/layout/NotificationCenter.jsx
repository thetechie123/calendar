import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Bell, CalendarDays, Check, ChevronDown, Clock, Megaphone, RefreshCw, Settings, X } from 'lucide-react';
import { eventNotificationPath, formatNotificationTime } from '../../utils/eventNotifications.js';
import { isModifiedClick } from '../../utils/navigation.js';
import './notification-center.css';

const labels = {
  announcement: 'Announcement', daily: 'In-app daily alert',
  event: 'Tirumala event alert', reminder: 'In-app reminder',
};
const permissionLabels = {
  checking: 'Checking…', default: 'Not yet requested', granted: 'Allowed',
  denied: 'Blocked', unavailable: 'Unavailable',
};
const subscriptionLabels = {
  checking: 'Checking…', disabled: 'Disabled', enabled: 'Enabled',
  legacy: 'Legacy subscription', inactive: 'Inactive', unknown: 'Could not check',
  unsupported: 'Unavailable',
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

function HistoryItem({ entry, markRead, onEvent }) {
  const Icon = entry.kind === 'announcement' ? Megaphone : entry.kind === 'reminder' ? Clock : CalendarDays;
  return (
    <li className="notification-item" data-unread={entry.unread}>
      <span className="notification-kind"><Icon aria-hidden="true" size={17} /></span>
      <div className="min-w-0 flex-1">
        <div className="notification-meta">
          <span>{labels[entry.kind]}</span>
          <time dateTime={new Date(entry.timestamp).toISOString()}>{formatNotificationTime(entry.timestamp)}</time>
        </div>
        {entry.kind === 'announcement' ? (
          <details onToggle={event => {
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
  const { permission, subscription, canEnable, busy, feedback, changePush, refreshStatus } = settings;
  const subscribed = ['enabled', 'legacy', 'inactive'].includes(subscription);
  return (
    <section className="notification-settings" aria-label="Notification settings">
      <h3 className="font-bold">Web Push</h3>
      <p>Receive Tirumala main-temple alerts on this device, even when this site is closed.</p>
      <dl>
        <div><dt>Browser permission</dt><dd>{permissionLabels[permission]}</dd></div>
        <div><dt>Subscription</dt><dd>{subscriptionLabels[subscription]}</dd></div>
      </dl>
      {subscription === 'legacy' && <p>Renew to replace your older subscription with one managed by this device.</p>}
      {permission === 'denied' && <p>Allow notifications in your browser settings to enable Web Push.</p>}
      {subscription === 'unsupported' && <p>Web Push is unavailable on this browser.</p>}
      <div className={actions}>
        {canEnable && permission !== 'denied' && !['enabled', 'checking', 'unknown'].includes(subscription) && (
          <button type="button" className="notification-primary" disabled={busy} onClick={() => changePush(true)}>
            {subscription === 'legacy' ? 'Renew subscription' : 'Enable Web Push'}
          </button>
        )}
        {subscribed && <button type="button" disabled={busy} onClick={() => changePush(false)}>Disable Web Push</button>}
        {subscription === 'unknown' && <button type="button" disabled={busy} onClick={refreshStatus}>Check again</button>}
      </div>
      {busy && <p role="status">Updating Web Push…</p>}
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
        <p>Enable Web Push for main-temple updates on this device.</p>
      </div>
      <div className={actions}>
        <button className="notification-primary" type="button" disabled={settings.busy}
          onClick={() => settings.changePush(true, true)}>Enable Web Push</button>
        <button type="button" disabled={settings.busy} onClick={settings.dismissPrompt}>Not now</button>
      </div>
    </section>
  );
}

export default function NotificationCenter({
  history, settings, reminders, onCancelReminder, onEvent, onDismiss, desktopBellRef,
}) {
  const dialogRef = useRef(null);
  const tabsRef = useRef({});
  const panelRef = useRef(null);
  const [tab, setTab] = useState('history');
  const [showSettings, setShowSettings] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [reminderFeedback, setReminderFeedback] = useState(null);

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
                      setConfirmClear(false);
                      panelRef.current.focus();
                    }}>Clear history now</button>
                  </div>
                </div>
              )}
              {history.loading && <p className="notification-status" role="status">Loading announcements…</p>}
              {history.error && <p className="notification-status" role="alert">Could not load announcements. Try refreshing history.</p>}
              {history.history.length > 0 ? (
                <ul className="notification-list">
                  {history.history.map(entry => <HistoryItem key={entry.id} entry={entry}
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
                    <div className={actions + ' mt-1'}>
                      <button type="button" onClick={() => {
                        if (onCancelReminder(reminder.id)) {
                          setReminderFeedback({ message: 'Reminder canceled.' });
                          panelRef.current.focus();
                        } else {
                          setReminderFeedback({ message: 'Could not cancel the reminder.', error: true });
                        }
                      }}>Cancel reminder<span className="sr-only"> for {reminder.title}</span></button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <div className="notification-empty"><Clock aria-hidden="true" size={23} />
              <p>No upcoming reminders.</p><p>Choose Remind Me on a calendar event to add one.</p>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
