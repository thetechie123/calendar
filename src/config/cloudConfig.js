const supabaseUrl = import.meta.env?.VITE_SUPABASE_URL?.trim();

export const SUPABASE_DB_SCHEMA = import.meta.env?.VITE_SUPABASE_DB_SCHEMA?.trim() || "public";

export const CLOUD_CONFIG = {
  endpointUrl: supabaseUrl ? supabaseUrl.replace(/\/$/, "") + "/rest/v1" : "",
  apiKey: import.meta.env?.VITE_SUPABASE_ANON_KEY?.trim() || "",
  schema: SUPABASE_DB_SCHEMA,
  autoSync: true,
  provider: "supabase_rest"
};
