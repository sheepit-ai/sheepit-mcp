/**
 * Kill-switch tools: `flag_kill` → POST /v1/flags/:id/kill, `flag_revive` → POST
 * /v1/flags/:id/restore (secret key + admin role). Plus `renderOpenKills` for the `kills[]`
 * that `flag_get` shows.
 *
 * `environment` is required on both: a slug, an environment id, or the literal "all" for the
 * project-wide kill. A missing environment is a validation error, never a project-wide default:
 * the kill route treats an absent `environment_id` as project-wide. Revive always names its scope
 * (`environment_id: <uuid>` or `null`), so the API's "which scope?" 409 cannot arise from here. Its
 * 404 / 409 scope refusals become fixed tool-authored sentences plus the open scopes the API named:
 * the API's message is never echoed (it suggests the project-wide call), nor is any broader scope.
 */

import { z } from "zod";
import { ApiError, type ApiClient, recoveryHint } from "../lib/api-client.js";
import {
  type EnvironmentResolver,
  type EnvironmentScope,
  describeScope,
  environmentLabels,
  scopeStructured,
} from "../lib/environments.js";
import { truncateUntrusted, wrapUntrusted } from "../lib/untrust.js";
import { safeErrorCode } from "../lib/conflict-existing.js";
import { type Tool, type ToolHandlerResult, defineTool } from "./define.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[a-z][a-z0-9-]{1,31}$/;
const ALL = "all";

const environmentInput = z.string().refine((v) => v === ALL || SLUG_RE.test(v) || UUID_RE.test(v), {
  message: 'must be an environment slug (e.g. `prd`), an environment id, or "all"',
});

const killedResponse = z.object({
  data: z.object({ killed: z.literal(true), flag_id: z.string(), key: z.string() }),
});

const restoredResponse = z.object({
  data: z.object({
    restored: z.literal(true),
    flag_id: z.string(),
    key: z.string(),
    environment_id: z.string().nullable(),
    remaining_scopes: z.array(z.string().nullable()),
  }),
});

const openScopesSchema = z.array(z.string().nullable());

/**
 * The API's scope refusals on restore, each rendered as a fixed facts-only sentence. The API's own
 * message is never shown: it tells the caller to restore with `environment_id: null`.
 */
const SCOPE_REFUSALS: Record<string, (where: string) => string> = {
  NOT_KILLED: () => "No kill is open on this flag.",
  NOT_KILLED_IN_SCOPE: (where) => `No kill is open in ${where} for this flag.`,
  KILL_SCOPE_AMBIGUOUS: () => "Kills are open in more than one scope on this flag.",
};

/** One item of `kills[]` on `GET /v1/flags/:id` (`FlagOpenKill` in api-contracts.ts). */
export const openKillSchema = z.object({
  environment_id: z.string().nullable(),
  environment_name: z.string().nullable(),
  since: z.string(),
  by: z.string().nullable(),
  reason: z.string().nullable(),
  trigger_source: z.string(),
});

/** The API lists at most this many open kills on one flag. */
const KILLS_CAP = 100;

const KNOWN_TRIGGERS = new Set(["manual", "admin_manual", "auto_action"]);

const nullableUntrusted = (v: string | null, max: number) =>
  v === null ? null : truncateUntrusted(v, max);

/**
 * `kills[]` for `flag_get`'s structuredContent: only the contract's fields, each stripped with the
 * same caps the text path uses. undefined when the server sent none, null when it did not parse.
 */
export function structuredOpenKills(kills: unknown) {
  if (kills === undefined) return undefined;
  const parsed = z.array(openKillSchema).safeParse(kills);
  if (!parsed.success) return null;
  return parsed.data.map((k) => ({
    environment_id: nullableUntrusted(k.environment_id, 40),
    environment_name: nullableUntrusted(k.environment_name, 64),
    since: truncateUntrusted(k.since, 40),
    by: nullableUntrusted(k.by, 64),
    reason: nullableUntrusted(k.reason, 500),
    trigger_source: truncateUntrusted(k.trigger_source, 40),
  }));
}

