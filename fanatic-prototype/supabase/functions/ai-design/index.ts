// Creator-only. AI design assistant: turns a request such as "make it warmer and more premium" into a
// patch of known design keys, validated server-side (see _shared/ai.ts). Customer data never reaches
// the model: only the current design, the creator's display name, bio and block titles.
// Secrets: ANTHROPIC_API_KEY (required). Optional: AI_DESIGN_MODEL (default claude-opus-5-5),
// AI_DESIGN_DAILY_LIMIT (per creator, default 20), AI_DESIGN_GLOBAL_DAILY_LIMIT (all creators, 0 = off).
import Anthropic from "npm:@anthropic-ai/sdk@1.20.0";
import { adminClient, HttpError, requireUser, respond, serve } from "../_shared/http.ts";
import {
  buildDesignMessages,
  cleanPrompt,
  designContext,
  designOutputSchema,
  enforceReadableColors,
  sanitizeSummary,
  validateDesignPatch,
} from "../_shared/ai.ts";

const DEFAULT_MODEL = "claude-opus-5-5";
// Models that take server-side refusal fallbacks ("default" routing picks the substitute).
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-opus-5", "claude-fable-5-2", "claude-fable-5-1", "claude-sonnet-5-5"]);
const NOT_SET_UP = "AI design isn't set up yet.";

function intEnv(name: string, fallback: number, min: number, max: number) {
  const value = Number(Deno.env.get(name) ?? "");
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

serve(async (request, body) => {
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY")?.trim();
  if (!apiKey) throw new HttpError(503, NOT_SET_UP);
  const { user } = await requireUser(request);

  const { prompt, error: promptError } = cleanPrompt(body.prompt);
  if (promptError) throw new HttpError(400, promptError);
  const design = body.design ?? {};
  if (typeof design !== "object" || design === null || Array.isArray(design)) throw new HttpError(400, "The request is invalid.");

  const admin = adminClient();
  const dailyLimit = intEnv("AI_DESIGN_DAILY_LIMIT", 20, 1, 1000);
  const { data: remaining, error: quotaError } = await admin.rpc("consume_ai_design_quota", {
    p_creator_id: user.id,
    p_daily_limit: dailyLimit,
    p_global_daily_limit: intEnv("AI_DESIGN_GLOBAL_DAILY_LIMIT", 0, 0, 1_000_000),
  });
  if (quotaError) {
    // Most likely the integrations migration is not applied yet.
    console.error("ai-design quota", quotaError.code ?? "");
    throw new HttpError(503, NOT_SET_UP);
  }
  if (remaining === -1) throw new HttpError(429, `You’ve used today’s ${dailyLimit} design suggestions. Try again tomorrow.`);
  if (remaining === -2) throw new HttpError(503, "The design assistant is at capacity today. Try again tomorrow.");

  const { data: storefront } = await admin
    .from("creator_storefronts")
    .select("display_name, bio, blocks")
    .eq("id", user.id)
    .maybeSingle();
  const blockTitles = Array.isArray(storefront?.blocks)
    // deno-lint-ignore no-explicit-any
    ? storefront.blocks.filter((block: any) => block && block.type !== "hero").map((block: any) => block.title)
    : [];
  const messages = buildDesignMessages({ design, displayName: storefront?.display_name, bio: storefront?.bio, blockTitles, prompt });

  const model = Deno.env.get("AI_DESIGN_MODEL")?.trim() || DEFAULT_MODEL;
  const client = new Anthropic({ apiKey, maxRetries: 1, timeout: 60_000 });
  let message;
  try {
    message = await client.beta.messages.create({
      model,
      max_tokens: 4096,
      system: messages.system,
      messages: [{ role: "user", content: messages.user }],
      output_config: { effort: "low", format: { type: "json_schema", schema: designOutputSchema() } },
      ...(FALLBACK_MODELS.has(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {}),
    });
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) throw new HttpError(503, "The design assistant is busy. Try again in a minute.");
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      console.error("ai-design: the Anthropic API key was rejected");
      throw new HttpError(503, NOT_SET_UP);
    }
    if (error instanceof Anthropic.APIConnectionError) throw new HttpError(502, "The design assistant didn’t respond. Try again.");
    if (error instanceof Anthropic.APIError) {
      console.error("ai-design: Anthropic API error", error.status ?? "");
      throw new HttpError(502, "The design assistant didn’t respond. Try again.");
    }
    throw error;
  }

  if (message.stop_reason === "refusal") throw new HttpError(422, "The assistant can’t help with that request. Describe the look you want instead.");
  if (message.stop_reason === "max_tokens") throw new HttpError(502, "The assistant didn’t finish. Try a shorter request.");
  // With a fallback, the answer is the last text block.
  // deno-lint-ignore no-explicit-any
  const text = [...message.content].reverse().find((block: any) => block.type === "text") as { text?: string } | undefined;
  let parsed: { summary?: unknown; patch?: unknown };
  try {
    parsed = JSON.parse(text?.text ?? "");
  } catch {
    throw new HttpError(502, "The assistant returned an unexpected answer. Try again.");
  }

  const { patch: validPatch, rejected } = validateDesignPatch(parsed?.patch);
  if (rejected.length) console.warn("ai-design rejected keys:", rejected.join(","));
  const { patch, adjusted } = enforceReadableColors(designContext(design), validPatch);
  const summary = sanitizeSummary(parsed?.summary);
  return respond(200, {
    patch,
    summary: Object.keys(patch).length
      ? summary || "Updated your design."
      : adjusted
        ? "The suggested colours would be hard to read, so nothing changed. Try another description."
        : "No changes suggested. Try describing the look in other words.",
    adjusted,
    remaining: Math.max(0, Number(remaining) || 0),
  });
});
