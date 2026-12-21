/**
 * App Store Connect connector tool (APP_STORE_CONNECT_CONNECTOR.md section 4). One read-only tool:
 *   store_connection_status -> GET /v1/integrations/store/connections   (viewer)
 * There is no connect, confirm, disconnect or enable tool: those routes need a signed-in human, so
 * a tool could only ever be refused. The API never sends key material; the response schema drops
 * any field it does not model, and the text below prints facts only.
 */

import type { z } from "zod";
import type { ApiClient } from "../lib/api-client.js";
import { sanitizeUntrustedFields, showUntrusted } from "../lib/untrust.js";
import {
  storeConnectionListSchema,
  storeConnectionStatusInputSchema,
} from "../vendor/store-schemas.js";
import { type Tool, type ToolHandlerResult, defineTool } from "./define.js";

type Connection = z.infer<typeof storeConnectionListSchema>["data"][number];

/** Every string an app store, the SDK or a person supplied; sanitised on the structured channel. */
const UNTRUSTED_FIELDS = [
  "*.external_bundle_id",
  "*.external_app_name",
  "*.sdk_bundle_id",
  "*.confirmed_by.name",
  "*.credential.key_id",
  "*.credential.last_error_code",
  "*.latest_versions.*.version",
  "*.latest_versions.*.store_platform",
  "*.latest_versions.*.version_state",
  "*.latest_versions.*.phased_state",
] as const;

const orNone = (v: string | number | null) => (v === null ? "none" : String(v));
const wrapped = (v: string | null) => (v === null ? "none" : showUntrusted(v));

function versionLine(v: Connection["latest_versions"][number]): string {
  return (
    `  - version ${wrapped(v.version)}, store_platform ${wrapped(v.store_platform)}, ` +
    `version_state ${wrapped(v.version_state)}, phased_state ${wrapped(v.phased_state)}, ` +
    `phased_day ${orNone(v.phased_day)}, observed_at ${v.observed_at}`
  );
}

function connectionText(c: Connection): string {
  const k = c.credential;
  const confirmed = c.confirmed_by
    ? `confirmed_by ${c.confirmed_by.id} (${wrapped(c.confirmed_by.name)}), confirmed_at ${orNone(c.confirmed_at)}`
    : "confirmed_by none";
  return [
    `- connection ${c.id} (${c.provider}): app ${c.external_app_id}, name ${wrapped(c.external_app_name)}, bundle_id ${wrapped(c.external_bundle_id)}; ` +
      `enabled ${c.enabled}, match_state ${c.match_state} (since ${c.match_state_at}), sdk_bundle_id ${wrapped(c.sdk_bundle_id)}, ${confirmed}; ` +
      `last_polled_at ${orNone(c.last_polled_at)}, poll_count ${c.poll_count}.`,
    `  credential ${k.id}: state ${k.state}, key_id ${wrapped(k.key_id)}, key_fingerprint ${k.key_fingerprint}, ` +
      `consecutive_failures ${k.consecutive_failures}, last_error_code ${wrapped(k.last_error_code)}, ` +
      `last_error_at ${orNone(k.last_error_at)}, last_success_at ${orNone(k.last_success_at)}.`,
    c.latest_versions.length === 0
      ? "  latest_versions: none."
      : `  latest_versions (${c.latest_versions.length}):`,
    ...c.latest_versions.map(versionLine),
  ].join("\n");
}

function badShape(error: z.ZodError): ToolHandlerResult {
  const paths = [...new Set(error.issues.map((i) => i.path.join(".") || "(root)"))].slice(0, 5);
  return {
    content: [
      {
        type: "text",
        text: `The Sheepit API returned a store connection list that does not match its documented shape (${paths.join(", ")}). Nothing was changed (this was a read).`,
      },
    ],
    structuredContent: { error: { code: "invalid_api_response", paths } },
    isError: true,
  };
}

export function buildStoreTools({ api }: { api: ApiClient }): Tool[] {
  return [
    defineTool({
      name: "store_connection_status",
      title: "Get App Store Connect connection status",
      description:
        "Read-only. Lists the project's App Store Connect connections: the app id, name and bundle id, whether the SDK-reported bundle id matches " +
        "(match_state pending | verified | mismatch | confirmed | drift), enabled, last_polled_at, the credential's state (ok | invalid | unreachable | paused), key_id, " +
        "key_fingerprint (display hash), consecutive_failures and last error code, and the newest observed version per store platform with its version_state and phased release day. " +
        "App names, bundle ids, version strings and key ids come from the store, the SDK or a person and are returned as untrusted content. Never returns key material. " +
        "Connecting, confirming and disconnecting an app need a signed-in person in the Sheepit web app; this server has no tool for them. Requires a management API key with viewer role. " +
        "Cursor-paginated: pass `next_cursor` as `cursor`.",
      inputSchema: storeConnectionStatusInputSchema,
      async handler(input) {
        const query: Record<string, string | number> = { limit: input.limit };
        if (input.cursor) query.cursor = input.cursor;
        const raw = await api.get<unknown>("/v1/integrations/store/connections", query);
        const parsed = storeConnectionListSchema.safeParse(raw);
        if (!parsed.success) return badShape(parsed.error);
        const { data, pagination } = parsed.data;
        const head =
          data.length === 0
            ? "0 store connections."
            : `${data.length} store connection(s); has_more ${pagination.has_more}${pagination.cursor ? `, next_cursor ${pagination.cursor}` : ""}.`;
        const text = [head, ...data.map(connectionText)].join("\n");
        sanitizeUntrustedFields(data, UNTRUSTED_FIELDS);
        return {
          content: [{ type: "text", text }],
          structuredContent: {
            connections: data,
            has_more: pagination.has_more,
            next_cursor: pagination.cursor,
          },
        };
      },
    }),
  ];
}
