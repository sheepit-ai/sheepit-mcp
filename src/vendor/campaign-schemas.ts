/**
 * Zod contracts for the Campaign composite primitive — vendored from the
 * Sheepit API contract.
 *
 * A `Campaign` bundles audience + channels + creative + (optional)
 * experiment + success metric + budget + schedule into a single object an
 * LLM can reason about end-to-end.
 *
 * Sheepit never sends: the customer sends from their own tools and tags
 * links with `utm_campaign=<key>`. Mutations via PATCH are only allowed in
 * `draft | paused`. Status values are kept to match the API's stored enum.
 */

import { z } from "zod";
import { ruleConditionsSchema } from "./rule-conditions.js";

// ── Status ──────────────────────────────────────────────────────────────

export const campaignStatusSchema = z.enum([
  "draft",
  "scheduled",
  "running",
  "paused",
  "completed",
  "archived",
]);
export type CampaignStatus = z.infer<typeof campaignStatusSchema>;

/** Machine-readable slug — same shape as flag/experiment keys. */
const campaignKeyRegex = /^[a-z][a-z0-9_]{1,127}$/;

// ── Channels ────────────────────────────────────────────────────────────

export const channelKindSchema = z.enum([
  "email",
  "meta",
  "google",
  "tiktok",
  "linkedin",
  "webhook",
]);
export type ChannelKind = z.infer<typeof channelKindSchema>;

/**
 * Per-channel config. Each kind ships its own (currently permissive) shape
 * so MCP/JSON-Schema codegen can emit a clean `oneOf` discriminator — an
 * LLM picks `kind` first, the JSON Schema then constrains the rest of the
 * entry. Bounded keys + leaf values keep the payload size sane.
 */
