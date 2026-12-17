import { createClient } from '@supabase/supabase-js';

export function createEventWorkerClient(url, key) {
  if (!key.startsWith('sb_secret_')) {
    return createClient(url, key, {
      global: { fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }) },
    });
  }

  const origin = new URL(url).origin;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch(input, init) {
        const target = new URL(input instanceof Request ? input.url : input);
        if (target.origin !== origin || !target.pathname.startsWith('/rest/v1/')) {
          throw new Error('Unexpected event worker database destination.');
        }
        // Publishable/secret API keys use the apikey header supplied by the SDK.
        const headers = new Headers(init?.headers);
        headers.delete('authorization');
        return fetch(input, { ...init, headers, redirect: 'error' });
      },
    },
  });
}
