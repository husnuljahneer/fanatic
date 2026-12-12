import { createClient } from '@supabase/supabase-js';
import { supabaseAnonKey, supabaseUrl } from './config.js';

export { supabaseConfigError } from './config.js';

let client;

// Full SDK (auth, storage, realtime). Imported only by the creator studio chunk.
export function createSupabaseClient() {
  if (!supabaseUrl || !supabaseAnonKey) return null;
  client ??= createClient(supabaseUrl, supabaseAnonKey);
  return client;
}
