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
const jwt = aal => [b64({ alg: "HS256", typ: "JWT" }), b64({ sub: id, aal, exp: Math.floor(Date.now()/1000)+3600 }), "fixture"].join(".");
const tokens = aal => ({ access_token: jwt(aal), refresh_token: "synthetic-fixture", expires_in: 3600, token_type: "bearer", user: fakeUser });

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
try {
  browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined });
  const context = await browser.newContext({ serviceWorkers: "block", viewport: {width: 1300, height: 900} });
  const theme = process.env.MFA_TEST_THEME === "dark" ? "dark" : "light";
  await context.addInitScript(theme => localStorage.setItem("tirumala_theme_mode_v2", JSON.stringify(theme)), theme);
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
      case "/auth/v1/token": json = tokens("aal1"); break;
      case "/auth/v1/user": json = fakeUser; break;
      case "/rest/v1/rpc/admin_mfa_status": {
        if (expired) {
          status = 401;
          json = { code: "PGRST303", message: "JWT expired" };
          break;
        }
        const token = (req.headers().authorization || "").split(" ")[1];
        const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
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
  await page.goto(base);
  await page.locator('button[title="Admin Login"]').click();
  await page.getByPlaceholder("Enter admin username").fill(fakeUser.email);
  await page.locator('input[type="password"]').fill("synthetic-password");
  await page.getByRole("button", { name: "Unlock Admin Edit Mode" }).click();
  await page.getByRole("heading", { name: "Administrator authenticator" }).waitFor();
  assert.equal(await page.locator("body").evaluate(body => body.classList.contains("light-theme")), theme === "light");
  await assertReadable(page.getByRole("heading", { name: "Administrator authenticator" }));
  if (process.env.EXPECT_ADMIN_MFA_REQUIRED === "true") {
    assert.equal(await page.getByRole("button", { name: "Push Alerts" }).count(), 0);
  } else {
    await page.getByRole("button", { name: "Continue with password" }).click();
    await page.locator('button[title="Admin Login"], button[title="Admin Portal"]').first().click();
    await page.getByRole("heading", { name: "Administrator authenticator" }).waitFor();
  }
  const setup = page.getByRole("button", { name: "Set up an authenticator" });
  await setup.waitFor();
  await assertReadable(setup);
  await setup.click();
  await page.getByAltText("Authenticator enrollment QR code").waitFor();
  await page.getByLabel("Six-digit code").fill("000000");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page.getByText("Verification failed.", { exact: false }).waitFor();
  await page.getByLabel("Six-digit code").fill("123456");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page.getByRole("button", { name: "Push Alerts" }).waitFor();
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
  expired = true;
  const denied = page.waitForResponse(response => response.url().endsWith("/rpc/admin_mfa_status") && response.status() === 401);
  await page.reload();
  await denied;
  const adminButton = page.locator('button[title="Admin Login"]');
  await adminButton.click();
  await page.getByText("This session is not authorized for administrator access.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Push Alerts" }).count(), 0);
  console.log("PASS primary enrollment, same-session recheck, pending spare resumption and expired-token denial.");
} finally {
  await browser?.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
