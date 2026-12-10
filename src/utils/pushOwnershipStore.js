const DATABASE = "tirumala-push-ownership";
const STORE = "subscriptions";

function openOwnershipStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Push ownership storage is busy."));
  });
}

async function ownerTransaction(mode, operation) {
  const db = await openOwnershipStore();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      let result;
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(transaction.error || new Error("Push ownership storage failed."));
      operation(transaction.objectStore(STORE), value => { result = value; });
    });
  } finally {
    db.close();
  }
}

export function getPushOwner(endpoint) {
  return ownerTransaction("readonly", (store, finish) => {
    const request = store.get(endpoint);
    request.onsuccess = () => finish(request.result ?? null);
  });
}

export function listOwnedPushEndpoints() {
  return ownerTransaction("readonly", (store, finish) => {
    const request = store.getAllKeys();
    request.onsuccess = () => finish(request.result);
  });
}

export function getOrCreatePushOwner(endpoint) {
  const token = Array.from(crypto.getRandomValues(new Uint8Array(32)),
    byte => byte.toString(16).padStart(2, "0")).join("");
  // IndexedDB serializes read/write transactions across tabs.
  return ownerTransaction("readwrite", (store, finish) => {
    const request = store.get(endpoint);
    request.onsuccess = () => {
      if (request.result) {
        finish(request.result);
        return;
      }
      store.add(token, endpoint);
      finish(token);
    };
  });
}

export function forgetPushOwner(endpoint) {
  return ownerTransaction("readwrite", (store) => { store.delete(endpoint); });
}
