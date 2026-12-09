import { isSupportedPushEndpoint } from "./pushEndpoint.js";

async function call(client, method, body) {
  const { data, error } = await client.rpc(method, body);
  // Supabase error details may include request input. Keep it out of browser logs.
  if (method === "register_owned_push_subscription" && error?.code === "PT429") {
    throw new Error("New subscriptions are temporarily limited. Please try again later.");
  }
  if (error) throw new Error("The notification service could not save this change.");
  return data;
}

function lookup(client, endpoint, owner) {
  return call(client, "get_owned_push_subscription", { p_endpoint: endpoint, p_owner_token: owner });
}

async function retireLocal(manager, subscription, owners) {
  if (!await subscription.unsubscribe() && (await manager.getSubscription())?.endpoint === subscription.endpoint) {
    throw new Error("The browser could not replace this subscription. Try again.");
  }
  await owners.forget(subscription.endpoint);
}

async function disableOwnedEndpoint(client, endpoint, owner) {
  const state = await lookup(client, endpoint, owner);
  if (!state?.active) return;
  const disabled = await call(client, "change_owned_push_subscription", {
    p_endpoint: endpoint,
    p_owner_token: owner,
    p_expected_revision: state.revision,
    p_subscribed_temples: null,
  });
  if (!disabled) throw new Error("Notification preferences changed elsewhere. Try again.");
}

async function retireReplacedEndpoints(client, owners, currentEndpoint) {
  for (const endpoint of await (owners.list?.() ?? [])) {
    if (endpoint === currentEndpoint) continue;
    const owner = await owners.get(endpoint);
    if (!owner) continue;
    await disableOwnedEndpoint(client, endpoint, owner);
    await owners.forget(endpoint);
  }
}

export async function savePushSubscription({ client, manager, owners, applicationServerKey, temples }) {
  let subscription = await manager.getSubscription();
  await retireReplacedEndpoints(client, owners, subscription?.endpoint);
  let owner = subscription && await owners.get(subscription.endpoint);
  let state = owner && await lookup(client, subscription.endpoint, owner);

  if (subscription && (!owner || state?.active === false)) {
    // Legacy and inactive endpoints must never be adopted. Only an explicit save calls this path.
    await retireLocal(manager, subscription, owners);
    subscription = null;
    owner = null;
  }

  if (!subscription) {
    subscription = await manager.subscribe({ userVisibleOnly: true, applicationServerKey });
  }

  const { endpoint, keys } = subscription.toJSON();
  if (!isSupportedPushEndpoint(endpoint) || !keys?.p256dh || !keys?.auth) {
    throw new Error("This browser's push subscription is unsupported.");
  }

  owner ??= await owners.getOrCreate(endpoint);
  if (!state || state.active === false) {
    state = await call(client, "register_owned_push_subscription", {
      p_endpoint: endpoint,
      p_p256dh: keys.p256dh,
      p_auth: keys.auth,
      p_owner_token: owner,
      p_subscribed_temples: temples,
    });
  }

  if (!state?.active) {
    // An endpoint collision can occur if a provider issues the same endpoint again.
    // Drop this local subscription so another explicit save can request a different one.
    await retireLocal(manager, subscription, owners);
    throw new Error("This browser needs a new subscription. Please try Enable again.");
  }

  if (state.temples.length !== temples.length || !temples.every(temple => state.temples.includes(temple))) {
    const saved = await call(client, "change_owned_push_subscription", {
      p_endpoint: endpoint,
      p_owner_token: owner,
      p_expected_revision: state.revision,
      p_subscribed_temples: temples,
    });
    if (!saved) throw new Error("Notification preferences changed elsewhere. Try again.");
  }
  return subscription;
}

export async function disablePushSubscription({ client, manager, owners }) {
  const subscription = await manager.getSubscription();
  await retireReplacedEndpoints(client, owners, subscription?.endpoint);
  if (!subscription) return;
  const owner = await owners.get(subscription.endpoint);
  if (owner) await disableOwnedEndpoint(client, subscription.endpoint, owner);
  // A legacy browser can revoke delivery through its push provider, but cannot write its legacy row.
  await retireLocal(manager, subscription, owners);
}
