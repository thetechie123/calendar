import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { PANCHANGAM_EVENTS_2026_2027 } from '../src/data/panchangamEvents2026_2027.js';
import { ADHYAYANOTSAVAM_ID } from '../src/utils/calendarMonthUtils.js';

const build = resolve(process.argv[2] || 'dist');
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
};

const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    const file = join(build, extname(pathname) ? pathname.slice(1) : 'index.html');
    if (!file.startsWith(build + (process.platform === 'win32' ? '\\' : '/'))) {
      throw new Error('Outside test build');
    }
    const bytes = await readFile(file);
    response.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream');
    response.end(bytes);
  } catch {
    response.statusCode = 404;
    response.end();
  }
});

await new Promise((ready, reject) => server.on('error', reject).listen(0, '127.0.0.1', ready));
const base = 'http://127.0.0.1:' + server.address().port;

const parent = PANCHANGAM_EVENTS_2026_2027.find((event) => event.id === ADHYAYANOTSAVAM_ID);
assert.ok(parent, 'Adhyayanotsavam parent event must exist in source data');

const cloudRow = {
  id: parent.id,
  temple_id: parent.templeId,
  title: parent.title,
  title_te: parent.titleTe,
  start_date: parent.startDate,
  end_date: parent.endDate,
  category: parent.category,
  highlight: Boolean(parent.highlight),
  location: parent.location,
  crowd_level: parent.crowdLevel,
  crowd_badge: parent.crowdBadge,
  description: parent.description,
  description_te: parent.descriptionTe,
  notification_eligible: true,
  is_cancelled: false,
};

const TARGET_DATE = '2026-12-20';
const TARGET_TITLE = 'Tirumala Srivari Adhyayanotsavam (Day 12)';
const FIXED_NOW = new Date('2026-12-20T10:00:00+05:30');
const BASE_CALENDAR_PATH = '/calendar?search=Adhyayanotsavam#top';
const DEEP_LINK_PATH = `/calendar?search=Adhyayanotsavam&event=${ADHYAYANOTSAVAM_ID}&eventDay=${TARGET_DATE}#top`;

async function createIsolatedPage(browser) {
  const context = await browser.newContext({
    timezoneId: 'Asia/Kolkata',
    viewport: { width: 1360, height: 900 },
    serviceWorkers: 'block',
  });
  await context.addInitScript(() => {
    sessionStorage.setItem('tirumala_notif_prompted', 'true');
  });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === base) return route.continue();
    if (url.pathname === '/rest/v1/events') {
      return route.fulfill({
        json: [cloudRow],
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-headers': 'authorization,apikey,content-type',
        },
      });
    }
    return route.abort();
  });
  const page = await context.newPage();
  await page.clock.install({ time: FIXED_NOW });
  return { context, page };
}

async function assertModalOpen(page) {
  const modal = page.locator('.modal-overlay');
  await modal.waitFor({ state: 'visible' });
  await modal.getByRole('heading', { name: TARGET_TITLE, exact: true }).waitFor({ state: 'visible' });
  await modal.getByText(TARGET_DATE, { exact: true }).waitFor({ state: 'visible' });
  await modal.getByRole('button', { name: 'Close event details' }).waitFor({ state: 'visible' });
}

async function assertModalClosed(page) {
  await page.locator('.modal-overlay').waitFor({ state: 'hidden' });
}

function assertProjectedUrl(rawUrl) {
  const url = new URL(rawUrl);
  assert.equal(url.pathname, '/calendar');
  assert.equal(url.searchParams.get('event'), ADHYAYANOTSAVAM_ID);
  assert.equal(url.searchParams.get('eventDay'), TARGET_DATE);
  assert.equal(url.searchParams.get('search'), 'Adhyayanotsavam');
  assert.equal(url.hash, '#top');
}

function assertCleanedUrl(rawUrl) {
  const url = new URL(rawUrl);
  assert.equal(url.pathname, '/calendar');
  assert.equal(url.searchParams.get('event'), null);
  assert.equal(url.searchParams.get('eventDay'), null);
  assert.equal(url.searchParams.get('search'), 'Adhyayanotsavam');
  assert.equal(url.hash, '#top');
}

const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined,
});

try {
  // Scenario A — Projected-day selection, reload, browser Back/Forward, and no redundant Back after X close
  {
    const { context, page } = await createIsolatedPage(browser);
    try {
      await page.goto(base + '/about');
      await page.goto(base + BASE_CALENDAR_PATH);

      const day12Button = page.getByRole('button', { name: TARGET_TITLE, exact: true }).first();
      await day12Button.waitFor({ state: 'visible' });
      await day12Button.click();

      await assertModalOpen(page);
      assertProjectedUrl(page.url());

      // Reload restores the same projected day from the URL
      await page.reload();
      await assertModalOpen(page);
      assertProjectedUrl(page.url());

      // Browser Back closes the modal and restores the prior calendar URL/state
      await page.goBack();
      await assertModalClosed(page);
      assertCleanedUrl(page.url());

      // Browser Forward reopens the projected-day modal with matching title and date
      await page.goForward();
      await assertModalOpen(page);
      assertProjectedUrl(page.url());

      // Closing via X pops the in-app modal entry so the next Back goes straight to /about
      await page.getByRole('button', { name: 'Close event details' }).click();
      await assertModalClosed(page);
      assertCleanedUrl(page.url());

      await page.goBack();
      await page.waitForFunction(() => window.location.pathname === '/about');
      assert.equal(new URL(page.url()).pathname, '/about');
    } finally {
      await context.close();
    }
  }

  // Scenario B1 — Directly opened deep link closed via X button
  {
    const { context, page } = await createIsolatedPage(browser);
    try {
      await page.goto(base + DEEP_LINK_PATH);
      await assertModalOpen(page);
      assertProjectedUrl(page.url());

      await page.getByRole('button', { name: 'Close event details' }).click();
      await assertModalClosed(page);
      assertCleanedUrl(page.url());
    } finally {
      await context.close();
    }
  }

  // Scenario B2 — Directly opened deep link closed via Escape key
  {
    const { context, page } = await createIsolatedPage(browser);
    try {
      await page.goto(base + DEEP_LINK_PATH);
      await assertModalOpen(page);
      assertProjectedUrl(page.url());

      await page.keyboard.press('Escape');
      await assertModalClosed(page);
      assertCleanedUrl(page.url());
    } finally {
      await context.close();
    }
  }

  console.log(
    `PASS Adhyayanotsavam browser history E2E (Chromium ${browser.version()}): ` +
    'Scenario A (click, reload, Back, Forward, X close without redundant Back) and ' +
    'Scenario B (direct deep link closed with X and Escape preserving query/hash).'
  );
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
