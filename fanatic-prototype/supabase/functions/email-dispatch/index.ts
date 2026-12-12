// Cron-only. Sends queued email through Resend. Scheduled every minute by pg_cron + pg_net (see README).
// Authorised by `Authorization: Bearer <CRON_SECRET>` (deploy with --no-verify-jwt: the secret isn't a JWT).
//
// Each run: housekeeping (expire stale rows, purge 30-day-old history) → queue due reminders → claim a batch
// (FOR UPDATE SKIP LOCKED, transactional mail first) → render → POST /emails with Idempotency-Key = outbox id
// → complete_email (sent / retry with backoff / failed / skipped). Overlapping runs never claim the same row.
// Without RESEND_API_KEY (or the other email secrets) it answers 503 and leaves rows pending: they expire
// instead of going out stale once email is switched on.
import { adminClient, HttpError, respond, serve } from "../_shared/http.ts";
import { createUnsubscribeToken, readEmailConfig, sendWithResend, timingSafeEqual } from "../_shared/email.ts";
import { buildResendBody, type CreatorContext, type OutboxRow, type RenderContext } from "../_shared/email-templates.ts";

const intEnv = (name: string, fallback: number, min: number, max: number) => {
  const value = Number(Deno.env.get(name));
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
};

// Resend's default limit is 2 requests per second per team.
const BATCH_SIZE = intEnv("EMAIL_BATCH_SIZE", 40, 1, 200);
const SENDS_PER_SECOND = intEnv("EMAIL_SENDS_PER_SECOND", 2, 1, 50);
const TIME_BUDGET_MS = 50_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function complete(admin: ReturnType<typeof adminClient>, id: string, status: string, providerId: string | null = null, error: string | null = null) {
  const { error: rpcError } = await admin.rpc("complete_email", { p_id: id, p_status: status, p_provider_message_id: providerId, p_error: error });
  // The row stays 'sending' and is recovered after 10 minutes; Resend's idempotency covers the resend.
  if (rpcError) console.error("complete_email failed", rpcError.code);
}

serve(async (request) => {
  const cronSecret = Deno.env.get("CRON_SECRET") ?? "";
  if (!cronSecret) throw new HttpError(503, "Email isn't set up yet.");
  const bearer = (request.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!timingSafeEqual(bearer, cronSecret)) throw new HttpError(401, "Not authorised.");

  const admin = adminClient();
  const started = Date.now();

  const maintenance = await admin.rpc("email_outbox_maintenance");
  if (maintenance.error) console.error("email_outbox_maintenance failed", maintenance.error.code);
  const reminders = await admin.rpc("enqueue_due_reminders");
  if (reminders.error) console.error("enqueue_due_reminders failed", reminders.error.code);

  const { config, missing } = readEmailConfig((name) => Deno.env.get(name));
  if (!config) {
    await admin.rpc("record_email_dispatch_run", { p_configured: false, p_sent: 0, p_error: "not_configured" });
    console.warn("email-dispatch: not configured; missing", missing.join(", "));
    return respond(503, { error: "Email isn't set up yet.", reminders: reminders.data ?? 0 });
  }

  const { data: claimed, error: claimError } = await admin.rpc("claim_email_batch", { p_limit: BATCH_SIZE });
  if (claimError) {
    console.error("claim_email_batch failed", claimError.code);
    throw new HttpError(500, "Could not claim email.");
  }
  const rows = (Array.isArray(claimed) ? claimed : []) as OutboxRow[];

  // Context for every creator and broadcast in this batch, fetched once.
  const creatorIds = [...new Set(rows.map((row) => row.creator_id).filter(Boolean))] as string[];
  const creators = new Map<string, CreatorContext>();
  if (creatorIds.length) {
    const { data, error } = await admin.rpc("get_email_creator_context", { p_creator_ids: creatorIds });
    if (error) console.error("get_email_creator_context failed", error.code);
    for (const item of (data ?? []) as (CreatorContext & { creator_id: string })[]) creators.set(item.creator_id, item);
  }
  const broadcastIds = [...new Set(rows.map((row) => (row.kind === "broadcast" ? String(row.payload?.broadcast_id ?? "") : "")).filter(Boolean))];
  const broadcasts = new Map<string, { subject: string; body: string; status: string; creator_id: string }>();
  if (broadcastIds.length) {
    const { data, error } = await admin.from("email_broadcasts").select("id, creator_id, subject, body, status").in("id", broadcastIds);
    if (error) console.error("email_broadcasts read failed", error.code);
    for (const item of data ?? []) broadcasts.set(item.id, item);
  }

  const counts = { claimed: rows.length, sent: 0, retried: 0, failed: 0, skipped: 0, released: 0 };
  const interval = Math.ceil(1000 / SENDS_PER_SECOND);
  let stopReason = "";

  for (const row of rows) {
    if (stopReason || Date.now() - started > TIME_BUDGET_MS) {
      await complete(admin, row.id, "release");
      counts.released += 1;
      continue;
    }
    const creator = row.creator_id ? creators.get(row.creator_id) ?? null : null;
    if (row.creator_id && (!creator || !creator.display_name)) {
      // Context lookup failed: try again later rather than send a half-rendered email.
      await complete(admin, row.id, "retry", null, "context_unavailable");
      counts.retried += 1;
      continue;
    }

    const context: RenderContext = { appUrl: config.appUrl, fromAddress: config.fromAddress, creator };
    if (row.kind === "broadcast") {
      const broadcast = broadcasts.get(String(row.payload?.broadcast_id ?? ""));
      const isTest = row.payload?.is_test === true;
      if (!broadcast || broadcast.creator_id !== row.creator_id || (!isTest && broadcast.status === "cancelled")) {
        await complete(admin, row.id, "skipped", null, "broadcast_unavailable");
        counts.skipped += 1;
        continue;
      }
      context.broadcast = broadcast;
      const token = await createUnsubscribeToken(config.unsubscribeSecret, row.creator_id as string, row.to_email);
      context.unsubscribe = {
        pageUrl: `${config.appUrl}/u/${token}`,
        oneClickUrl: `${config.functionsUrl}/email-unsubscribe?token=${token}`,
      };
    }

    let body;
    try {
      body = buildResendBody(row, context);
    } catch (renderError) {
      console.error("render failed", row.kind, (renderError as Error).message?.slice(0, 60));
      await complete(admin, row.id, "failed", null, `render_${(renderError as Error).message ?? "error"}`);
      counts.failed += 1;
      continue;
    }

    const sendStarted = Date.now();
    const outcome = await sendWithResend(config.apiKey, body, row.id);
    if (outcome.ok) {
      await complete(admin, row.id, "sent", outcome.id);
      counts.sent += 1;
    } else {
      await complete(admin, row.id, outcome.retry ? "retry" : "failed", null, outcome.code);
      if (outcome.retry) counts.retried += 1;
      else counts.failed += 1;
      if (outcome.stop) {
        stopReason = outcome.code;
        console.error("email-dispatch: stopping this run", outcome.code);
      }
    }
    const wait = interval - (Date.now() - sendStarted);
    if (wait > 0) await sleep(wait);
  }

  // A rejected key or unverified domain means sending isn't really set up: the studio says so and
  // broadcasts can't be queued until a run succeeds.
  const credentialsRejected = /^resend_40[13]/.test(stopReason);
  await admin.rpc("record_email_dispatch_run", { p_configured: !credentialsRejected, p_sent: counts.sent, p_error: stopReason || null });
  return respond(200, { ...counts, reminders: reminders.data ?? 0, stopped: stopReason || null });
});
