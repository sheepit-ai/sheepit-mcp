/**
 * Support for the Rule tools (`rules.ts`): the response boundary, flag-key
 * resolution, sanitising, rendering and the one refusal shape. No tool
 * definitions live here.
 */

import { z } from "zod";
import type { ApiClient } from "../lib/api-client.js";
import { wrapUntrusted, truncateUntrusted } from "../lib/untrust.js";
import type { ToolHandlerResult } from "./define.js";

/** A Rule as the API returns it (contract § "The Rule object"). Parsed, never cast. */
export const ruleRowSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  environment_id: z.string().uuid().nullable(),
  conditions: z.array(
    z.object({ field: z.string(), op: z.string(), values: z.array(z.unknown()) }),
  ),
  enabled: z.boolean(),
  requires_verified_identity: z.boolean(),
  sort_order: z.number().int(),
  flags: z.array(
    z.object({
      flag_id: z.string().uuid(),
      flag_key: z.string(),
      flag_name: z.string(),
      value_type: z.string(),
      value: z.unknown(),
    }),
  ),
  created_at: z.string(),
  updated_at: z.string(),
});
export type RuleRow = z.infer<typeof ruleRowSchema>;

interface FlagPage {
  data: Array<{ id: string; key: string }>;
  pagination: { cursor: string | null; has_more: boolean };
}

/** `rule_list` lines and structured rows. The API returns up to 500 Rules × 100 flags. */
export const MAX_LISTED_RULES = 50;

/** Enough for 5,000 flags; past that the tool asks for flag_id instead. */
const MAX_FLAG_PAGES = 50;

/** Longest string kept in structuredContent. Display copy only: never re-submitted. */
const MAX_STRUCTURED_STRING = 2_000;

/** Strip every string in an arbitrary JSON value (keys included) and cap its length. */
function stripDeep(v: unknown): unknown {
  if (typeof v === "string") return truncateUntrusted(v, MAX_STRUCTURED_STRING);
  if (Array.isArray(v)) return v.map(stripDeep);
  if (v !== null && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [truncateUntrusted(k, 1_000), stripDeep(x)]),
    );
  }
  return v;
}

/** Display-sanitise one Rule for structuredContent. Every string at every depth,
 *  because the row is parsed, not trusted: `op`, `value_type` and non-string
 *  condition values are strings or JSON the server chose. Not for re-submission. */
export function sanitizeRule(r: RuleRow): RuleRow {
  return stripDeep(r) as RuleRow;
}

/** Every refusal has one shape: nothing was written, here is why. */
export function refusal(text: string, extra: Record<string, unknown> = {}): ToolHandlerResult {
  return {
    content: [{ type: "text", text }],
    structuredContent: { written: false, ...extra },
    isError: true,
  };
}

/** Echoed tool arguments still get the structured-channel strip. */
export function stripList(values: readonly string[]): string[] {
  return values.map((v) => truncateUntrusted(v));
}

/** A response that does not match the contract. After a write, the write may have happened. */
export function unreadableResponse(afterWrite: boolean): ToolHandlerResult {
  return {
    content: [
      {
        type: "text",
        text: afterWrite
          ? "The API accepted the change, but its response did not match the Rules contract. Check the Rule with rule_list."
          : "The API's response did not match the Rules contract. Is this install older than the Rules release?",
      },
    ],
    structuredContent: { written: afterWrite ? "unknown" : false },
    isError: true,
  };
}

/** Validate a request body; a failure becomes a refusal, never a thrown Zod dump. */
export function parseBody<T>(
  schema: {
    safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: z.ZodError };
  },
  value: unknown,
): { ok: true; body: T } | { ok: false; result: ToolHandlerResult } {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { ok: true, body: parsed.data };
  const why = parsed.error.issues
    .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
    .join("; ");
  return { ok: false, result: refusal(`Nothing was written: ${wrapUntrusted(why, 600)}`) };
}