function scopeLabel(environmentId: string | null, name: (id: string) => string | undefined) {
  if (environmentId === null) return "all environments (project-wide)";
  return (
    name(environmentId) ??
    `environment ${UUID_RE.test(environmentId) ? environmentId : wrapUntrusted(environmentId, 40)}`
  );
}

/**
 * `kills[]` as text lines; "" when the server sent none or an empty list (an older server
 * omits the field). A malformed list is reported, not rendered.
 */
export function renderOpenKills(kills: unknown): string {
  if (kills === undefined) return "";
  const parsed = z.array(openKillSchema).safeParse(kills);
  if (!parsed.success) return "\nOpen kills: the response's kills[] did not match the contract.";
  if (parsed.data.length === 0) return "";
  const lines = parsed.data.map((k) => {
    const where =
      k.environment_id === null
        ? "all environments (project-wide)"
        : k.environment_name !== null
          ? wrapUntrusted(k.environment_name, 64)
          : scopeLabel(k.environment_id, () => undefined);
    const by = k.by === null ? "no user recorded" : `user ${wrapUntrusted(k.by, 64)}`;
    const trigger = KNOWN_TRIGGERS.has(k.trigger_source)
      ? k.trigger_source
      : wrapUntrusted(k.trigger_source, 40);
    const reason = k.reason === null ? "no reason given" : `reason ${wrapUntrusted(k.reason, 500)}`;
    return ` • ${where} — since ${wrapUntrusted(k.since, 40)}, by ${by} (${trigger}), ${reason}`;
  });
  const capped = parsed.data.length >= KILLS_CAP ? ` (the API lists at most ${KILLS_CAP})` : "";
  return `\nOpen kills (${parsed.data.length})${capped}:\n${lines.join("\n")}`;
}

/**
 * Whether a failed kill POST may still have committed: no response (status 0), a 5xx, a 2xx whose
 * body is not JSON, or anything that is not an ApiError (the body read itself failed).
 */
function killOutcomeUnknown(err: unknown): boolean {
  if (!(err instanceof ApiError)) return true;
  if (err.status === 0 || err.status >= 500) return true;
  return err.code === "INVALID_JSON" && err.status >= 200 && err.status < 300;
}

function refuse(text: string): ToolHandlerResult {
  return {
    content: [{ type: "text", text }],
    structuredContent: { written: false },
    isError: true,
  };
}

interface FlagKillToolDeps {
  api: ApiClient;
  environments: EnvironmentResolver;
}

