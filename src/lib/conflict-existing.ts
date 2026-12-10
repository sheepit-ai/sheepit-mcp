/**
 * Renders the `existing[]` list a 409 can carry (the experiments that already claim a flag at a precedence:
 * `EXPERIMENT_FLAG_PRECEDENCE_REQUIRED` from POST /v1/experiments/:id/flags and the unarchive path). The API
 * puts it inside `error`; `createApiClient` keeps it on `ApiError.extra`. Used by the tool-call error path in index.ts.
 */

import { z } from "zod";
import { wrapUntrusted, sanitizeUntrustedFields, truncateUntrusted } from "./untrust.js";

/** An API error `code` for structuredContent: sanitised like every other API string, not merely length-capped. */
export function safeErrorCode(code: unknown): string {
  const clean = typeof code === "string" ? truncateUntrusted(code, 100) : "";
  return clean === "" ? "UNKNOWN" : clean;
}

const MAX_EXISTING_SHOWN = 20;

const existingSchema = z.array(
  z.object({
    experiment_id: z.string().uuid(),
    experiment_key: z.string().max(200),
    status: z.string().max(50),
    precedence: z.number(),
  }),
);

export interface ConflictExisting {
  text: string;
  existing: z.infer<typeof existingSchema>;
  /** True when more than the shown 20 conflicts exist. */
  truncated: boolean;
}

/** The conflicting experiments in `extra.existing`, or null when absent or not in the documented shape. */
export function conflictExisting(
  status: number,
  extra: Record<string, unknown>,
): ConflictExisting | null {
  if (status !== 409) return null;
  // Own property only: a prototype-borne `existing` is never trusted.
  const parsed = existingSchema.safeParse(
    Object.hasOwn(extra, "existing") ? extra.existing : undefined,
  );
  if (!parsed.success || parsed.data.length === 0) return null;
  const shown = parsed.data.slice(0, MAX_EXISTING_SHOWN);
  const more =
    parsed.data.length > shown.length ? `\n…and ${parsed.data.length - shown.length} more.` : "";
  const lines = shown
    .map(
      (e) =>
        ` • ${wrapUntrusted(e.experiment_key)} (experiment ${e.experiment_id}) — ${wrapUntrusted(e.status)}, precedence ${e.precedence}`,
    )
    .join("\n");
  // Text above is already wrapped; the structured copy is stripped the same way as every other echoed name.
  sanitizeUntrustedFields(shown, ["*.experiment_key", "*.status"]);
  return {
    text: `Conflicting experiments (${parsed.data.length}):\n${lines}${more}`,
    existing: shown,
    truncated: parsed.data.length > shown.length,
  };
}
