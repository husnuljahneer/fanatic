// Background work for the integrations, called on a schedule (every 1-5 minutes) with
// "Authorization: Bearer <CRON_SECRET>". Deploy with --no-verify-jwt. Each run, within ~40 seconds:
//   1. Google Calendar busy sync for connections not synced in the last 10 minutes
//   2. Instagram long-lived token refresh (expiring within 15 days)
//   3. Jobs: Google Calendar event create/delete, Instagram private replies (integration_jobs)
//   4. Retention (purge_integration_data)
// Sections whose secrets are missing are skipped; with none configured it answers 503.
import { adminClient, respond } from "../_shared/http.ts";
import { bearerMatches, decryptSecret, encryptSecret, tokenContext } from "../_shared/crypto.ts";
import {
  buildCalendarEvent,
  calendarRequest,
  extractMeetLink,
  GoogleApiError,
  googleConfig,
  googleEventId,
  GoogleReconnectError,
  getGoogleAccessToken,
  markIntegration,
  syncGoogleBusy,
  wantsMeetLink,
} from "../_shared/google.ts";
import type { CalendarJobContext, GoogleConfig } from "../_shared/google.ts";
import {
  buildDmText,
  classifyInstagramError,
  getInstagramToken,
  instagramConfig,
  InstagramReconnectError,
  pickPublicReply,
  refreshLongLivedToken,
  replyToComment,
  sendPrivateReply,
} from "../_shared/instagram.ts";
import type { InstagramConfig } from "../_shared/instagram.ts";

const env = (name: string) => Deno.env.get(name);
// deno-lint-ignore no-explicit-any
type Admin = any;
type Job = { id: string; creator_id: string; kind: string; appointment_id: string | null; payload: Record<string, unknown>; attempts: number };
type Outcome = { result: "done" | "retry" | "failed" | "skipped"; error?: string; retrySeconds?: number };

const RUN_BUDGET_MS = 40_000;
const SYNC_INTERVAL_MS = 10 * 60_000;
const DAY_MS = 86_400_000;

