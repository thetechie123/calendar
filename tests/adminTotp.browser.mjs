import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { chromium } from "playwright";

const build = resolve(process.argv[2] || "dist");
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url, "http://127.0.0.1").pathname;
    const file = resolve(build, extname(path) ? "." + path : "index.html");
    if (!file.startsWith(build + sep)) throw new Error("Outside test build");
    response.setHeader("Content-Type", mime[extname(file)] || "application/octet-stream");
    response.end(await readFile(file));
  } catch {
    response.statusCode = 404;
    response.end();
  }
});
await new Promise(resolveServer => server.listen(0, "127.0.0.1", resolveServer));
const base = "http://127.0.0.1:" + server.address().port;
const id = "00000000-0000-4000-8000-000000000001";
const fakeUser = {
  id, email: "admin@example.invalid", aud: "authenticated", role: "authenticated",
  app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z", factors: [],
};
const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url");
let timingFixture = {
  id: 'admin-time-fixture', title: 'Synthetic timing fixture', temple_id: 'tirumala-main',
  start_date: '2027-01-02', end_date: '2027-01-04',
  start_time: '13:00:00', end_time: '20:00:00', timing_source: 'admin',
};
const eventWrites = [];
let manualSyncRequests = 0;
let issuance = 0;
let lifetime = 3600;
const tokens = (aal, seconds = lifetime) => {
  const exp = Math.floor(Date.now() / 1000) + seconds;
  const access_token = [b64({ alg: "HS256", typ: "JWT" }), b64({ sub: id, aal, exp, jti: ++issuance }), "fixture"].join(".");
  return { access_token, refresh_token: "synthetic-fixture", expires_in: seconds, expires_at: exp, token_type: "bearer", user: fakeUser };
};

