// Creator-only. Deletes the creator's account, storefront, contacts and uploaded files.
// Paid order records are kept (creator_id set to null) for tax and dispute obligations.
import { adminClient, HttpError, requireUser, respond, serve } from "../_shared/http.ts";

async function removeFolder(admin: ReturnType<typeof adminClient>, bucket: string, folder: string) {
  for (let page = 0; page < 50; page += 1) {
    const { data, error } = await admin.storage.from(bucket).list(folder, { limit: 100 });
    if (error) throw new HttpError(500, "Could not delete your files. Nothing was deleted; try again.");
    if (!data?.length) return;
    const { error: removeError } = await admin.storage.from(bucket).remove(data.map((item) => `${folder}/${item.name}`));
    if (removeError) throw new HttpError(500, "Could not delete your files. Try again.");
    if (data.length < 100) return;
  }
}

serve(async (request, body) => {
  const { user } = await requireUser(request);
  const admin = adminClient();
  const { data: store } = await admin.from("creator_storefronts").select("handle, published_handle").eq("id", user.id).maybeSingle();
  const expected = store?.published_handle || store?.handle || user.email;
  if (typeof body.confirm !== "string" || body.confirm.trim().toLowerCase() !== String(expected).toLowerCase()) {
    throw new HttpError(400, "Type your handle exactly to confirm deletion.");
  }

  // Buyers who paid for something still ahead must be served or refunded first.
  const nowIso = new Date().toISOString();
  const { count: upcomingPaid } = await admin.from("appointments")
    .select("id", { count: "exact", head: true })
    .eq("creator_id", user.id).eq("status", "confirmed").eq("is_paid", true).gt("starts_at", nowIso);
  const { count: upcomingWebinars } = await admin.from("orders")
    .select("id", { count: "exact", head: true })
    .eq("creator_id", user.id).eq("block_type", "webinar").eq("status", "paid");
  if ((upcomingPaid ?? 0) > 0) {
    throw new HttpError(409, "You have upcoming paid bookings. Refund or complete them before deleting your account.");
  }
  if ((upcomingWebinars ?? 0) > 0) {
    const { count } = await admin.from("creator_webinar_registrations")
      .select("id", { count: "exact", head: true })
      .eq("creator_id", user.id).gt("starts_at", nowIso);
    if ((count ?? 0) > 0) throw new HttpError(409, "You have paid webinar registrations for upcoming sessions. Refund them before deleting your account.");
  }

  // Live subscriptions keep charging members after the payout account is gone. A missing table
  // (memberships migration not applied yet) reports an error with no count: treat it as none.
  const { count: liveMembers } = await admin.from("memberships")
    .select("id", { count: "exact", head: true })
    .eq("creator_id", user.id).is("erased_at", null).in("status", ["authenticated", "active", "pending", "halted"]);
  if ((liveMembers ?? 0) > 0) {
    throw new HttpError(409, "You have active members. Cancel their memberships before deleting your account.");
  }

  await removeFolder(admin, "creator-downloads", user.id);
  await removeFolder(admin, "creator-media", user.id);
  const { error } = await admin.auth.admin.deleteUser(user.id);
  if (error) throw new HttpError(500, "Could not delete your account. Your files were removed; try again or contact support.");
  return respond(200, { deleted: true });
});
