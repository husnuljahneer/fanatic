// Public. Re-download a paid file from the buyer's manage link.
//   { token }           the download bought with this order token (previous behaviour)
//   { token, orderId }  one download in the checkout the token belongs to (an add-on, or a file
//                       bought together with a booking, webinar seat or question)
import { adminClient, HttpError, respond, serve, signDownload, UUID } from "../_shared/http.ts";

serve(async (_request, body) => {
  const token = typeof body.token === "string" ? body.token : "";
  const orderId = typeof body.orderId === "string" ? body.orderId : "";
  if (!/^[0-9a-f]{64}$/.test(token)) throw new HttpError(400, "This link isn't valid.");
  if (orderId && !UUID.test(orderId)) throw new HttpError(400, "This link isn't valid.");
  const admin = adminClient();

  if (orderId) {
    const { data, error } = await admin.rpc("get_order_download", { p_token: token, p_order_id: orderId });
    if (error) throw new HttpError(500, "Could not check this purchase. Please try again.");
    const file = (Array.isArray(data) ? data[0] : data) as { file_path: string; file_name: string | null } | null;
    if (!file?.file_path) throw new HttpError(409, "This purchase doesn't include a download right now.");
    return respond(200, { signedUrl: await signDownload(admin, file.file_path, file.file_name) });
  }

  const { data: order, error } = await admin.from("orders")
    .select("block_type, status, fulfillment_status, file_path, file_name, erased_at")
    .eq("manage_token", token)
    .maybeSingle();
  if (error) throw new HttpError(500, "Could not check this purchase. Please try again.");
  if (!order || order.erased_at || order.block_type !== "download") throw new HttpError(404, "This link isn't valid.");
  if (!["paid", "partially_refunded"].includes(order.status) || order.fulfillment_status !== "fulfilled" || !order.file_path) {
    throw new HttpError(409, "This purchase doesn't include a download right now.");
  }
  return respond(200, { signedUrl: await signDownload(admin, order.file_path, order.file_name) });
});
