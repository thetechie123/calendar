import { createClient } from '@supabase/supabase-js';
import { SUPABASE_DB_SCHEMA } from '../config/cloudConfig.js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Supabase environment variables are missing.');
}

export const supabase = createClient(
  supabaseUrl,
  supabaseAnonKey,
  { db: { schema: SUPABASE_DB_SCHEMA } }
);