/** Resolve every `flag_key` to its id. Pages the flag list once, only if a key is present. */
export async function resolveFlagRefs(
  api: ApiClient,
  refs: ReadonlyArray<{ flag_key?: string; flag_id?: string; value: unknown }>,
): Promise<
  | { ok: true; flags: Array<{ flag_id: string; value: unknown }> }
  | { ok: false; missing: string[]; cappedOut: boolean }
> {
  const wanted = new Set(refs.flatMap((r) => (r.flag_key !== undefined ? [r.flag_key] : [])));
  const idByKey = new Map<string, string>();
  let cursor: string | undefined;
  let cappedOut = false;
  for (let page = 0; wanted.size > idByKey.size; page++) {
    if (page === MAX_FLAG_PAGES) {
      cappedOut = true;
      break;
    }
    const res = await api.get<FlagPage>("/v1/flags", { limit: 100, ...(cursor ? { cursor } : {}) });
    for (const f of res.data) if (wanted.has(f.key)) idByKey.set(f.key, f.id);
    if (!res.pagination.has_more || !res.pagination.cursor) break;
    cursor = res.pagination.cursor;
  }
  const missing = [...wanted].filter((k) => !idByKey.has(k));
  if (missing.length > 0) return { ok: false, missing, cappedOut };
  return {
    ok: true,
    flags: refs.map((r) => ({ flag_id: r.flag_id ?? idByKey.get(r.flag_key!)!, value: r.value })),
  };
}

export function missingFlagsResult({
  missing,
  cappedOut,
}: {
  missing: string[];
  cappedOut: boolean;
}): ToolHandlerResult {
  const keys = missing.map((k) => wrapUntrusted(k)).join(", ");
  return refusal(
    cappedOut
      ? `Stopped looking after ${MAX_FLAG_PAGES * 100} flags without finding ${keys}. ` +
          "Nothing was written. Pass flag_id for these flags instead (flag_list with search finds it)."
      : `No flag with key ${keys} in this project. Nothing was written. ` +
          "Check the keys with flag_list, or create the flag with flag_create.",
    { missing_flag_keys: stripList(missing), capped_out: cappedOut },
  );
}

export function duplicateFlagsResult(): ToolHandlerResult {
  return refusal(
    "The same flag appears twice in this Rule. Nothing was written. List each flag once.",
  );
}

export function hasDuplicateIds(flags: ReadonlyArray<{ flag_id: string }>): boolean {
  return new Set(flags.map((f) => f.flag_id)).size !== flags.length;
}

/** One line per Rule, every customer-controlled string wrapped. */
/** `environmentLabel` names an environment id (from `environmentLabels`); unknown ids stay ids. */
export function describeRule(
  r: RuleRow,
  environmentLabel: (id: string) => string | undefined = () => undefined,
): string {
  const who =
    r.conditions.length === 0
      ? "everyone"
      : wrapUntrusted(
          r.conditions.map((c) => `${c.field} ${c.op} ${JSON.stringify(c.values)}`).join(" AND "),
          400,
        );
  // A Rule whose flags were all deleted comes back with `flags: []`.
  const what =
    r.flags.length === 0
      ? "none (every flag it configured was deleted; add some with rule_update or switch it off)"
      : wrapUntrusted(
          r.flags.map((f) => `${f.flag_key}=${JSON.stringify(f.value)}`).join(", "),
          600,
        );
  return (
    `#${r.sort_order} ${wrapUntrusted(r.name)} — ${r.enabled ? "enabled" : "DISABLED"}` +
    ` — ${r.environment_id ? (environmentLabel(r.environment_id) ?? `environment ${r.environment_id}`) : "all environments"}` +
    (r.requires_verified_identity ? " — verified users only" : "") +
    ` — when ${who} — ${r.flags.length} flag${r.flags.length === 1 ? "" : "s"}: ${what} — id ${r.id}`
  );
}
