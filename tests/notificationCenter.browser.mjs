import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium, firefox, webkit } from 'playwright';

const root = resolve(process.argv[2] || 'dist');
const contentTypes = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url, 'http://localhost').pathname;
    const file = resolve(root, extname(path) ? '.' + path : 'index.html');
    if (!file.startsWith(root + sep)) throw new Error('Outside build');
    const body = await readFile(file);
    response.writeHead(200, { 'Content-Type': contentTypes[extname(file)] || 'application/octet-stream' }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((ready, reject) => server.once('error', reject).listen(0, '127.0.0.1', ready));
const base = 'http://127.0.0.1:' + server.address().port;
const announcements = [
  {
    id: '00000000-0000-4000-8000-000000000011', title: 'Pilgrim information desk',
    body: 'Visit the main information desk for assistance with your temple visit. The desk opens at 8:00 am IST.',
    published_at: '2026-12-09T03:00:00+00:00',
  },
  {
    id: '00000000-0000-4000-8000-000000000012', title: 'January festival schedule',
    body: 'See the calendar for the January procession.',
    event_id: 'fixture-future', event_date: '2027-01-05', published_at: '2026-12-09T02:00:00+00:00',
  },
];
const today = '2026-12-09';
const now = Date.parse(today + 'T09:00:00+05:30');
const cloudEvents = [
  {
    id: 'fixture-daily', title: 'Tirumala evening procession', title_te: 'తిరుమల ఊరేగింపు',
    start_date: today, start_time: '19:30:00',
  },
  {
    id: 'fixture-future', title: 'January procession', title_te: 'జనవరి ఊరేగింపు',
    start_date: '2027-01-05', start_time: '15:00:00',
  },
].map(row => ({ ...row, temple_id: 'tirumala-main', category: 'special-puja', notification_eligible: true }));
const reminderKey = 'tirumala_verse_reminders';
const fakeEndpoint = 'https://fcm.googleapis.com/fcm/send/fixture';
const legacyEndpoint = fakeEndpoint + '_legacy';
const screens = process.env.NOTIFICATION_SCREENSHOTS;
let browser;

async function contextFor({ width = 390, height = width < 768 ? 844 : 920,
  theme = 'dark', permission = 'denied', legacy = false, unsupported = false, dismissPermissionOnce = false,
  disabledPreference = false, ios = false, standalone = false,
  openContext = options => browser.newContext(options) } = {}) {
  const context = await openContext({
    viewport: { width, height },
    timezoneId: 'America/Los_Angeles', serviceWorkers: 'block', hasTouch: ios,
    userAgent: ios ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1' : undefined,
  });
  context.setDefaultTimeout(8000);
  await context.clock.install({ time: new Date(now - 60_000) });
  await context.clock.pauseAt(new Date(now));
  const push = { active: false, revision: 1, calls: [], failFeed: false, failRegistration: false, reminders: new Map() };
  await context.addInitScript(({ theme, permission, legacy, unsupported, dismissPermissionOnce, fakeEndpoint, legacyEndpoint,
    disabledPreference, ios, standalone }) => {
    localStorage.setItem('tirumala_theme_mode_v2', JSON.stringify(theme));
    if (disabledPreference) localStorage.setItem('tirumala_notifications_enabled', 'false');
    if (ios) Object.defineProperty(navigator, 'standalone', { value: standalone });
    window.notificationCalls = [];
    let currentPermission = permission;
    Object.defineProperty(window, 'Notification', { configurable: true, value: class {
      static get permission() { return currentPermission; }
      static async requestPermission() {
        window.notificationCalls.push(['permission', navigator.userActivation?.isActive]);
        if (dismissPermissionOnce && !sessionStorage.getItem('fixture-dismissed-permission')) {
          sessionStorage.setItem('fixture-dismissed-permission', 'true');
          return currentPermission;
        }
        currentPermission = 'granted';
        return currentPermission;
      }
      constructor(title, options) { window.notificationCalls.push(['native', title, options.body]); }
    } });
    Object.defineProperty(window, 'PushManager', { configurable: true, value: class {} });
    if (unsupported) delete window.PushManager;
    if (legacy && !sessionStorage.getItem('fixture-initialized')) localStorage.setItem('fixture-endpoint', legacyEndpoint);
    sessionStorage.setItem('fixture-initialized', 'true');
    const makeSubscription = endpoint => ({
      endpoint, toJSON: () => ({ endpoint, keys: { p256dh: 'fixture-key', auth: 'fixture-auth' } }),
      unsubscribe: async () => {
        window.notificationCalls.push(['unsubscribe', endpoint]);
        localStorage.removeItem('fixture-endpoint');
        return true;
      },
    });
    const worker = {
      update: async () => {},
      showNotification: async (...args) => { window.notificationCalls.push(['native-daily', ...args]); },
      pushManager: {
        getSubscription: async () => {
          const endpoint = localStorage.getItem('fixture-endpoint');
          return endpoint ? makeSubscription(endpoint) : null;
        },
        subscribe: async () => {
          window.notificationCalls.push(['subscribe', navigator.userActivation.isActive]);
          localStorage.setItem('fixture-endpoint', fakeEndpoint);
          return makeSubscription(fakeEndpoint);
        },
      },
    };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: async () => worker, register: async () => worker, ready: Promise.resolve(worker),
      },
    });
  }, { theme, permission, legacy, unsupported, dismissPermissionOnce, fakeEndpoint, legacyEndpoint,
    disabledPreference, ios, standalone });

  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === base) return route.continue();
    if (url.origin !== 'https://notification-fixture.supabase.co') return route.abort();
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization,apikey,content-type,x-client-info,accept-profile,content-profile',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    let json = [];
    if (url.pathname === '/rest/v1/events') json = cloudEvents;
    if (url.pathname === '/rest/v1/public_notifications') {
      assert.equal(request.method(), 'GET');
      assert.equal(url.searchParams.get('published_at'), 'not.is.null');
      if (push.failFeed) return route.fulfill({ status: 500, headers, json: { message: 'fixture offline' } });
      json = announcements;
    }
    if (url.pathname.includes('/rpc/')) {
      const rpc = url.pathname.split('/').at(-1);
      push.calls.push(rpc);
      if (rpc === 'get_owned_push_subscription') {
        json = { active: push.active, revision: push.revision, temples: ['tirumala-main'] };
      } else if (rpc === 'register_owned_push_subscription') {
        const input = request.postDataJSON();
        assert.deepEqual(input.p_subscribed_temples, ['tirumala-main']);
        assert.equal(input.p_endpoint, fakeEndpoint);
        assert.match(input.p_owner_token, /^[a-f0-9]{64}$/);
        if (push.failRegistration) return route.fulfill({ status: 400, headers, json: { message: 'fixture failure' } });
        push.owner = input.p_owner_token;
        push.active = true;
        json = { active: true, revision: push.revision, temples: ['tirumala-main'] };
      } else if (rpc === 'change_owned_push_subscription') {
        const input = request.postDataJSON();
        assert.equal(input.p_expected_revision, push.revision);
        assert.equal(input.p_subscribed_temples, null);
        push.active = false;
        push.reminders.clear();
        push.revision++;
        json = true;
      } else if (rpc.endsWith('_owned_event_reminder') || rpc === 'list_owned_event_reminders') {
        const input = request.postDataJSON();
        assert.equal(input.p_endpoint, fakeEndpoint);
        assert.equal(input.p_owner_token, push.owner);
        if (!push.active || push.failReminder) return route.fulfill({ status: 400, headers, json: { message: 'fixture failure' } });
        if (rpc.startsWith('list')) json = [...push.reminders.values()];
        else if (rpc.startsWith('cancel')) json = push.reminders.delete(input.p_id) ? 'cancelled' : 'unavailable';
        else {
          assert.deepEqual(Object.keys(input).sort(), ['p_day', 'p_endpoint', 'p_event_id', 'p_owner_token']);
          const id = '00000000-0000-4000-8000-000000000031';
          json = { id, status: 'pending', eventId: input.p_event_id, eventDate: input.p_day,
            title: 'January procession', remindAt: '2027-01-04T02:30:00Z' };
          push.reminders.set(id, json);
        }
      }
    }
    return route.fulfill({ headers, json });
  });
  return { context, push };
}

