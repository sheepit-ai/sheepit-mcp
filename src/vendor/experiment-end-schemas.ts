/**
 * Input schema for `experiment_end`, vendored from the Sheepit API contract
 * (`packages/shared/src/schemas/experiment-end.ts`, `experimentEndRequestSchema`).
 *
 * `experiment_end` wraps two routes: `GET /v1/experiments/:id/end-preview` and `POST /v1/experiments/:id/end`.
 * The POST body is these fields plus a required `preview_hash`; the tool sends the hash it just read from the
 * preview, or the optional `preview_hash` the caller supplies. `keep_running` and `extend` are not accepted: they
 * end nothing. The server re-validates every field.
 */

import { z } from "zod";

export const experimentEndInputSchema = z
  .object({
    id: z.string().uuid().describe("Experiment UUID."),
    option: z.enum(["ship", "rollback", "stop"]),
    variant_key: z.string().min(1).max(100).optional(),
    scope: z.enum(["environment", "audience"]).optional(),
    acknowledge_reversion: z.boolean().optional(),
    notes: z.string().max(4_000).optional(),
    preview_hash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const bad = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    if (v.option === "ship" && v.variant_key === undefined) bad("variant_key", "ship names an arm");
    if (v.option !== "ship" && v.variant_key !== undefined)
      bad("variant_key", "only ship names an arm");
    if (v.option === "stop" && v.scope !== undefined) bad("scope", "stop has no scope");
    if (v.option !== "stop" && v.acknowledge_reversion !== undefined) {
      bad("acknowledge_reversion", "only stop takes an acknowledgement");
    }
  });