export function buildFlagKillTools({ api, environments }: FlagKillToolDeps): Tool[] {
  /** The scope an `environment` input names. "all" is the project-wide scope. */
  async function resolveScope(
    environment: string,
  ): Promise<{ ok: true; scope: EnvironmentScope } | { ok: false; result: ToolHandlerResult }> {
    if (environment === ALL) {
      // A project may own an environment slugged `all`: refuse rather than guess which is meant.
      try {
        // `current()`, not `directory()`: refetches a directory older than the throttle window.
        const dir = await environments.current();
        const clash = dir.environments.find((e) => e.slug === ALL);
        if (clash) {
          return {
            ok: false,
            result: refuse(
              `Nothing was changed: this project has an environment whose slug is \`all\` (id ${clash.id}), ` +
                'so environment: "all" is ambiguous here. Pass that id to act on that one environment.',
            ),
          };
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          return {
            ok: false,
            result: refuse(
              `Nothing was changed: the API answered 401 reading the project's environments. ${recoveryHint(401, err.code)}`,
            ),
          };
        }
        // A key that may not read the directory (403/404) can never see a clash, and "all" was
        // given explicitly. Any other failure is transient: refuse rather than guess.
        if (!(err instanceof ApiError && (err.status === 403 || err.status === 404))) {
          return {
            ok: false,
            result: refuse(
              'Nothing was changed: the project\'s environments could not be read to confirm that "all" names no environment. Retry shortly.',
            ),
          };
        }
      }
      return { ok: true, scope: { kind: "all" } };
    }
    const input = UUID_RE.test(environment)
      ? { environment_id: environment }
      : { environment: environment };
    const selection = await environments.select(input, "required", { sticky: false });
    if (!selection.ok) {
      return { ok: false, result: { ...selection.result, structuredContent: { written: false } } };
    }
    return { ok: true, scope: selection.scope };
  }

  const idField = z.string().uuid().describe("Flag UUID (from flag_list or flag_get).");
  const envDescription = (verb: string) =>
    `Required. Where to ${verb}: an environment slug from \`environment_list\` (e.g. \`prd\`), an environment id, ` +
    'or "all" for the project-wide kill (every environment). There is no default.';

  return [
    defineTool({
      name: "flag_kill",
      title: "Kill a feature flag",
      annotations: {
        title: "Kill a feature flag",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Open a kill switch on a flag: SDKs in the named scope are served the flag's default_value, " +
        "ahead of rules, experiments and rollouts, from their next config fetch. " +
        'environment is required: one environment (slug or id) or "all" for a project-wide kill. ' +
        "Each call records a new kill with its reason in the audit log. " +
        "Requires a secret API key with the admin role; other keys get 403. Undo with flag_revive.",
      inputSchema: z.object({
        id: idField,
        environment: environmentInput.describe(envDescription("kill the flag")),
        reason: z
          .string()
          .min(1)
          .max(500)
          .optional()
          .describe("Why, e.g. the incident. Stored on the kill and shown by flag_get."),
      }),
      async handler({ id, environment, reason }) {
        const resolved = await resolveScope(environment);
        if (!resolved.ok) return resolved.result;
        const { scope } = resolved;
        // The route reads an absent environment_id as project-wide: never send one-env without it.
        if (scope.kind === "one" && !scope.send) {
          return refuse("Nothing was changed: no environment id could be resolved.");
        }
        const body: Record<string, string> = {};
        if (scope.kind === "one" && scope.send) body.environment_id = scope.send;
        if (reason !== undefined) body.reason = reason;

        const where = describeScope(scope);
        let raw: unknown;
        try {
          raw = await api.post<unknown>(`/v1/flags/${id}/kill`, body);
        } catch (err) {
          // A 5xx, a dropped connection, a body that could not be read, or a 2xx whose body is not
          // JSON may all follow a committed kill; each call records a new one.
          if (!killOutcomeUnknown(err)) throw err;
          const what =
            err instanceof ApiError
              ? `Sheepit API error (${err.status} ${safeErrorCode(err.code)})`
              : "The response could not be read";
          return {
            content: [
              {
                type: "text",
                text:
                  `${what} on the kill for ${where}. ` +
                  "The kill may have been recorded. Check the flag's open kills with flag_get before calling flag_kill again: each call records a new kill.",
              },
            ],
            structuredContent: { written: "unknown", environment: scopeStructured(scope) },
            isError: true,
          };
        }
        const parsed = killedResponse.safeParse(raw);
        if (!parsed.success) {
          return {
            content: [
              {
                type: "text",
                text: `The API accepted the kill for ${where}, but its response did not match the contract. Check the flag with flag_get.`,
              },
            ],
            structuredContent: { written: "unknown", environment: scopeStructured(scope) },
            isError: true,
          };
        }
        const { key, flag_id } = parsed.data.data;
        const why = reason === undefined ? "" : ` Reason: ${wrapUntrusted(reason, 500)}.`;
        return {
          content: [
            {
              type: "text",
              text: `✓ Killed flag ${wrapUntrusted(key)} in ${where}.${why}`,
            },
          ],
          structuredContent: {
            killed: true,
            flag_id,
            key: truncateUntrusted(key),
            scope: scope.kind === "all" ? "project" : "environment",
            environment: scopeStructured(scope),
          },
        };
      },
    }),

    defineTool({
      name: "flag_revive",
      title: "Revive a killed feature flag",
      annotations: {
        title: "Revive a killed feature flag",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Close the kill switch of ONE scope on a flag, so SDKs there get its normal evaluation again. " +
        'environment is required: one environment (slug or id) closes that environment\'s kill; "all" closes ' +
        "the project-wide kill only, not per-environment kills. A project-wide kill keeps the flag killed in " +
        'every environment until it is revived with "all". The result lists the kills still open. ' +
        "No open kill in the named scope → 404: NOT_KILLED_IN_SCOPE names the scopes that are open, NOT_KILLED means none is. " +
        "Requires a secret API key with the admin role; other keys get 403. flag_get lists the open kills.",
      inputSchema: z.object({
        id: idField,
        environment: environmentInput.describe(envDescription("revive the flag")),
      }),
      async handler({ id, environment }) {
        const resolved = await resolveScope(environment);
        if (!resolved.ok) return resolved.result;
        const { scope } = resolved;
        const where = describeScope(scope);
        if (scope.kind === "one" && !scope.send) {
          return refuse("Nothing was changed: no environment id could be resolved.");
        }
        // An unchecked id (directory unreadable) still has `send`; "all" is the project-wide row.
        const environment_id = scope.kind === "all" ? null : (scope.send as string);

        let raw: unknown;
        try {
          raw = await api.post<unknown>(`/v1/flags/${id}/restore`, { environment_id });
        } catch (err) {
          const refusal = err instanceof ApiError ? SCOPE_REFUSALS[err.code] : undefined;
          if (!(err instanceof ApiError) || refusal === undefined) throw err;
          const open = openScopesSchema.safeParse(err.extra.open_scopes);
          const label = await environmentLabels(environments);
          const openText =
            open.success && open.data.length > 0
              ? ` The open kills are in: ${open.data.map((s) => scopeLabel(s, label)).join("; ")}.`
              : "";
          return {
            content: [
              {
                type: "text",
                text:
                  `Sheepit API refused the revive (${err.status} ${err.code}). ${refusal(where)}` +
                  `${openText}\n\nNothing was revived. Asked: ${where}.`,
              },
            ],
            structuredContent: {
              written: false,
              error: { status: err.status, code: err.code },
              environment: scopeStructured(scope),
              open_scopes: open.success
                ? open.data.map((s) => (s === null ? null : truncateUntrusted(s, 40)))
                : null,
            },
            isError: true,
          };
        }

        const parsed = restoredResponse.safeParse(raw);
        if (!parsed.success) {
          return {
            content: [
              {
                type: "text",
                text: `The API accepted the revive for ${where}, but its response did not match the contract. Check the flag with flag_get.`,
              },
            ],
            structuredContent: { written: "unknown", environment: scopeStructured(scope) },
            isError: true,
          };
        }
        const { key, flag_id, remaining_scopes } = parsed.data.data;
        const label = await environmentLabels(environments);
        const remaining =
          remaining_scopes.length === 0
            ? "No kill remains open on this flag."
            : `Kills still open on this flag: ${remaining_scopes.map((s) => scopeLabel(s, label)).join("; ")}.` +
              (remaining_scopes.includes(null)
                ? ` While the project-wide kill is open, the flag stays killed in ${where} too.`
                : "");
        return {
          content: [
            {
              type: "text",
              text: `✓ Revived flag ${wrapUntrusted(key)} in ${where}. ${remaining}`,
            },
          ],
          structuredContent: {
            restored: true,
            flag_id,
            key: truncateUntrusted(key),
            scope: scope.kind === "all" ? "project" : "environment",
            environment: scopeStructured(scope),
            remaining_scopes: remaining_scopes.map((s) =>
              s === null ? null : truncateUntrusted(s, 40),
            ),
          },
        };
      },
    }),
  ];
}