async function visit(context, path = '/calendar') {
  const page = await context.newPage();
  await page.goto(base + path, { waitUntil: 'domcontentloaded', timeout: 25000 });
  await page.locator('[data-notification-bell]').filter({ visible: true }).waitFor();
  return page;
}

const bell = page => page.getByRole('button', { name: /^Notifications(?:,|$)/ }).filter({ visible: true });
const panel = page => page.getByRole('dialog');
const controls = page => panel(page).getByRole('region', { name: 'Notification controls' });
const disableNote = 'Disabling notifications also cancels pending background reminders on this device.';
const calls = page => page.evaluate(() => window.notificationCalls);
const bounds = locator => locator.evaluate(node => node.getBoundingClientRect().toJSON());

try {
  if (screens) await mkdir(screens, { recursive: true });
  const engine = process.env.NOTIFICATION_BROWSER_ENGINE || 'chromium';
  const browserType = { chromium, firefox, webkit }[engine];
  assert(browserType, `Unknown browser engine ${engine}`);
  browser = await browserType.launch({ executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined });
  const widths = engine === 'chromium' ? [320, 360, 375, 390, 412, 768, 1024, 1440] : [390, 1440];
  for (const width of widths) {
    for (const theme of ['dark', 'light']) {
      const { context } = await contextFor({ width, theme, permission: 'granted' });
      const page = await visit(context);
      for (const lang of ['en', 'te']) {
        if (lang === 'te') await page.getByRole('button', { name: 'Switch to Telugu' }).click();
        const button = bell(page);
        const anchor = await button.boundingBox();
        assert(anchor && anchor.x >= 0 && anchor.x + anchor.width <= width);
        const live = page.getByTitle('Watch TTD Daily YouTube Live Stream').filter({ visible: true });
        const liveBox = await live.boundingBox();
        assert(liveBox && Math.abs(liveBox.y - anchor.y) < 20);
        const headerHeight = (await page.locator('header').first().boundingBox()).height;
        if (width < 768) assert(headerHeight < 100, 'Mobile header should stay in two rows');
        await button.click();
        const dialog = panel(page);
        await dialog.getByText(announcements[0].title, { exact: true }).waitFor();
        await controls(page).getByText('Notifications Off', { exact: true }).waitFor();
        const enable = controls(page).getByRole('button', { name: 'Enable Notifications' });
        const { enableBox, box } = await enable.evaluate(node => ({
          enableBox: node.getBoundingClientRect().toJSON(),
          box: node.closest('dialog').getBoundingClientRect().toJSON(),
        }));
        assert.equal(await dialog.getByRole('button', { name: 'Notification settings' }).count(), 0);
        assert.equal(await dialog.getAttribute('lang'), 'en');
        assert(enableBox && enableBox.height >= 40 && enableBox.y + enableBox.height <= box.y + box.height);
        assert(enableBox.x >= box.x && enableBox.x + enableBox.width <= box.x + box.width);
        const heights = await page.evaluate(() => ({ screen: innerHeight, width: innerWidth }));
        assert(box.x >= 0 && box.x + box.width <= heights.width + 1);
        if (width < 768) assert(Math.abs(box.y + box.height - heights.screen) <= 1);
        else {
          assert(Math.abs(box.y - anchor.y - anchor.height - 8) <= 1);
          assert(Math.abs(box.x + box.width - Math.min(width - 12, anchor.x + anchor.width)) <= 1);
        }
        const color = await dialog.evaluate(node => getComputedStyle(node).backgroundColor);
        assert.equal(color, theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(20, 25, 35)');
        if (screens && ((width === 390 && theme === 'dark' && lang === 'te') ||
          (width === 1440 && theme === 'light' && lang === 'en'))) {
          await page.screenshot({ path: resolve(screens, `notification-centre-history-${width}-${theme}.png`) });
        }
        await dialog.getByRole('tab', { name: /^History/ }).focus();
        await page.keyboard.press('ArrowRight');
        assert.equal(await dialog.getByRole('tab', { name: 'My reminders' }).getAttribute('aria-selected'), 'true');
        await dialog.getByRole('tabpanel', { name: 'My reminders' }).waitFor();
        await page.keyboard.press('Tab');
        assert(await enable.evaluate(node => node === document.activeElement));
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        assert.equal(await button.evaluate(node => node === document.activeElement), true);
        assert.equal((await calls(page)).filter(([type]) => ['permission', 'subscribe'].includes(type)).length, 0);
      }
      await context.close();
    }
  }
  console.log(`PASS ${widths.length * 4} ${engine} layout combinations across widths, site languages and themes`);

  const short = await contextFor({ width: 320, height: 568, permission: 'granted' });
  const compact = await visit(short.context);
  await compact.evaluate(() => {
    for (let index = 0; index < 12; index++) {
      const id = 'fixture-scroll-' + index;
      localStorage.setItem('tirumala_notification_entry:' + id, JSON.stringify({
        id, kind: 'reminder', title: 'Reminder ' + index, body: 'Fixture entry.', timestamp: Date.now() - index,
      }));
    }
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
  });
  await bell(compact).click();
  await controls(compact).getByRole('button', { name: 'Enable Notifications' }).waitFor();
  const compactFooter = await bounds(controls(compact));
  await panel(compact).getByRole('tabpanel').evaluate(node => { node.scrollTop = node.scrollHeight; });
  assert(await panel(compact).getByRole('tabpanel').evaluate(node => node.scrollTop > 0));
  assert.deepEqual(await bounds(controls(compact)), compactFooter);
  const compactDialog = await bounds(panel(compact));
  assert(compactFooter.y + compactFooter.height <= compactDialog.y + compactDialog.height,
    'The entire controls footer must fit inside the short dialog');
  await short.context.close();

  const { context, push } = await contextFor({ permission: 'default' });
  const page = await visit(context);
  assert.equal(await page.getByRole('heading', { name: 'Get Tirumala alerts' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Enable Notifications' }).count(), 0);
  await page.clock.runFor(4000);
  assert.deepEqual(await calls(page), []);
  await page.locator('header').getByRole('link', { name: 'Glossary / Meanings' }).evaluate(node => node.click());
  await page.waitForURL('**/glossary');
  assert.deepEqual(await calls(page), []);
  await page.locator('header').getByRole('link', { name: /Calendar/ }).click();
  await page.waitForURL('**/calendar');
  await bell(page).click();
  await controls(page).getByText('Notifications On', { exact: true }).waitFor();
  await panel(page).getByRole('button', { name: 'Close notifications' }).click();
  const setupCalls = (await calls(page)).filter(([type]) => ['permission', 'subscribe', 'unsubscribe'].includes(type));
  assert.deepEqual(setupCalls.map(([type]) => type), ['permission', 'subscribe']);
  assert.deepEqual(setupCalls[0], ['permission', true]);
  assert.equal(push.reminders.size, 0);
  const subscriptionMutations = () => push.calls.filter(call => /^(register|change)_owned_push_subscription$/.test(call));
  const mutationsBeforeTranslation = subscriptionMutations();
  await page.getByRole('button', { name: 'Switch to Telugu' }).click();
  assert.deepEqual((await calls(page)).filter(([type]) => ['permission', 'subscribe', 'unsubscribe'].includes(type)),
    setupCalls);
  assert.deepEqual(subscriptionMutations(), mutationsBeforeTranslation);

  // A second tab observes per-notification read markers written by the first tab.
  const second = await visit(context);
  await bell(second).click();
  const secondHistory = panel(second);
  await secondHistory.getByText(announcements[1].title, { exact: true }).waitFor();
  await bell(page).click();
  const dialog = panel(page);
  const announcement = dialog.locator('summary').filter({ hasText: announcements[0].title });
  await announcement.click();
  await dialog.getByText(announcements[0].body, { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Read — ' + announcements[0].title }).waitFor();
  await dialog.getByText(announcements[1].title, { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Mark all as read' }).click();
  await secondHistory.getByRole('button', { name: 'Read — ' + announcements[1].title, exact: true }).waitFor();
  await secondHistory.getByRole('button', { name: 'Close notifications' }).click();
  await controls(page).getByText('Notifications On', { exact: true }).waitFor();
  assert.equal(await dialog.getByText('Browser permission', { exact: true }).count(), 0);
  assert.equal(await dialog.getByText('Web Push subscription', { exact: true }).count(), 0);
  await controls(page).getByText(disableNote, { exact: true }).waitFor();
  await dialog.getByText(announcements[0].title, { exact: true }).waitFor();

  await dialog.locator('summary').filter({ hasText: announcements[1].title }).click();
  await dialog.getByRole('link', { name: 'Open calendar event' }).click();
  const eventModal = page.locator('.modal-overlay').filter({ hasText: cloudEvents[1].title_te });
  await eventModal.waitFor();
  assert.equal(new URL(page.url()).searchParams.get('eventDay'), '2027-01-05');
  assert.equal(await page.getByLabel('Select month').inputValue(), '12');
  push.failReminder = true;
  await eventModal.getByRole('button', { name: 'Remind Me', exact: true }).click();
  await page.getByText('Could not reach the reminder service. Please try again.').waitFor();
  assert.equal(push.reminders.size, 0);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), reminderKey), null);
  push.failReminder = false;
  await page.clock.runFor(650);
  await eventModal.getByRole('button', { name: 'Remind Me', exact: true }).click();
  await page.getByText('Background reminder saved.', { exact: true }).waitFor();
  assert.equal(push.reminders.size, 1);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), reminderKey), null);
  await page.locator('button[aria-label="ఈ వివరాలను మూసివేయండి"]').click();

  await bell(page).click();
  await dialog.getByRole('button', { name: 'Clear history', exact: true }).click();
  await dialog.getByRole('button', { name: 'Clear history now' }).click();
  await dialog.getByText('No notifications in your history.').waitFor();
  await dialog.getByRole('tab', { name: 'My reminders' }).click();
  await dialog.getByRole('link', { name: 'January procession' }).waitFor();
  await dialog.getByText('Background reminder', { exact: true }).waitFor();
  if (screens) await page.screenshot({ path: resolve(screens, 'notification-centre-reminders-390-dark.png') });
  assert.equal(push.active, true);
  await bell(second).click();
  await panel(second).getByRole('tab', { name: 'My reminders' }).click();
  await panel(second).getByRole('link', { name: 'January procession' }).waitFor();

  // A newly received local reminder remains visible after clearing earlier entries.
  await page.evaluate(() => {
    localStorage.setItem('tirumala_notification_entry:fixture-after-clear', JSON.stringify({
      id: 'fixture-after-clear', kind: 'reminder', title: 'Reminder delivered earlier',
      body: 'Fixture reminder history.', timestamp: Date.now(),
    }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'tirumala_notification_entry:fixture-after-clear' }));
  });
  await dialog.getByRole('button', { name: 'Cancel reminder for January procession' }).click();
  await dialog.getByText('No upcoming reminders.').waitFor();
  await panel(second).getByText('No upcoming reminders.').waitFor();
  assert.equal(push.reminders.size, 0);
  await dialog.getByRole('tab', { name: /^History/ }).click();
  await dialog.getByText('Reminder delivered earlier', { exact: true }).waitFor();
  push.failFeed = true;
  await dialog.getByRole('button', { name: 'Refresh history' }).click();
  await dialog.getByRole('alert').filter({ hasText: 'Could not load announcements' }).waitFor();
  await dialog.getByText('Reminder delivered earlier', { exact: true }).waitFor();
  push.failFeed = false;
  push.reminders.set('pending-on-disable', { id: 'pending-on-disable', status: 'pending', eventId: 'fixture-future',
    eventDate: '2027-01-05', title: 'January procession', remindAt: '2027-01-04T02:30:00Z' });
  const disable = controls(page).getByRole('button', { name: 'Disable Notifications' });
  assert.equal(await disable.getAttribute('aria-describedby'), 'notification-disable-note');
  await disable.focus();
  await page.keyboard.press('Enter');
  await controls(page).getByText('Notifications Off', { exact: true }).waitFor();
  assert(await controls(page).getByRole('button', { name: 'Enable Notifications' }).evaluate(node => node === document.activeElement));
  await dialog.getByRole('tabpanel', { name: /^History/ }).getByText('Reminder delivered earlier', { exact: true }).waitFor();
  assert.equal(push.active, false);
  assert.equal(push.reminders.size, 0);
  await page.reload();
  await bell(page).click();
  await panel(page).getByText('Reminder delivered earlier', { exact: true }).waitFor();
  assert.equal(await panel(page).getByText(announcements[0].title, { exact: true }).count(), 0);
  await context.close();
  console.log('PASS consent, status, language independence, read sync, event links, reminder cancellation, clear isolation and recovery');

  const legacy = await contextFor({ permission: 'granted', legacy: true });
  const legacyPage = await visit(legacy.context);
  await bell(legacyPage).click();
  await controls(legacyPage).getByText('Notifications Off', { exact: true }).waitFor();
  assert.equal((await calls(legacyPage)).length, 0);
  await controls(legacyPage).getByRole('button', { name: 'Enable Notifications' }).click();
  await controls(legacyPage).getByText('Notifications On', { exact: true }).waitFor();
  assert(!(await calls(legacyPage)).some(([kind]) => kind === 'native-daily'),
    'Registered push devices must not display the browser daily fallback');
  assert.deepEqual((await calls(legacyPage)).filter(([kind]) => ['unsubscribe', 'subscribe'].includes(kind)),
    [['unsubscribe', legacyEndpoint], ['subscribe', true]]);
  await panel(legacyPage).getByText(announcements[0].title, { exact: true }).waitFor();
  await panel(legacyPage).getByRole('button', { name: 'Clear history', exact: true }).click();
  await panel(legacyPage).getByRole('button', { name: 'Clear history now' }).click();
  assert.equal(legacy.push.active, true);
  assert.equal(legacy.push.calls.includes('change_owned_push_subscription'), false);
  await legacy.context.close();
  console.log('PASS legacy renewal requires explicit action and registers a new ownership-bound subscription');

  const manual = await contextFor({ permission: 'default', dismissPermissionOnce: true });
  const manualPage = await visit(manual.context);
  const manualSecondTab = await visit(manual.context);
  await manualPage.getByLabel('Select month').click();
  await manualPage.keyboard.press('Escape');
  assert.deepEqual(await calls(manualPage), []);
  await bell(manualPage).click();
  await controls(manualPage).getByRole('alert').filter({ hasText: 'Notifications are still off.' }).waitFor();
  assert(!manual.push.calls.includes('register_owned_push_subscription'));
  await panel(manualPage).getByRole('button', { name: 'Close notifications' }).click();
  assert.deepEqual(await calls(manualPage), [['permission', true]]);
  await bell(manualSecondTab).click();
  await controls(manualSecondTab).getByText('Notifications Off', { exact: true }).waitFor();
  assert.deepEqual(await calls(manualSecondTab), []);
  await manualPage.reload();
  await bell(manualPage).click();
  await controls(manualPage).getByText('Notifications Off', { exact: true }).waitFor();
  assert.deepEqual(await calls(manualPage), []);
  await controls(manualPage).getByRole('button', { name: 'Enable Notifications' }).click();
  await controls(manualPage).getByText('Notifications On', { exact: true }).waitFor();
  assert.equal((await calls(manualPage)).filter(([type]) => type === 'permission').length, 1);
  await manual.context.close();

  const failed = await contextFor({ permission: 'default', dismissPermissionOnce: true });
  failed.push.failRegistration = true;
  const failedPage = await visit(failed.context);
  await bell(failedPage).click();
  await controls(failedPage).getByRole('alert').filter({ hasText: 'Notifications are still off.' }).waitFor();
  await controls(failedPage).getByRole('button', { name: 'Enable Notifications' }).click();
  await controls(failedPage).getByRole('alert').filter({ hasText: 'Could not enable notifications.' }).waitFor();
  await controls(failedPage).getByText('Notifications Off', { exact: true }).waitFor();
  assert.equal(failed.push.active, false);
  failed.push.failRegistration = false;
  await controls(failedPage).getByRole('button', { name: 'Enable Notifications' }).click();
  await controls(failedPage).getByText('Notifications On', { exact: true }).waitFor();
  const permissionCalls = (await calls(failedPage)).filter(([kind]) => kind === 'permission');
  assert.equal(permissionCalls.length, 2);
  assert.deepEqual(permissionCalls[1], ['permission', true]);
  await failed.context.close();

  for (const unsupported of [false, true]) {
    const fixture = await contextFor({ unsupported, permission: unsupported ? 'default' : 'denied' });
    const link = '/calendar?announcement=' + announcements[0].id;
    const direct = await visit(fixture.context, link);
    await panel(direct).getByText(announcements[0].body, { exact: true }).waitFor();
    await panel(direct).getByRole('tab', { name: 'My reminders' }).click();
    await controls(direct).getByText('Notifications Off', { exact: true }).waitFor();
    await controls(direct).getByText(unsupported ? 'Notifications are unavailable on this browser.' :
      'Notifications are blocked. Allow them in your browser settings.').waitFor();
    assert.equal(await controls(direct).getByRole('button', { name: 'Enable Notifications' }).count(), 0);
    assert.equal((await calls(direct)).filter(([kind]) => kind === 'permission').length, 0);
    await fixture.context.close();
  }

  const disabled = await contextFor({ permission: 'default', disabledPreference: true });
  const disabledPage = await visit(disabled.context);
  await bell(disabledPage).click();
  await controls(disabledPage).getByRole('button', { name: 'Enable Notifications' }).waitFor();
  assert.deepEqual(await calls(disabledPage), []);
  await disabled.context.close();

  for (const standalone of [false, true]) {
    const apple = await contextFor({ ios: true, standalone, permission: 'default' });
    const applePage = await visit(apple.context);
    await bell(applePage).tap();
    if (standalone) {
      await controls(applePage).getByText('Notifications On', { exact: true }).waitFor();
      assert.deepEqual((await calls(applePage)).filter(([kind]) => kind === 'permission'), [['permission', true]]);
    } else {
      await controls(applePage).getByText('Add this site to your Home Screen to enable notifications.').waitFor();
      assert.deepEqual(await calls(applePage), []);
    }
    await apple.context.close();
  }
  // WebKit's ephemeral context drops Cache Storage after the last tab closes.
  const temporaryRoot = engine === 'webkit' ? await realpath(tmpdir()) : null;
  const profile = temporaryRoot && await mkdtemp(resolve(temporaryRoot, 'tirumala-notification-browser-'));
  let offlineContext;
  try {
    const offline = await contextFor({ openContext: async options => {
      offlineContext = profile
        ? await browserType.launchPersistentContext(profile, options)
        : await browser.newContext(options);
      return offlineContext;
    } });
    const cachedId = '00000000-0000-4000-8000-000000000099';
    const prepared = await visit(offline.context);
    await prepared.evaluate(async id => {
      const key = '/.notification-history/' + encodeURIComponent('announcement:' + id);
      const cache = await caches.open('tirumala-push-history-v1');
      await cache.put(key, Response.json({
        id: 'announcement:' + id, kind: 'announcement', title: 'Previously received announcement',
        body: 'The preview stored by Web Push.', timestamp: Date.now(),
      }));
    }, cachedId);
    await Promise.all(offline.context.pages().map(openPage => openPage.close()));
    offline.push.failFeed = true;
    const recovered = await visit(offline.context, '/calendar?event=removed-event&announcement=' + cachedId);
    await panel(recovered).getByText('The preview stored by Web Push.', { exact: true }).waitFor();
    offline.push.failFeed = false;
    const linked = await visit(offline.context, '/calendar?event=fixture-future&eventDay=2027-01-05&announcement=' + announcements[1].id);
    await linked.getByRole('button', { name: 'Close event details' }).waitFor();
    assert.equal(await panel(linked).count(), 0);
  } finally {
    await offlineContext?.close();
    if (profile && dirname(profile) === temporaryRoot) await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
  console.log('PASS simple notification states, registration retry and announcement links without push');
} finally {
  await browser?.close();
  await new Promise(done => server.close(done));
}
