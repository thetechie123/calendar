const CACHE_NAME = 'tirumala-utsavam-v10';
const PUSH_HISTORY_CACHE = 'tirumala-push-history-v1';
const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/manifest.json',
  '/logo-192.png'
];

// Install Event - Pre-cache core app shell & skip waiting immediately
self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS_TO_CACHE);
    })
  );
});

// Activate Event - Purge all old caches and claim clients
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cache) => {
          if (cache !== CACHE_NAME && cache !== PUSH_HISTORY_CACHE) {
            return caches.delete(cache);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Fetch Event
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  // 1. Supabase/API requests → Network Only
  // Live cloud data should never be served from the service-worker cache.
  if (
    url.hostname.endsWith('supabase.co') ||
    url.pathname.startsWith('/rest/')
  ) {
    event.respondWith(fetch(event.request));
    return;
  }

  // 2. HTML navigation → Network First, cache fallback
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' })
        .then((response) => {
          if (response.ok && url.origin === self.location.origin &&
              (url.pathname === '/' || url.pathname === '/index.html')) {
            const copy = response.clone();

            caches.open(CACHE_NAME).then((cache) => {
              cache.put('/index.html', copy);
            });
          }

          return response;
        })
        .catch(() => caches.match('/index.html'))
    );

    return;
  }

  // 3. Static assets → Cache First, network fallback
  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }

      return fetch(event.request).then((networkResponse) => {
        if (networkResponse && networkResponse.ok) {
          const copy = networkResponse.clone();

          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, copy);
          });
        }

        return networkResponse;
      });
    })
  );
});

// ============================================================
// WEB PUSH NOTIFICATION LISTENERS
// ============================================================

const pendingHistoryWrites = new Set();
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function personalReminderPath(payload) {
  const event = payload.event;
  if (!uuidPattern.test(payload.reminderId) || typeof event?.id !== 'string' || !event.id.trim()
    || event.id.length > 180 || !/^\d{4}-\d{2}-\d{2}$/.test(event.date)) return null;
  const day = new Date(event.date + 'T00:00:00Z');
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== event.date) return null;
  return `${self.location.origin}/calendar?event=${encodeURIComponent(event.id)}&eventDay=${event.date}`;
}

async function recordPushHistory(payload) {
  let entry;
  if (payload.type === 'event_reminder' && typeof payload.event?.id === 'string'
    && payload.event.id && /^\d{4}-\d{2}-\d{2}$/.test(payload.event.date)) {
    const { id, date } = payload.event;
    entry = { id: 'event:' + date + ':' + id, kind: 'event', eventId: id, eventDate: date };
  } else if (payload.type === 'event_morning' && /^\d{4}-\d{2}-\d{2}$/.test(payload.event?.date)
    && typeof payload.event?.id === 'string') {
    entry = { id: 'event-morning:' + payload.event.date, kind: 'event',
      eventId: payload.event.id, eventDate: payload.event.date };
  } else if (payload.type === 'personal_reminder') {
    entry = { id: 'reminder:' + payload.reminderId, kind: 'personal', eventId: payload.event.id, eventDate: payload.event.date };
  } else if (payload.type === 'admin_announcement' && uuidPattern.test(payload.announcement?.id)) {
    const { id, eventId, eventDate } = payload.announcement;
    entry = { id: 'announcement:' + id, kind: 'announcement', eventId, eventDate };
  } else {
    return;
  }
  const { id } = entry;
  if (pendingHistoryWrites.has(id)) return;
  pendingHistoryWrites.add(id);
  const personal = entry.kind === 'personal';
  Object.assign(entry, { title: personal ? payload.body : payload.title,
    body: personal ? 'Your scheduled event reminder is due.' : payload.body, timestamp: Date.now() });
  try {
    const cache = await caches.open(PUSH_HISTORY_CACHE);
    const key = new URL('/.notification-history/' + encodeURIComponent(id), self.location.origin).href;
    if (await cache.match(key)) return;
    await cache.put(key, new Response(JSON.stringify(entry), { headers: { 'Content-Type': 'application/json' } }));
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    windows.forEach(client => client.postMessage({ type: 'notification-history-changed' }));
  } finally {
    pendingHistoryWrites.delete(id);
  }
}

self.addEventListener('push', (event) => {
  if (!event.data) return;

  try {
    const payload = event.data.json();
    const personal = payload.type === 'personal_reminder';
    const personalPath = personal ? personalReminderPath(payload) : null;
    if (personal && !personalPath) return;

    const title = payload.type === 'event_reminder'
      ? '🛕 Tirumala Event Reminder'
      : personal ? 'Tirumala Event Reminder' : payload.title || '🌸 Tirumala Verse Alert';

    // Validate and sanitize destination URL (Must be strictly HTTPS)
    let safeUrl = 'https://thetirumalaverse.in/';
    if (payload.url && typeof payload.url === 'string') {
      const trimmedUrl = payload.url.trim();
      if (trimmedUrl.startsWith('https://')) {
        safeUrl = trimmedUrl;
      }
    }

    if (personal) safeUrl = personalPath;
    const personalBody = typeof payload.body === 'string' && /[A-Za-z]/.test(payload.body)
      && !/[^ -~‘’“”–—…₹]/u.test(payload.body) ? payload.body.slice(0, 180) : 'Calendar event';
    const options = {
      body: personal ? personalBody : payload.body || 'New Tirumala Utsavam update available.',
      icon: payload.icon || '/logo-64.png',
      badge: payload.badge || '/logo-64.png',
      data: {
        url: safeUrl,
        type: payload.type || 'admin_custom'
      },
      tag: personal ? 'reminder:' + payload.reminderId : payload.tag || 'tirumala-custom-notification',
      renotify: !personal && payload.type !== 'admin_announcement'
    };

    event.waitUntil(self.registration.showNotification(title, options).then(() =>
      recordPushHistory({ ...payload, title, body: options.body }).catch(() => {
        // Native display succeeded even if this browser could not save the history.
      })
    ));
  } catch (err) {
    console.error('Error processing Web Push payload in Service Worker:', err);
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const homeUrl = self.location.origin + '/';
  let targetUrl = event.notification.data?.url || homeUrl;

  // Double-check target URL protocol safety
  try {
    const parsed = new URL(targetUrl);
    const localReminder = event.notification.data?.type === 'personal_reminder'
      && parsed.protocol === 'http:' && parsed.origin === self.location.origin;
    if (parsed.protocol !== 'https:' && !localReminder) {
      targetUrl = homeUrl;
    }
  } catch (e) {
    targetUrl = homeUrl;
  }

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url === targetUrl && 'focus' in client) {
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});
