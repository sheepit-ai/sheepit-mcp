/**
 * Response schemas for `store_connection_status`, vendored from the response types in
 * `packages/shared/src/types/api-contracts.ts` (`StoreConnectionResponse`, `StoreLatestVersion`),
 * the body of `GET /v1/integrations/store/connections`. Checked by `store-schemas.contract.test.ts`.
 *
 * Object schemas are NOT strict: a field the server adds later is dropped, so nothing unmodelled
 * (and no key material, which the API never sends) can reach the model. Enum-like fields are bounded
 * strings, not `z.enum`: one new server or Apple value must not make the tool fail.
 */

import { z } from "zod";

const token = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9_]+$/);
const text = (max: number) => z.string().max(max);
const stamp = z.string().datetime({ offset: true });

export const storeLatestVersionSchema = z.object({
  version: text(256),
  store_platform: text(64),
  version_state: text(64),
  phased_state: text(64).nullable(),
  phased_day: z.number().int().min(0).max(1000).nullable(),
  observed_at: stamp,
});

export const storeConnectionSchema = z.object({
  id: z.string().uuid(),
  provider: token,
  external_app_id: z.string().regex(/^[0-9]{1,20}$/),
  external_bundle_id: text(256),
  external_app_name: text(512),
  sdk_bundle_id: text(256).nullable(),
  match_state: token,
  match_state_at: stamp,
  confirmed_by: z.object({ id: z.string().uuid(), name: text(512).nullable() }).nullable(),
  confirmed_at: stamp.nullable(),
  enabled: z.boolean(),
  last_polled_at: stamp.nullable(),
  poll_count: z.number().int().min(0),
  created_at: stamp,
  credential: z.object({
    id: z.string().uuid(),
    key_id: text(64),
    key_fingerprint: z.string().regex(/^[0-9a-f]{12}$/),
    state: token,
    last_error_code: text(128).nullable(),
    last_error_at: stamp.nullable(),
    consecutive_failures: z.number().int().min(0),
    last_success_at: stamp.nullable(),
  }),
  latest_versions: z.array(storeLatestVersionSchema).max(16),
});

export const storeConnectionListSchema = z.object({
  data: z.array(storeConnectionSchema).max(100),
  pagination: z.object({ cursor: z.string().uuid().nullable(), has_more: z.boolean() }),
});

export const storeConnectionStatusInputSchema = z
  .object({
    cursor: z.string().uuid().optional().describe("Cursor from a previous result's `next_cursor`."),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .strict();
