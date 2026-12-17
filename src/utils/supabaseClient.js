import { createClient } from '@supabase/supabase-js';
import { SUPABASE_DB_SCHEMA } from '../config/cloudConfig.js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();

if (!supabaseUrl || !supabaseKey) {
  throw new Error('Supabase environment variables are missing.');
}

function fetchWithPublishableKey(input, init) {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  // Keep session JWTs and remove only the SDK's publishable-key bearer fallback.
  if (headers.get('Authorization') === `Bearer ${supabaseKey}`) {
    headers.delete('Authorization');
  }
  return fetch(input, { ...init, headers });
}

export const supabase = createClient(
  supabaseUrl,
  supabaseKey,
  {
    db: { schema: SUPABASE_DB_SCHEMA },
    ...(supabaseKey.startsWith('sb_publishable_') && { global: { fetch: fetchWithPublishableKey } }),
  }
);
