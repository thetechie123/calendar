import { createHmac, timingSafeEqual } from 'node:crypto';

const encoder = new TextEncoder();
const credential = /^[0-9a-f]{64,128}$/i;
const utcTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const minuteTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/;

export function httpsOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (value === url.origin || value === url.origin + '/') ? url.origin : null;
  } catch {
    return null;
  }
}

export function exactProjectOrigin(platform, expected) {
  const origin = httpsOrigin(platform);
  return origin && origin === httpsOrigin(expected) && /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(origin) ? origin : null;
}

export function isDispatcherCredential(value) {
  return typeof value === 'string' && credential.test(value);
}

export function cronRequest(req, secret, { requireTick = true, now = Date.now() } = {}) {
  if (req.method !== 'POST') return { response: new Response(null, { status: 405, headers: { Allow: 'POST' } }) };
  const supplied = req.headers.get('x-notification-cron-secret');
  if (!isDispatcherCredential(secret) || !isDispatcherCredential(supplied)
    || supplied.length !== secret.length || !timingSafeEqual(encoder.encode(supplied), encoder.encode(secret))) {
    return { response: new Response(null, { status: 401 }) };
  }
  const timestamp = req.headers.get('x-notification-scheduled-at');
  if (!timestamp && !requireTick) return { tick: null };
  const tick = utcTimestamp.test(timestamp ?? '') ? Date.parse(timestamp) : NaN;
  if (!Number.isFinite(tick)) return { response: Response.json({ error: 'invalid_tick' }, { status: 400 }) };
  if (now - tick > 120_000 || tick - now > 30_000) {
    return { response: Response.json({ error: 'tick_outside_window' }, { status: 409 }) };
  }
  return { tick };
}

export function signedCronRequest(req, secret, { origin, now = Date.now() }) {
  if (req.method !== 'POST') return { response: new Response(null, { status: 405, headers: { Allow: 'POST' } }) };
  const unauthorized = () => ({ response: new Response(null, { status: 401 }) });
  const signature = req.headers.get('x-notification-cron-signature');
  const timestamp = req.headers.get('x-notification-scheduled-at') ?? '';
  if (!origin || !isDispatcherCredential(secret) || !/^[a-f0-9]{64}$/.test(signature ?? '')
      || !minuteTimestamp.test(timestamp)) return unauthorized();
  const tick = Date.parse(timestamp);
  if (!Number.isFinite(tick) || new Date(tick).toISOString() !== timestamp) return unauthorized();
  const context = origin + '\n/functions/v1/notification-dispatcher\n' + timestamp;
  const expected = createHmac('sha256', secret).update(context).digest('hex');
  if (!timingSafeEqual(encoder.encode(expected), encoder.encode(signature))) return unauthorized();
  if (now - tick > 120_000 || tick - now > 30_000) {
    return { response: Response.json({ error: 'tick_outside_window' }, { status: 409 }) };
  }
  return { tick, timestamp };
}
