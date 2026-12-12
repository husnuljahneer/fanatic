import { supabaseAnonKey, supabaseUrl } from './config.js';

// Minimal fetch-based client for public pages. It exposes the same { data, error } shape
// as supabase-js for the two calls visitors need, without shipping auth/storage/realtime.

const headers = () => ({
  apikey: supabaseAnonKey,
  Authorization: `Bearer ${supabaseAnonKey}`,
  'Content-Type': 'application/json',
});

async function readJson(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

export function createPublicClient() {
  if (!supabaseUrl || !supabaseAnonKey) return null;
  return {
    async rpc(name, params = {}) {
      try {
        const response = await fetch(`${supabaseUrl}/rest/v1/rpc/${encodeURIComponent(name)}`, {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify(params),
        });
        const body = await readJson(response);
        if (!response.ok) return { data: null, error: { message: body?.message || `Request failed (${response.status})`, code: body?.code, status: response.status } };
        return { data: body, error: null };
      } catch (requestError) {
        return { data: null, error: { message: 'Network error. Check your connection and try again.', cause: requestError } };
      }
    },
    functions: {
      async invoke(name, { body } = {}) {
        try {
          const response = await fetch(`${supabaseUrl}/functions/v1/${encodeURIComponent(name)}`, {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify(body ?? {}),
          });
          const data = await readJson(response);
          // Surface the function's own error message instead of a generic non-2xx error.
          if (!response.ok) return { data: null, error: { message: data?.error || data?.message || `Request failed (${response.status})`, status: response.status } };
          return { data, error: null };
        } catch (requestError) {
          return { data: null, error: { message: 'Network error. Check your connection and try again.', cause: requestError } };
        }
      },
    },
  };
}
