import { createClient } from '@supabase/supabase-js';

export function createNotificationDatabase(origin: string, key: string, schema: string, request = fetch) {
  let requests = 0;
  const client = createClient(origin, key, {
    db: { schema, retry: false },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => {
      const target = new URL(input instanceof Request ? input.url : input);
      if (target.origin !== origin || !target.pathname.startsWith('/rest/v1/')) {
        throw new Error('Unexpected notification database destination.');
      }
      requests++;
      const timeout = AbortSignal.timeout(5000);
      const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
      const headers = new Headers(init?.headers);
      if (key.startsWith('sb_secret_')) headers.delete('authorization');
      return request(input, { ...init, headers, redirect: 'error', signal });
    } },
  });
  return { client, count: () => requests };
}