const boundedConfigValue = z.union([
  z.string().max(2000),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
const boundedConfigRecord = z
  .record(z.string().min(1).max(64), boundedConfigValue)
  .refine((r) => Object.keys(r).length <= 32, {
    message: "channel.config is limited to 32 keys",
  });

const baseChannelFields = {
  config: boundedConfigRecord.default({}),
  destination_config_id: z.string().uuid().optional(),
  enabled: z.boolean().default(true),
} as const;

const emailChannelSchema = z.object({ kind: z.literal("email"), ...baseChannelFields });
const metaChannelSchema = z.object({ kind: z.literal("meta"), ...baseChannelFields });
const googleChannelSchema = z.object({ kind: z.literal("google"), ...baseChannelFields });
const tiktokChannelSchema = z.object({ kind: z.literal("tiktok"), ...baseChannelFields });
const linkedinChannelSchema = z.object({ kind: z.literal("linkedin"), ...baseChannelFields });
const webhookChannelSchema = z.object({ kind: z.literal("webhook"), ...baseChannelFields });

const channelEntrySchema = z.discriminatedUnion("kind", [
  emailChannelSchema,
  metaChannelSchema,
  googleChannelSchema,
  tiktokChannelSchema,
  linkedinChannelSchema,
  webhookChannelSchema,
]);

export const channelsSchema = z.array(channelEntrySchema).max(20);
export type Channel = z.infer<typeof channelEntrySchema>;

// ── Creative ────────────────────────────────────────────────────────────

/**
 * One creative variant. `payload` is per-channel-shaped (subject/body/
 * image_url/cta_text/cta_url/...) — kept loose since the same Campaign may
 * target multiple channels with different fields. `id` is optional on input
 * — when omitted, the API mints a UUID.
 */
const boundedPayloadValue = z.union([
  z.string().max(8000),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
const boundedPayloadRecord = z
  .record(z.string().min(1).max(64), boundedPayloadValue)
  .refine((r) => Object.keys(r).length <= 32, {
    message: "creative.payload is limited to 32 keys",
  });

const creativeEntrySchema = z.object({
  /** Stable id used for variant correlation. The server fills this when
   *  omitted (LLM-friendly default). */
  id: z.string().min(1).max(64).optional(),
  /** Optional kind hint — when set, downstream adapters can early-reject
   *  creatives that don't belong to a channel they support. */
  kind: channelKindSchema.optional(),
  name: z.string().min(1).max(200),
  payload: boundedPayloadRecord.default({}),
});

export const creativeSchema = z.array(creativeEntrySchema).max(20);
export type Creative = z.infer<typeof creativeEntrySchema>;

// ── Success metric ──────────────────────────────────────────────────────

/**
 * What we count. A single event_name with optional filter + conversion
 * window.
 */
export const successMetricSchema = z.object({
  event_name: z.string().min(1).max(200),
  filter: ruleConditionsSchema.optional(),
  /** Conversion window in seconds. Defaults to 7 days. */
  window_seconds: z
    .number()
    .int()
    .min(60)
    .max(60 * 60 * 24 * 90)
    .default(60 * 60 * 24 * 7),
});
export type SuccessMetric = z.infer<typeof successMetricSchema>;

// ── Budget ──────────────────────────────────────────────────────────────

/**
 * Spend cap. `spent_cents` is server-managed (write-protected on input) and
 * re-added on read; only the cap + currency are accepted on write.
 */
export const budgetSchema = z.object({
  cap_cents: z.number().int().min(0).max(1_000_000_00), // $1M ceiling
  currency: z
    .string()
    .length(3)
    .regex(/^[A-Z]{3}$/, "Currency must be ISO 4217 (e.g. USD)"),
});
export type Budget = z.infer<typeof budgetSchema>;

// ── Audience ────────────────────────────────────────────────────────────

/** Inline audience (RuleCondition[]). */
export const audienceSchema = ruleConditionsSchema;

// ── Create ──────────────────────────────────────────────────────────────

export const createCampaignSchema = z.object({
  key: z.string().regex(campaignKeyRegex, {
    message:
      "Key must start with a lowercase letter, be 2-128 chars, use only lowercase letters, numbers, underscores",
  }),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  goal: z.string().max(2000).optional(),

  environment_id: z.string().uuid().optional(),

  audience: audienceSchema.default([]),
  channels: channelsSchema.default([]),
  creative: creativeSchema.default([]),

  experiment_id: z.string().uuid().optional(),
  success_metric: successMetricSchema.optional(),
  budget: budgetSchema.optional(),

  scheduled_start: z.string().datetime().optional(),
  scheduled_end: z.string().datetime().optional(),
  timezone: z.string().min(1).max(64).default("UTC"),
});
export type CreateCampaignInput = z.infer<typeof createCampaignSchema>;

// ── Update (any status but archived) ─────────────────────────────────

/**
 * PATCH semantics for nullable-optional fields:
 *   - omit (undefined) → preserve current value
 *   - explicit null    → clear the field
 *   - non-null value   → set to value
 *
 * MCP tool descriptions MUST repeat this trinary so LLMs don't send `null`
 * when they mean "no change."
 */
export const updateCampaignSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  /** null = clear, omit = preserve. */
  description: z.string().max(2000).nullable().optional(),
  /** null = clear, omit = preserve. */
  goal: z.string().max(2000).nullable().optional(),

  audience: audienceSchema.optional(),
  channels: channelsSchema.optional(),
  creative: creativeSchema.optional(),

  /** null = unlink experiment, omit = preserve. The API verifies the
   *  experiment belongs to the same project before linking. */
  experiment_id: z.string().uuid().nullable().optional(),
  /** null = clear (campaign can't launch without one), omit = preserve. */
  success_metric: successMetricSchema.nullable().optional(),
  /** null = no spend cap, omit = preserve. */
  budget: budgetSchema.nullable().optional(),

  /** null = clear schedule (immediate-launch), omit = preserve. */
  scheduled_start: z.string().datetime().nullable().optional(),
  scheduled_end: z.string().datetime().nullable().optional(),
  timezone: z.string().min(1).max(64).optional(),
});
export type UpdateCampaignInput = z.infer<typeof updateCampaignSchema>;

// ── List query ──────────────────────────────────────────────────────────

export const campaignListQuerySchema = z.object({
  status: campaignStatusSchema.optional(),
  search: z.string().max(200).optional(),
  include_archived: z.coerce.boolean().default(false),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type CampaignListQuery = z.infer<typeof campaignListQuerySchema>;

// ── State-transition stubs ──────────────────────────────────────────────
//
// `.strict()` — extra fields are an LLM "did you mean to set X?" smell, and
// silently dropping them masks intent. Launch / pause / resume / complete
// were removed with the send stack (Sheepit never sends).

export const archiveCampaignSchema = z.object({}).strict();
