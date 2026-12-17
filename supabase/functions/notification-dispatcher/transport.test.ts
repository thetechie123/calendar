import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createECDH, randomBytes } from 'node:crypto';
import ece from 'npm:http_ece@1.2.0';
import webPush from 'web-push';
import { createEdgeTransport } from './transport.ts';

Deno.test('initializes the Node Buffer global when the bundled Edge runtime omits it', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Buffer');
  try {
    Object.defineProperty(globalThis, 'Buffer', { value: undefined, configurable: true, writable: true });
    createEdgeTransport({ ...webPush.generateVAPIDKeys(), subject: 'mailto:fixture@example.org' });
    assert.equal(globalThis.Buffer, Buffer);
  } finally {
    if (original) Object.defineProperty(globalThis, 'Buffer', original);
    else Reflect.deleteProperty(globalThis, 'Buffer');
  }
});

Deno.test('Edge request encrypts and signs Web Push with no provider connection', async () => {
  const client = createECDH('prime256v1');
  client.generateKeys();
  const auth = randomBytes(16);
  const vapid = { ...webPush.generateVAPIDKeys(), subject: 'mailto:fixture@example.org' };
  const payload = { title: 'Synthetic Seva' };
  const endpoint = 'https://fcm.googleapis.com/fcm/send/mock-edge-fixture';
  let requests = 0;
  const transport = createEdgeTransport(vapid, async (target, init) => {
    requests++;
    assert.equal(target, endpoint);
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('ttl'), '45');
    assert.equal(headers.get('content-encoding'), 'aes128gcm');
    const decoded = ece.decrypt(Buffer.from(init?.body as Uint8Array), {
      version: 'aes128gcm', privateKey: client, authSecret: auth,
    });
    assert.deepEqual(JSON.parse(decoded.toString()), payload);

    const match = /^vapid t=([^,]+), k=(.+)$/.exec(headers.get('authorization') ?? '');
    assert.ok(match);
    assert.equal(match[2], vapid.publicKey);
    const [head, body, signature] = match[1].split('.');
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
    assert.equal(claims.aud, new URL(endpoint).origin);
    assert.equal(claims.sub, vapid.subject);
    const key = await crypto.subtle.importKey('raw', Uint8Array.from(Buffer.from(vapid.publicKey, 'base64url')),
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    assert(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key,
      Uint8Array.from(Buffer.from(signature, 'base64url')), new TextEncoder().encode(head + '.' + body)));
    return new Response(null, { status: 201 });
  });
  const subscription = { endpoint, p256dh: client.getPublicKey().toString('base64url'), auth: auth.toString('base64url') };
  await transport(subscription, payload, 45);
  await assert.rejects(transport({ ...subscription, endpoint: 'http://127.0.0.1' }, payload));
  assert.equal(requests, 1);
});