function intEnv(name: string, fallback: number, min: number, max: number) {
  const value = Number(env(name) ?? "");
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

async function pool<T>(items: T[], size: number, deadline: number, worker: (item: T) => Promise<void>) {
  let next = 0;
  const run = async () => {
    while (next < items.length && Date.now() < deadline) {
      const item = items[next];
      next += 1;
      await worker(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, run));
}

// ---------------------------------------------------------------------------
// Google Calendar
// ---------------------------------------------------------------------------

async function syncBusyTimes(admin: Admin, config: GoogleConfig, deadline: number) {
  const cutoff = new Date(Date.now() - SYNC_INTERVAL_MS).toISOString();
  const { data: rows, error } = await admin
    .from("creator_integrations")
    .select("creator_id")
    .eq("provider", "google")
    .eq("status", "connected")
    .or(`last_synced_at.is.null,last_synced_at.lt."${cutoff}"`)
    .order("last_synced_at", { ascending: true, nullsFirst: true })
    .limit(intEnv("GOOGLE_SYNC_BATCH", 50, 1, 500));
  if (error) throw new Error(`busy sync list ${error.code ?? ""}`);
  const days = intEnv("GOOGLE_BUSY_DAYS", 60, 7, 60);
  let synced = 0;
  let failed = 0;
  await pool(rows ?? [], 5, deadline, async (row: { creator_id: string }) => {
    try {
      await syncGoogleBusy(admin, config, row.creator_id, days);
      synced += 1;
    } catch (error) {
      failed += 1;
      if (!(error instanceof GoogleReconnectError)) {
        console.error("busy sync failed", error instanceof GoogleApiError ? `${error.status} ${error.reason}` : "error");
      }
    }
  });
  return { synced, failed };
}

async function calendarContext(admin: Admin, appointmentId: string): Promise<CalendarJobContext | null> {
  const { data, error } = await admin.rpc("get_calendar_job_context", { p_appointment_id: appointmentId });
  if (error) throw new Error(`calendar context ${error.code ?? ""}`);
  return Array.isArray(data) && data[0] ? data[0] : null;
}

async function deleteCalendarEvent(accessToken: string, eventId: string, notify: boolean) {
  try {
    await calendarRequest(accessToken, "DELETE", `/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=${notify ? "all" : "none"}`);
  } catch (error) {
    // Already gone (deleted by the creator in Google Calendar, or a retry): that is the goal.
    if (!(error instanceof GoogleApiError && (error.status === 404 || error.status === 410))) throw error;
  }
}

async function createEventJob(admin: Admin, config: GoogleConfig, job: Job): Promise<Outcome> {
  if (!job.appointment_id) return { result: "skipped", error: "appointment_missing" };
  const context = await calendarContext(admin, job.appointment_id);
  if (!context) return { result: "skipped", error: "appointment_missing" };
  if (context.status !== "confirmed") return { result: "skipped", error: "not_confirmed" };
  if (Date.parse(context.ends_at) < Date.now()) return { result: "skipped", error: "past" };

  const accessToken = await getGoogleAccessToken(admin, config, job.creator_id);
  // deno-lint-ignore no-explicit-any
  let event: any;
  if (context.google_event_id) {
    // A retry waiting for the Meet link: read the event back.
    event = await calendarRequest(accessToken, "GET", `/calendars/primary/events/${encodeURIComponent(context.google_event_id)}`);
  } else {
    const body = buildCalendarEvent(context, job.appointment_id);
    try {
      event = await calendarRequest(accessToken, "POST", "/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all", body);
    } catch (error) {
      // The id is ours, so 409 means an earlier attempt created it.
      if (!(error instanceof GoogleApiError && error.status === 409)) throw error;
      event = await calendarRequest(accessToken, "GET", `/calendars/primary/events/${body.id}`);
    }
  }
  const eventId = typeof event?.id === "string" ? event.id : googleEventId(job.appointment_id);
  const meetLink = extractMeetLink(event);
  const { data: status, error } = await admin.rpc("set_appointment_google_event", {
    p_appointment_id: job.appointment_id,
    p_event_id: eventId,
    p_meet_url: meetLink,
  });
  if (error) throw new Error(`save event ${error.code ?? ""}`);
  if (status !== "confirmed") {
    // Cancelled while we were creating it.
    await deleteCalendarEvent(accessToken, eventId, true);
    await admin.rpc("set_appointment_google_event", { p_appointment_id: job.appointment_id, p_event_id: null, p_meet_url: null, p_clear: true });
    return { result: "done", error: "cancelled_meanwhile" };
  }
  // Meet links can be created asynchronously; come back for it.
  if (wantsMeetLink(context) && !meetLink) return { result: "retry", error: "meet_pending", retrySeconds: 60 };
  return { result: "done" };
}

async function deleteEventJob(admin: Admin, config: GoogleConfig, job: Job): Promise<Outcome> {
  let eventId = typeof job.payload?.event_id === "string" ? job.payload.event_id : null;
  if (job.appointment_id) {
    const { data: createJob } = await admin
      .from("integration_jobs")
      .select("status")
      .eq("dedupe_key", `gcal:create:${job.appointment_id}`)
      .maybeSingle();
    if (createJob && (createJob.status === "running" || createJob.status === "pending")) {
      return { result: "retry", error: "create_in_progress", retrySeconds: 60 };
    }
    eventId = eventId ?? (await calendarContext(admin, job.appointment_id))?.google_event_id ?? null;
  }
  if (!eventId) return { result: "done", error: "no_event" };
  const accessToken = await getGoogleAccessToken(admin, config, job.creator_id);
  await deleteCalendarEvent(accessToken, eventId, job.payload?.notify !== false);
  if (job.appointment_id) {
    await admin.rpc("set_appointment_google_event", { p_appointment_id: job.appointment_id, p_event_id: null, p_meet_url: null, p_clear: true });
  }
  return { result: "done" };
}

async function calendarJob(admin: Admin, config: GoogleConfig | null, job: Job): Promise<Outcome> {
  if (!config) return { result: "skipped", error: "not_configured" };
  try {
    return job.kind === "gcal_create_event" ? await createEventJob(admin, config, job) : await deleteEventJob(admin, config, job);
  } catch (error) {
    if (error instanceof GoogleReconnectError) return { result: "skipped", error: "reconnect" };
    if (error instanceof GoogleApiError) {
      const code = `google_${error.status}_${error.reason}`;
      if (error.status === 429 || error.status >= 500) return { result: "retry", error: code };
      if (error.status === 401) {
        await markIntegration(admin, job.creator_id, "google", { status: "needs_reconnect", last_error: "access_revoked" });
        return { result: "skipped", error: "reconnect" };
      }
      return { result: "failed", error: code };
    }
    console.error("calendar job failed", (error as Error)?.message?.slice(0, 80));
    return { result: "retry", error: "error" };
  }
}

// ---------------------------------------------------------------------------
// Instagram
// ---------------------------------------------------------------------------

async function refreshInstagramTokens(admin: Admin, config: InstagramConfig, deadline: number) {
  const { data: rows, error } = await admin
    .from("creator_integration_tokens")
    .select("creator_id, access_token_enc, access_expires_at, refreshed_at")
    .eq("provider", "instagram")
    .lt("access_expires_at", new Date(Date.now() + 15 * DAY_MS).toISOString())
    .or(`refreshed_at.is.null,refreshed_at.lt."${new Date(Date.now() - DAY_MS).toISOString()}"`)
    .limit(50);
  if (error) throw new Error(`token refresh list ${error.code ?? ""}`);
  let refreshed = 0;
  for (const row of rows ?? []) {
    if (Date.now() > deadline) break;
    const context = tokenContext("instagram", row.creator_id, "access");
    try {
      if (Date.parse(row.access_expires_at) <= Date.now()) throw new InstagramReconnectError();
      const current = await decryptSecret(row.access_token_enc, config.keys, context).catch(() => {
        throw new InstagramReconnectError();
      });
      const next = await refreshLongLivedToken(current);
      await admin.from("creator_integration_tokens").update({
        access_token_enc: await encryptSecret(next.accessToken, config.keys[0], context),
        access_expires_at: new Date(Date.now() + next.expiresIn * 1000).toISOString(),
        refreshed_at: new Date().toISOString(),
      }).eq("creator_id", row.creator_id).eq("provider", "instagram");
      refreshed += 1;
    } catch (error) {
      if (error instanceof InstagramReconnectError || classifyInstagramError(error).action === "reconnect") {
        await markIntegration(admin, row.creator_id, "instagram", { status: "needs_reconnect", last_error: "token_expired" });
      } else {
        console.error("instagram token refresh failed", classifyInstagramError(error).code);
      }
    }
  }
  return { refreshed };
}

async function instagramJob(admin: Admin, config: InstagramConfig | null, job: Job): Promise<Outcome> {
  if (!config) return { result: "skipped", error: "not_configured" };
  const eventId = typeof job.payload?.event_id === "string" ? job.payload.event_id : "";
  if (!/^[0-9a-f-]{36}$/i.test(eventId)) return { result: "skipped", error: "event_missing" };
  const { data, error } = await admin.rpc("get_instagram_job_context", { p_event_id: eventId });
  if (error) return { result: "retry", error: `context_${error.code ?? ""}` };
  const context = Array.isArray(data) ? data[0] : null;
  if (!context) return { result: "skipped", error: "event_missing" };
  if (!context.connected) return { result: "skipped", error: "not_connected" };
  if (!context.rule_enabled || !context.dm_text) return { result: "skipped", error: "rule_off" };
  // Private replies are allowed for 7 days after the comment.
  if (Date.parse(context.commented_at) < Date.now() - 7 * DAY_MS + 5 * 60_000) return { result: "skipped", error: "expired" };

  try {
    const token = await getInstagramToken(admin, config, context.creator_id);
    const link = context.link_path ? `${config.appUrl}${context.link_path}?utm_source=instagram&utm_medium=autodm` : null;
    await sendPrivateReply(config, token, context.account_id, context.comment_id, buildDmText(context.dm_text, link));
    const reply = pickPublicReply(context.public_replies, context.comment_id);
    if (reply) {
      // Optional and best effort: the DM is what matters, so a failed public reply does not retry the job.
      await replyToComment(config, token, context.comment_id, reply).catch((replyError) => {
        console.error("instagram public reply failed", classifyInstagramError(replyError).code);
      });
    }
    return { result: "done" };
  } catch (sendError) {
    if (sendError instanceof InstagramReconnectError) return { result: "skipped", error: "reconnect" };
    const { action, code } = classifyInstagramError(sendError);
    if (action === "reconnect") {
      await markIntegration(admin, context.creator_id, "instagram", { status: "needs_reconnect", last_error: "access_revoked" });
      return { result: "skipped", error: "reconnect" };
    }
    if (action === "retry") return { result: "retry", error: code, retrySeconds: code === "network" ? 60 : 300 };
    return { result: "failed", error: code };
  }
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

async function processJobs(admin: Admin, google: GoogleConfig | null, instagram: InstagramConfig | null, deadline: number) {
  const counts: Record<string, number> = {};
  const hourlyCap = intEnv("IG_HOURLY_DM_CAP", 180, 1, 1000);
  while (Date.now() < deadline) {
    const { data: jobs, error } = await admin.rpc("claim_integration_jobs", { p_limit: 20, p_ig_hourly_cap: hourlyCap });
    if (error) throw new Error(`claim ${error.code ?? ""}`);
    if (!Array.isArray(jobs) || jobs.length === 0) break;
    await pool(jobs as Job[], 5, deadline + 15_000, async (job) => {
      const outcome = job.kind === "ig_private_reply" ? await instagramJob(admin, instagram, job) : await calendarJob(admin, google, job);
      const { error: finishError } = await admin.rpc("finish_integration_job", {
        p_job_id: job.id,
        p_result: outcome.result,
        p_error: outcome.error ?? null,
        p_retry_seconds: outcome.retrySeconds ?? null,
      });
      if (finishError) console.error("finish job failed", finishError.code ?? "");
      counts[outcome.result] = (counts[outcome.result] ?? 0) + 1;
    });
  }
  return counts;
}

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return respond(405, { error: "Use POST." });
  const secret = env("CRON_SECRET")?.trim();
  if (!secret) return respond(503, { error: "Integrations aren't set up yet." });
  if (!bearerMatches(request.headers.get("Authorization"), secret)) return respond(401, { error: "Unauthorized." });

  const [google, instagram] = await Promise.all([googleConfig(env), instagramConfig(env)]);
  if (!google && !instagram) return respond(503, { error: "Integrations aren't set up yet." });

  const deadline = Date.now() + RUN_BUDGET_MS;
  const admin = adminClient();
  const summary: Record<string, unknown> = {};
  try {
    if (google) summary.busy = await syncBusyTimes(admin, google, deadline - 20_000);
    if (instagram) summary.instagramTokens = await refreshInstagramTokens(admin, instagram, deadline - 15_000);
    summary.jobs = await processJobs(admin, google, instagram, deadline);
    const { data: purged } = await admin.rpc("purge_integration_data");
    summary.purged = purged ?? null;
  } catch (error) {
    console.error("integrations-cron failed", (error as Error)?.message?.slice(0, 120));
    return respond(500, { error: "Integration jobs failed.", ...summary });
  }
  return respond(200, summary);
});
