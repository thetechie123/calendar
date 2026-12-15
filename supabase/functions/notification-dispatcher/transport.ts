import { Buffer } from 'node:buffer';
import { createECDH } from 'node:crypto';
import webPush from 'web-push';
import { isSupportedPushEndpoint } from '../../../src/utils/pushEndpoint.js';

type Subscriber = { endpoint: string; p256dh: string; auth: string };
type Vapid = { subject: string; publicKey: string; privateKey: string };

export function createEdgeTransport(vapid: Vapid, http = fetch) {
  webPush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  const pair = createECDH('prime256v1');
  pair.setPrivateKey(Buffer.from(vapid.privateKey, 'base64url'));
  if (pair.getPublicKey().toString('base64url') !== vapid.publicKey) throw new Error('VAPID key pair does not match.');
  return async (sub: Subscriber, payload: unknown, ttl = 60) => {
    if (!isSupportedPushEndpoint(sub.endpoint)) throw new Error('Unsupported push destination.');
    // Use the pinned library for RFC 8291 encryption and RFC 8292 signing. Delivery uses Fetch.
    const request = webPush.generateRequestDetails({
      endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth },
    }, JSON.stringify(payload), { TTL: ttl, vapidDetails: vapid });
    const headers = new Headers(request.headers);
    headers.delete('content-length');
    const response = await http(request.endpoint, {
      method: request.method,
      headers,
      body: new Uint8Array(request.body),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    await response.body?.cancel();
    if (!response.ok) throw Object.assign(new Error('Push provider declined the request.'), { statusCode: response.status });
  };
}
