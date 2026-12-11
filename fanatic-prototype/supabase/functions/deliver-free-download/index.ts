import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function respond(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return respond(405, { error: "Use POST to request this download." });

  let payload: Record<string, unknown>;
  try {
    payload = await request.json();
  } catch {
    return respond(400, { error: "The download request is invalid." });
  }

  const handle = typeof payload.handle === "string" ? payload.handle.toLowerCase().trim() : "";
  const blockId = typeof payload.blockId === "string" ? payload.blockId.trim() : "";
  const name = typeof payload.name === "string" ? payload.name.trim() : "";
  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
  const source = typeof payload.source === "string" ? payload.source.slice(0, 120) : "";

  if (!/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/.test(handle) || !blockId || blockId.length > 80) {
    return respond(400, { error: "This download request is invalid." });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return respond(500, { error: "Download delivery is not configured." });
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: storefront, error: storefrontError } = await admin
    .from("creator_storefronts")
    .select("id,published_blocks")
    .eq("published_handle", handle)
    .eq("published", true)
    .maybeSingle();

  if (storefrontError) return respond(500, { error: "Could not check this download. Please try again." });
  if (!storefront) return respond(404, { error: "This creator page is not available." });

  const blocks = Array.isArray(storefront.published_blocks) ? storefront.published_blocks : [];
  const block = blocks.find((item: Record<string, unknown>) => item.id === blockId);
  if (!block || block.type !== "download" || block.active !== true) {
    return respond(404, { error: "This download is not available." });
  }

  if (block.access === "paid") {
    return respond(409, { error: "Paid downloads are not available yet." });
  }
  if (block.access !== "free" && block.access !== "lead") {
    return respond(400, { error: "This download has invalid access settings." });
  }

  const filePath = typeof block.filePath === "string" ? block.filePath : "";
  const fileName = typeof block.fileName === "string"
    ? block.fileName.replace(/[\r\n"]/g, "").slice(0, 180) || "download"
    : "download";
  if (!filePath.startsWith(`${storefront.id}/`) || filePath.split("/").length !== 2 || filePath.split("/").includes("..")) {
    return respond(404, { error: "The creator has not attached a valid file." });
  }

  if (block.access === "lead") {
    if (name.length < 1 || name.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return respond(400, { error: "Enter your name and a valid email address to get this resource." });
    }

    const { error: leadError } = await admin.rpc("capture_creator_lead", {
      p_storefront_handle: handle,
      p_block_id: blockId,
      p_customer_name: name,
      p_customer_email: email,
      p_marketing_consent: payload.marketingConsent === true,
      p_source: source,
    });
    if (leadError) return respond(400, { error: leadError.message || "Could not save your signup. Please try again." });
  }

  const { data: signedFile, error: signedFileError } = await admin.storage
    .from("creator-downloads")
    .createSignedUrl(filePath, 60, { download: fileName });
  if (signedFileError || !signedFile?.signedUrl) {
    return respond(500, { error: "Could not prepare this file. Please try again." });
  }

  const { error: analyticsError } = await admin.rpc("record_creator_download_event", {
    p_creator_id: storefront.id,
    p_block_id: blockId,
    p_source: source,
  });
  if (analyticsError) return respond(500, { error: "The download could not be completed. Please try again." });

  return respond(200, { signedUrl: signedFile.signedUrl });
});
