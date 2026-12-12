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

  // Download again from a signup's manage link (/m/<token>), which the download email points to.
  // The token is the lead's 256-bit manage token; the file must still be a free or signup download.
  if (typeof payload.token === "string") {
    if (!/^[0-9a-f]{64}$/.test(payload.token)) return respond(400, { error: "This link isn't valid." });
    const url = Deno.env.get("SUPABASE_URL");
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !key) return respond(500, { error: "Download delivery is not configured." });
    const service = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: lead, error: leadError } = await service.from("creator_leads")
      .select("creator_id, block_id").eq("manage_token", payload.token).maybeSingle();
    if (leadError) return respond(500, { error: "Could not check this download. Please try again." });
    if (!lead) return respond(404, { error: "This link isn't valid." });
    const { data: store, error: storeError } = await service.from("creator_storefronts")
      .select("published_blocks").eq("id", lead.creator_id).eq("published", true).maybeSingle();
    if (storeError) return respond(500, { error: "Could not check this download. Please try again." });
    const item = (Array.isArray(store?.published_blocks) ? store.published_blocks : [])
      .find((entry: Record<string, unknown>) => entry.id === lead.block_id);
    const path = typeof item?.filePath === "string" ? item.filePath : "";
    if (!item || item.type !== "download" || item.active !== true || !["lead", "free"].includes(String(item.access))
      || !path.startsWith(`${lead.creator_id}/`) || path.split("/").length !== 2 || path.includes("..")) {
      return respond(404, { error: "This download is no longer available." });
    }
    const { data: signed, error: signError } = await service.storage.from("creator-downloads")
      .createSignedUrl(path, 60, { download: (typeof item.fileName === "string" ? item.fileName.replace(/[\r\n"]/g, "").slice(0, 180) : "") || "download" });
    if (signError || !signed?.signedUrl) return respond(500, { error: "Could not prepare this file. Please try again." });
    return respond(200, { signedUrl: signed.signedUrl, manageToken: payload.token });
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
    return respond(409, { error: "This download is paid. Use checkout to buy it." });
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

  let manageToken = "";
  if (block.access === "lead") {
    if (name.length < 1 || name.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return respond(400, { error: "Enter your name and a valid email address to get this resource." });
    }

    const { data: lead, error: leadError } = await admin.rpc("capture_creator_lead", {
      p_storefront_handle: handle,
      p_block_id: blockId,
      p_customer_name: name,
      p_customer_email: email,
      p_marketing_consent: payload.marketingConsent === true,
      p_source: source,
    });
    if (leadError) {
      // Only intentional exceptions (P0001) carry visitor-facing text.
      if (leadError.code === "P0001") return respond(400, { error: leadError.message });
      console.error("capture_creator_lead failed", leadError.code);
      return respond(500, { error: "Could not save your signup. Please try again." });
    }
    manageToken = (Array.isArray(lead) ? lead[0]?.manage_token : lead?.manage_token) ?? "";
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
  // Analytics must never block delivery.
  if (analyticsError) console.error("record_creator_download_event failed", analyticsError.code);

  return respond(200, { signedUrl: signedFile.signedUrl, manageToken });
});
