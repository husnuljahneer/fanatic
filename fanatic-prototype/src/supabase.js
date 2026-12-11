import { createClient } from '@supabase/supabase-js';

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || import.meta.env.NEXT_PUBLIC_SUPABASE_URL)?.trim();
const supabaseAnonKey = (
  import.meta.env.VITE_SUPABASE_ANON_KEY
  || import.meta.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  || import.meta.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
)?.trim();
let client;

export const supabaseConfigError = [
  'VITE_SUPABASE_URL=https://your-project.supabase.co',
  'VITE_SUPABASE_ANON_KEY=your-public-anon-key',
].join('\n');

export function createSupabaseClient() {
  if (!supabaseUrl || !supabaseAnonKey) return null;
  client ??= createClient(supabaseUrl, supabaseAnonKey);
  return client;
}