async function assertReadable(locator) {
  const ratio = await locator.evaluate(element => {
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    function channels(color) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data;
    }
    function luminance(color) {
      const [red, green, blue] = Array.from(color).slice(0, 3).map(value => {
        const component = value / 255;
        return component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    }
    let backdrop = element;
    while (backdrop && channels(getComputedStyle(backdrop).backgroundColor)[3] < 255) backdrop = backdrop.parentElement;
    const foreground = luminance(channels(getComputedStyle(element).color));
    const background = luminance(channels(backdrop ? getComputedStyle(backdrop).backgroundColor : "white"));
    return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
  });
  assert.ok(ratio >= 4.5, "Authenticator control text meets 4.5:1 contrast");
}

let browser;
let challengeCount = 0;
let expired = false;
let pendingFactor;
let holdStatus;
let holdRefresh;
const verifiedFactors = [];
const announcementRequests = [];
const announcements = new Map();
try {
  browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined });
  const context = await browser.newContext({ serviceWorkers: "block", viewport: {width: 1300, height: 900} });
  const theme = process.env.MFA_TEST_THEME === "dark" ? "dark" : "light";
  await context.addInitScript(theme => {
    const legacyKey = "tirumala_cloud_config";
    localStorage.setItem(legacyKey, JSON.stringify({ apiKey: "synthetic-obsolete-key" }));
    localStorage.setItem("tirumala_cloud_last_sync", "2026-01-01T00:00:00.000Z");
    const getItem = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === legacyKey) {
        window.legacyCloudConfigRead = true;
        return null;
      }
      return getItem.call(this, key);
    };
    localStorage.setItem("tirumala_theme_mode_v2", JSON.stringify(theme));
    localStorage.setItem("tirumala_feedback_submissions", JSON.stringify([{
      id: "synthetic-feedback", refNumber: "FIXTURE-1", title: "Private fixture feedback",
      description: "Protected browser-local content", feedbackType: "Feature Request", status: "New",
    }]));
  }, theme);
  await context.route("**/*", async route => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.origin === base) return route.continue();
    if (u.hostname !== "push-fixture.invalid") return route.abort();
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": req.headers()["access-control-request-headers"] || "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
    };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    let json = [];
    let status = 200;
    switch(u.pathname) {
      case "/auth/v1/token":
        if (u.searchParams.get("grant_type") === "refresh_token" && holdRefresh) await holdRefresh;
        json = tokens("aal1");
        break;
      case "/auth/v1/user": json = fakeUser; break;
      case "/rest/v1/events":
        if (req.method() === 'POST') {
          const rows = req.postDataJSON();
          if (rows.length > 1) {
            const token = (req.headers().authorization || '').split(' ')[1];
            const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
            assert.equal(claims.aal, 'aal2');
            assert.ok(rows.some(row => row.id === timingFixture.id));
            manualSyncRequests++;
            json = rows;
            break;
          }
          const [row] = rows;
          eventWrites.push(row);
          assert.equal(row.id, timingFixture.id);
          timingFixture = { ...timingFixture, ...row };
        }
        json = [timingFixture];
        break;
      case "/rest/v1/rpc/list_notification_announcements":
        json = [...announcements.values()];
        break;
      case "/rest/v1/rpc/save_notification_announcement": {
        const payload = req.postDataJSON();
        announcementRequests.push(payload);
        const current = announcements.get(payload.p_id);
        if (!current?.publication_mode) {
          const published = payload.p_action !== "draft";
          announcements.set(payload.p_id, {
            id: payload.p_id, revision: payload.p_revision + 1, title: payload.p_title, body: payload.p_body,
            event_id: payload.p_event_id, publication_mode: published ? payload.p_action : null,
            published_at: published ? "2026-12-09T00:00:00Z" : null,
            push_status: payload.p_action === "notify" ? "pending" : null,
            retry_version: 0, success_count: 0, failure_count: 0, deactivated_count: 0,
            retryable_count: 0, unknown_count: 0, skipped_count: 0,
          });
        }
        json = payload.p_id;
        break;
      }
      case "/rest/v1/rpc/admin_mfa_status": {
        if (expired) {
          status = 401;
          json = { code: "PGRST303", message: "JWT expired" };
          break;
        }
        const token = (req.headers().authorization || "").split(" ")[1];
        const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
        const wait = holdStatus;
        holdStatus = null;
        if (wait) await wait();
        json = claims.aal === "aal2" ? "verified" : "challenge";
        break;
      }
      case "/auth/v1/factors": {
        pendingFactor = { id: "fixture-factor-" + (fakeUser.factors.length + 1),
          friendly_name: req.postDataJSON().friendly_name, factor_type: "totp", status: "unverified" };
        fakeUser.factors.push(pendingFactor);
        json = { id: pendingFactor.id, type: "totp", totp: { qr_code: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' } };
        break;
      }
      case "/auth/v1/factors/fixture-factor-1/challenge":
      case "/auth/v1/factors/fixture-factor-2/challenge":
        json = { id: "fixture-challenge", type: "totp" };
        challengeCount++;
        break;
      case "/auth/v1/factors/fixture-factor-1/verify":
      case "/auth/v1/factors/fixture-factor-2/verify":
        if (req.postDataJSON().code === "123456") {
          if (pendingFactor && u.pathname.includes(pendingFactor.id)) {
            pendingFactor.status = "verified";
            pendingFactor = null;
          }
          verifiedFactors.push(u.pathname.split("/")[4]);
          json = tokens("aal2");
        } else {
          status = 400;
          json = { code: "mfa_verification_failed", message: "fixture rejection" };
        }
        break;
    }
    return route.fulfill({ status, json, headers });
  });

  const page = await context.newPage();
  await page.clock.install();
  const authenticator = page.getByRole("heading", { name: "Administrator authenticator" });
  const alerts = page.getByRole("button", { name: "Manage notifications", exact: true });
  const inbox = page.getByRole("button", { name: /Devotee Inbox/ }).last();
  async function passwordLogin() {
    await page.locator('button[title="Admin Login"]').click();
    await page.getByPlaceholder("Enter admin username").fill(fakeUser.email);
    await page.locator('input[type="password"]').fill("synthetic-password");
    await page.getByRole("button", { name: "Unlock Admin Edit Mode" }).click();
    await authenticator.waitFor();
  }
  async function assertLocked() {
    for (const locator of [
      alerts, inbox, page.getByRole("button", { name: "Continue with password" }),
      page.getByRole("button", { name: "Manage authenticators" }),
      page.getByRole("button", { name: "Export CSV" }),
      page.getByText("Private fixture feedback", { exact: true }),
      page.getByRole("heading", { name: "Update Feedback #FIXTURE-1" }),
    ]) await locator.waitFor({ state: "hidden" });
  }
  async function changeSession(event, session) {
    await page.evaluate(({ event, session }) => {
      const key = Object.keys(localStorage).find(item => /^sb-.*-auth-token$/.test(item)) || "sb-push-fixture-auth-token";
      const channel = new BroadcastChannel(key);
      if (session) localStorage.setItem(key, JSON.stringify(session));
      else localStorage.removeItem(key);
      channel.postMessage({ event, session });
      channel.close();
    }, { event, session });
  }
  async function verifyCode() {
    await page.getByLabel("Six-digit code").fill("123456");
    await page.getByRole("button", { name: "Verify", exact: true }).click();
    await alerts.waitFor();
  }

  await page.goto(base);
  assert.deepEqual(await page.evaluate(() => ({
    removed: !Object.keys(localStorage).includes("tirumala_cloud_config"),
    read: window.legacyCloudConfigRead === true,
    lastSync: localStorage.getItem("tirumala_cloud_last_sync"),
  })), { removed: true, read: false, lastSync: "2026-01-01T00:00:00.000Z" });
  console.log("PASS startup deletes only the obsolete Cloud Sync entry without reading it.");
  await passwordLogin();
  assert.equal(await page.locator("body").evaluate(body => body.classList.contains("light-theme")), theme === "light");
  await assertReadable(authenticator);
  await assertLocked();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await authenticator.waitFor({ state: "hidden" });
  await passwordLogin();
  const setup = page.getByRole("button", { name: "Set up an authenticator" });
  await setup.waitFor();
  await assertReadable(setup);
  await setup.click();
  await page.getByAltText("Authenticator enrollment QR code").waitFor();
  await page.getByLabel("Six-digit code").fill("000000");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page.getByText("Verification failed.", { exact: false }).waitFor();
  await assertLocked();
  await verifyCode();
  const manage = page.getByRole("button", { name: "Manage authenticators" });
  await manage.waitFor();
  await assertReadable(manage);
  await manage.click();
  await page.getByLabel("New authenticator name").fill("Spare authenticator");
  await page.getByRole("button", { name: "Add another authenticator" }).click();
  await page.getByAltText("Authenticator enrollment QR code").waitFor();
  const recheck = page.waitForResponse(response => response.url().endsWith("/rpc/admin_mfa_status"));
  await page.evaluate(() => {
    const storageKey = Object.keys(localStorage).find(key => /^sb-.*-auth-token$/.test(key));
    const channel = new BroadcastChannel(storageKey);
    channel.postMessage({ event: "SIGNED_IN", session: JSON.parse(localStorage.getItem(storageKey)) });
    channel.close();
  });
  await recheck;
  await page.getByAltText("Authenticator enrollment QR code").waitFor();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await manage.click();
  await page.getByRole("button", { name: "Enter code for Spare authenticator" }).click();
  await page.getByLabel("Six-digit code").fill("123456");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page.getByRole("button", { name: "Manage authenticators" }).waitFor();
  assert.equal(challengeCount, 3);
  assert.deepEqual(fakeUser.factors.map(factor => factor.friendly_name), ["Primary authenticator", "Spare authenticator"]);

  await page.getByRole("button", { name: "Cloud Sync", exact: true }).last().click();
  await page.getByRole("heading", { name: "Cloud Database Sync Manager" }).waitFor();
  assert.equal(await page.getByRole("button", { name: /Copy Supabase SQL Setup Script/ }).count(), 0);
  assert.equal(await page.getByText(/API Key.*service key/).count(), 0);
  await page.getByRole("button", { name: "Sync Now", exact: true }).click();
  await page.getByText(/Events Synchronized to Supabase Cloud Successfully/).waitFor();
  assert.equal(manualSyncRequests, 1);
  console.log("PASS configured Cloud Sync uses an authenticated AAL2 session.");

  await alerts.click();
  const publisher = page.locator("section").filter({ has: page.getByRole("heading", { name: "Publish a public announcement" }) });
  const title = publisher.getByLabel("English title");
  const body = publisher.getByLabel("English message");
  const reviewed = publisher.getByRole("checkbox", { name: "I reviewed the title and message in English." });
  const publish = publisher.getByRole("button", { name: "Publish & notify", exact: true });
  await title.fill("Pilgrim information");
  await body.fill("English and తెలుగు");
  await publisher.getByText("Use English letters, numbers, and standard punctuation in both fields.").waitFor();
  assert.equal(await publish.isEnabled(), false);
  assert.equal(await reviewed.isEnabled(), false);
  await body.fill("Visit the pilgrim desk today.");
  assert.equal(await publish.isEnabled(), false);
  await publisher.getByRole("button", { name: "Save draft", exact: true }).click();
  await publisher.getByText("Draft saved.", { exact: true }).waitFor();
  const draftRequest = announcementRequests[0];
  assert.equal(draftRequest.p_action, "draft");
  assert.equal(draftRequest.p_english_reviewed, false);
  await reviewed.check();
  await body.fill("Visit the pilgrim desk tomorrow.");
  assert.equal(await reviewed.isChecked(), false);
  assert.equal(await publish.isEnabled(), false);
  await reviewed.check();
  await publish.click();
  assert.equal(announcementRequests.length, 1);
  await publisher.getByRole("button", { name: "Confirm publish & notify", exact: true }).click();
  await publisher.getByText("Announcement published. Web Push queued.", { exact: true }).waitFor();
  assert.deepEqual(announcementRequests[1], {
    p_id: draftRequest.p_id, p_revision: 1, p_action: "notify",
    p_title: "Pilgrim information", p_body: "Visit the pilgrim desk tomorrow.",
    p_event_id: null, p_event_date: null, p_english_reviewed: true,
  });
  await publisher.getByRole("button", { name: "New announcement" }).click();
  await title.fill("Pilgrim hours");
  await body.fill("See today's hours.");
  await reviewed.check();
  await publisher.getByRole("button", { name: "Publish to History only" }).click();
  await publisher.getByText("Announcement published. History only.", { exact: true }).waitFor();
  assert.equal(announcementRequests[2].p_action, "history");
  assert.notEqual(announcementRequests[2].p_id, draftRequest.p_id);

  // A stale successful access response must not reopen a downgraded session.
  await inbox.click();
  await page.getByText("Private fixture feedback", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await page.getByRole("heading", { name: "Update Feedback #FIXTURE-1" }).waitFor();
  let releaseStatus;
  let sawOldRequest;
  const oldRequestStarted = new Promise(resolve => { sawOldRequest = resolve; });
  const oldRequestHeld = new Promise(resolve => { releaseStatus = resolve; });
  holdStatus = () => { sawOldRequest(); return oldRequestHeld; };
  await changeSession("TOKEN_REFRESHED", tokens("aal2"));
  await oldRequestStarted;
  await changeSession("TOKEN_REFRESHED", tokens("aal1"));
  await authenticator.waitFor();
  await assertLocked();
  const staleResponse = page.waitForResponse(async response =>
    response.url().endsWith("/rpc/admin_mfa_status") && response.ok() && await response.json() === "verified");
  releaseStatus();
  await staleResponse;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await assertLocked();

  await page.reload();
  await page.locator('button[title="Admin Login"]').click();
  await authenticator.waitFor();
  await assertLocked();
  await page.locator("form").filter({ has: authenticator }).getByRole("combobox").selectOption({ label: "Primary authenticator" });
  await verifyCode();
  assert.equal(verifiedFactors.at(-1), "fixture-factor-1");
  await changeSession("SIGNED_OUT", null);
  await assertLocked();
  await page.reload();
  await passwordLogin();
  await page.locator("form").filter({ has: authenticator }).getByRole("combobox").selectOption({ label: "Spare authenticator" });
  lifetime = 180;
  await verifyCode();
  assert.equal(verifiedFactors.at(-1), "fixture-factor-2");

  const occurrenceUrl = base + '/calendar?event=admin-time-fixture&eventDay=2027-01-02';
  await page.goto(occurrenceUrl);
  await page.getByRole('button', { name: 'Edit Event', exact: true }).click();
  const start = page.getByLabel('Start time (optional)', { exact: true });
  const end = page.getByLabel('End time (optional)', { exact: true });
  assert.match(await start.inputValue(), /^13:00/);
  assert.match(await end.inputValue(), /^20:00/);
  await page.getByRole('button', { name: 'Clear start time' }).click();
  assert.equal(await start.inputValue(), '');
  assert.match(await end.inputValue(), /^20:00/);
  await Promise.all([
    page.waitForResponse(response => response.url().includes('/rest/v1/events') && response.request().method() === 'POST'),
    page.getByRole('button', { name: 'Save Changes' }).click(),
  ]);
  assert.equal(eventWrites.at(-1).start_time, null);
  assert.equal(eventWrites.at(-1).end_time, '20:00:00');
  assert.equal(eventWrites.at(-1).timing_source, 'unknown');
  assert.equal(eventWrites.at(-1).end_date, '2027-01-04');
  await page.goto(occurrenceUrl);
  await page.getByText('Start time unknown · Ends 8:00 PM (IST)', { exact: true }).filter({ visible: true }).waitFor();
  await page.getByRole('button', { name: 'Edit Event', exact: true }).click();
  assert.equal(await start.inputValue(), '');
  await start.fill('15:15');
  await page.getByRole('button', { name: 'Clear end time' }).click();
  await Promise.all([
    page.waitForResponse(response => response.url().includes('/rest/v1/events') && response.request().method() === 'POST'),
    page.getByRole('button', { name: 'Save Changes' }).click(),
  ]);
  assert.equal(eventWrites.at(-1).start_time, '15:15');
  assert.equal(eventWrites.at(-1).end_time, null);
  assert.equal(eventWrites.at(-1).timing_source, 'admin');
  assert.equal(new Set(eventWrites.map(row => row.id)).size, 1);
  console.log('PASS clear, edit, upsert, and reload optional event timing.');

  // Advance past JWT expiry while refresh is stalled to exercise the local cutoff.
  let finishRefresh;
  holdRefresh = new Promise(resolve => { finishRefresh = resolve; });
  await page.clock.fastForward(181000);
  await assertLocked();
  expired = true;
  finishRefresh();
  holdRefresh = null;

  // A server-denied AAL2 token on refresh must also fail closed.
  await page.addInitScript(session => localStorage.setItem("sb-push-fixture-auth-token", JSON.stringify(session)), tokens("aal2", 3600));
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith("/rpc/admin_mfa_status") && response.status() === 401),
    page.reload(),
  ]);
  const adminButton = page.locator('button[title="Admin Login"]');
  await adminButton.click();
  await page.getByText("This session is not authorized for administrator access.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Push Alerts" }).count(), 0);
  console.log("PASS strict MFA admission, feedback isolation, both authenticator selections, session changes, refresh and expiry.");
} finally {
  await browser?.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
