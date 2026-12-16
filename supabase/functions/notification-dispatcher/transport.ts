import { Buffer } from 'node:buffer';
import { createECDH } from 'node:crypto';
import webPush from 'web-push';
import { isSupportedPushEndpoint } from '../../../src/utils/pushEndpoint.js';

type Subscriber = { endpoint: string; p256dh: string; auth: string };
type Vapid = { subject: string; publicKey: string; privateKey: string };

export function createEdgeTransport(vapid: Vapid, http = fetch) {
  // The Edge API bundle can omit Node's global even though web-push's ECE dependency uses it.
  if (typeof globalThis.Buffer === 'undefined') {
    Object.defineProperty(globalThis, 'Buffer', { value: Buffer, configurable: true, writable: true });
  }
  const subject = new URL(vapid.subject);
  const email = /^mailto:[^@\s?#]+@[^@\s?#]+$/i.test(vapid.subject);
  if (!email && (subject.protocol !== 'https:' || subject.username || subject.password)) {
    throw new Error('Invalid VAPID subject.');
  }
  if (!/^[A-Za-z0-9_-]{87}$/.test(vapid.publicKey) || !/^[A-Za-z0-9_-]{43}$/.test(vapid.privateKey)) {
    throw new Error('Invalid VAPID credentials.');
  }
  const pair = createECDH('prime256v1');
  pair.setPrivateKey(Buffer.from(vapid.privateKey, 'base64url'));
  if (pair.getPublicKey().toString('base64url') !== vapid.publicKey) throw new Error('VAPID key pair does not match.');
  return async (sub: Subscriber, payload: unknown, ttl = 60) => {
    if (!isSupportedPushEndpoint(sub.endpoint) || !/^[A-Za-z0-9_-]{87}$/.test(sub.p256dh) || !/^[A-Za-z0-9_-]{22}$/.test(sub.auth)) {
      throw Object.assign(new Error('Invalid push subscription.'), { statusCode: 400, beforeProvider: true });
    }
    // Use the pinned library for RFC 8291 encryption and RFC 8292 signing. Delivery uses Fetch.
    let request;
    try {
      request = webPush.generateRequestDetails({
        endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth },
      }, JSON.stringify(payload), { TTL: ttl, vapidDetails: vapid });
    } catch (error) {
      // An unsupported crypto runtime or encryption failure did not reach the provider.
      // Keep it distinct from HTTP 404/410 so the subscriber cannot be retired.
      throw Object.assign(new Error('Could not encrypt Web Push.'), { statusCode: 400, beforeProvider: true, cause: error });
    }
    const headers = new Headers(request.headers);
    headers.delete('content-length');
    const response = await http(request.endpoint, {
      method: request.method,
      headers,
      body: new Uint8Array(request.body),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    await response.body?.cancel().catch(() => {});
    if (!response.ok) throw Object.assign(new Error('Push provider declined the request.'), { statusCode: response.status });
  };
}
