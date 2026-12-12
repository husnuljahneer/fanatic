import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

export function respond(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// Wraps a handler with CORS, method check, JSON parsing and uniform error responses.
// Unexpected errors are logged server-side and never echoed to the caller.
export function serve(handler: (request: Request, body: Record<string, unknown>) => Promise<Response>) {
  Deno.serve(async (request: Request) => {
    if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
    if (request.method !== "POST") return respond(405, { error: "Use POST." });
    let body: Record<string, unknown>;
    try {
      const parsed = await request.json();
      body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return respond(400, { error: "The request is invalid." });
    }
    try {
      return await handler(request, body);
    } catch (error) {
      if (error instanceof HttpError) return respond(error.status, { error: error.message });
      console.error(error);
      return respond(500, { error: "Something went wrong on our side. Please try again." });
    }
  });
}

export function adminClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new HttpError(500, "This service is not configured.");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

// Resolves the signed-in creator from the caller's JWT, and returns a client that acts as them (RLS applies).
export async function requireUser(request: Request) {
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const authorization = request.headers.get("Authorization") ?? "";
  const jwt = authorization.replace(/^Bearer\s+/i, "");
  if (!url || !anonKey || !jwt) throw new HttpError(401, "Sign in to continue.");
  const userClient = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });
  const { data, error } = await userClient.auth.getUser(jwt);
  if (error || !data?.user) throw new HttpError(401, "Your session has expired. Sign in again.");
  return { user: data.user, userClient };
}

export const str = (value: unknown, max = 200) => (typeof value === "string" ? value.trim().slice(0, max) : "");
export const isEmail = (value: string) => value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
export const HANDLE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Database exceptions raised on purpose (P0001) carry visitor-facing text; anything else is internal.
export function rpcError(error: { code?: string; message?: string } | null, fallback: string) {
  if (!error) return null;
  if (error.code === "P0001" && error.message) return new HttpError(400, error.message);
  console.error(error);
  return new HttpError(500, fallback);
}

export async function signDownload(admin: SupabaseClient, filePath: string, fileName: string | null) {
  const { data, error } = await admin.storage
    .from("creator-downloads")
    .createSignedUrl(filePath, 60, { download: (fileName || "download").replace(/[\r\n"]/g, "").slice(0, 180) || "download" });
  if (error || !data?.signedUrl) {
    console.error(error);
    throw new HttpError(500, "Could not prepare this file. Please try again.");
  }
  return data.signedUrl;
}
