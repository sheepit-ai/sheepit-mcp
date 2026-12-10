/**
 * Rule tools for the MCP server — one Rule serves values for many flags.
 *
 * A Rule is one set of conditions (who) plus 1..100 flag values (what). For one
 * flag, the enabled Rules that configure it are tried in `sort_order` order and
 * the first match wins; the chain is kill → rules → experiment → rollout →
 * default. The tools wrap `/v1/rules`; the API re-validates every request and
 * owns config-version bumps, cache invalidation and the audit log:
 *
 *   rule_list   → GET   /v1/rules        (management key + viewer)
 *   rule_create → POST  /v1/rules        (secret key + editor)
 *   rule_update → PATCH /v1/rules/:id    (secret key + editor; add_flags /
 *                 remove_flags first GET /v1/rules/:id and send the full set)
 *
 * The API takes flag ids; agents and people speak flag keys. Both tools that
 * write accept either and resolve keys by paging `GET /v1/flags` here, so a
 * missing key fails before anything is written. Helpers: `rule-support.ts`. Contract:
 * `_gpt-briefs/RULES-CONTRACT.md` → `packages/shared/src/schemas/project-rules.ts`.
 */

import { z } from "zod";
import {
  createProjectRuleSchema,
  ruleFlagValueSchema,
  ruleListQuerySchema,
  updateProjectRuleSchema,
} from "../vendor/index.js";
import { ruleConditionsSchema } from "../vendor/rule-conditions.js";
import type { ApiClient } from "../lib/api-client.js";
import {
  type EnvironmentResolver,
  type EnvironmentScope,
  describeScope,
  environmentLabels,
  environmentSlugField,
  scopeStructured,
} from "../lib/environments.js";
import { wrapUntrusted } from "../lib/untrust.js";
import { type Tool, type ToolHandlerResult, defineTool } from "./define.js";
import {
  MAX_LISTED_RULES,
  describeRule,
  duplicateFlagsResult,
  hasDuplicateIds,
  missingFlagsResult,
  parseBody,
  refusal,
  resolveFlagRefs,
  ruleRowSchema,
  sanitizeRule,
  stripList,
  unreadableResponse,
} from "./rule-support.js";

const flagRefSchema = z
  .object({
    flag_key: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe(
        "The flag's key, as SDKs reference it. Resolved to its id by this tool. Give exactly one of flag_key or flag_id.",
      ),
    flag_id: z
      .string()
      .uuid()
      .optional()
      .describe(
        "The flag's UUID. Give exactly one of flag_key or flag_id; never put a UUID in flag_key.",
      ),
    value: ruleFlagValueSchema.describe(
      "What the flag returns for users this Rule matches. Must match the flag's value_type: " +
        "true/false for boolean, a number, a string, or any JSON for json (never null).",
    ),
  })
  .refine((f) => (f.flag_key === undefined) !== (f.flag_id === undefined), {
    message: "Give exactly one of flag_key or flag_id.",
  });

const flagKeyOrIdSchema = z
  .object({
    flag_key: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe("Give exactly one of flag_key or flag_id."),
    flag_id: z.string().uuid().optional().describe("Give exactly one of flag_key or flag_id."),
  })
  .refine((f) => (f.flag_key === undefined) !== (f.flag_id === undefined), {
    message: "Give exactly one of flag_key or flag_id.",
  });

const conditionsDescription =
  "Who the Rule matches, AND-combined; [] (the default) matches everyone. Each is " +
  "{field, op, values}. Target a user group with {field: 'user_group', op: 'in', values: ['<group key>']} " +
  "(groups are resolved server-side; find keys with group_list). Other fields: user_id, platform, " +
  "app_version, country, or any custom attribute the SDK sends. Employees match only on verified calls. On an unverified call (for example a browser SDK without an identity token) the Employees group is empty, so a rule that excludes employees, or turns something off for them, still applies to them.";

const ruleBodyFields = {
  name: z
    .string()
    .min(1)
    .max(200)
    .describe('Human name shown on the Rules page, e.g. "TestFlight testers".'),
  environment_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("Limit the Rule to one environment. Omit or null = every environment."),
  environment: environmentSlugField
    .optional()
    .describe("Limit the Rule to one environment by slug, e.g. `stg`. Use this OR environment_id."),
  conditions: ruleConditionsSchema.optional().describe(conditionsDescription),
  enabled: z.boolean().optional().describe("Default true. A disabled Rule is skipped."),
  requires_verified_identity: z
    .boolean()
    .optional()
    .describe(
      "Default false. When true, the Rule matches only users whose identity the server verified, " +
        "so a client cannot claim to be a tester.",
    ),
  sort_order: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "Position in the project-wide order (lower is tried first). Omit on create to place it last.",
    ),
};

interface RulesToolDeps {
  api: ApiClient;
  environments: EnvironmentResolver;
}

export function buildRuleTools({ api, environments }: RulesToolDeps): Tool[] {
  /** The body's `environment_id` for a write: resolved from a slug, null for every
   *  environment, or absent when the caller named none. */
  async function writeEnvironment(input: {
    environment_id?: string | null;
    environment?: string;
  }): Promise<
    | { ok: true; field: { environment_id?: string | null } }
    | { ok: false; result: ToolHandlerResult }
  > {
    if (input.environment === undefined && input.environment_id === undefined) {
      return { ok: true, field: {} };
    }
    // `sticky: false` so removing the early return above can never let the saved global
    // add an environment filter to a write.
    const selection = await environments.select(input, "all", { sticky: false });
    if (!selection.ok) return selection;
    const { scope } = selection;
    return {
      ok: true,
      field: { environment_id: scope.kind === "one" ? (scope.send ?? null) : null },
    };
  }

  /** The scope a written Rule ended up with, from the API's response. */
  function ruleScope(environmentId: string | null): Promise<EnvironmentScope> {
    return environmentId === null
      ? Promise.resolve({ kind: "all" })
      : environments.scopeOf(environmentId);
  }

  return [
    defineTool({
      name: "rule_list",
      title: "List targeting Rules",
      description:
        "List the project's targeting Rules in evaluation order (lower sort_order is tried first). " +
        "A Rule is one set of conditions plus a value for each of 1..100 flags; for one flag, the first " +
        "enabled Rule that matches wins, after the kill switch and before experiments, rollouts and the default. " +
        "Filter by environment_id (Rules for that environment plus all-environment ones) or by one flag " +
        "(flag_key or flag_id) to answer 'why does this flag return X for this user'. " +
        "Call this before rule_create to avoid a duplicate. Values shown here are display-sanitised " +
        "(angle brackets and control characters replaced, long condition values shortened): never copy " +
        "them back into rule_update. To change conditions, write the whole list fresh from what the user " +
        "asked for (conditions replaces the list), or edit the Rule on the Rules page. " +
        `Shows at most ${MAX_LISTED_RULES} Rules; filter by flag or environment to narrow a large project.`,
      inputSchema: ruleListQuerySchema
        .extend({
          environment: environmentSlugField.optional(),
          flag_key: z
            .string()
            .min(1)
            .max(128)
            .optional()
            .describe(
              "Only Rules that configure this flag (resolved to its id). Give flag_key or flag_id, not both.",
            ),
        })
        .refine((v) => v.flag_key === undefined || v.flag_id === undefined, {
          message: "Give flag_key or flag_id, not both.",
        }),
      async handler(input) {
        const selection = await environments.select(input, "all");
        if (!selection.ok) return selection.result;
        const { scope } = selection;
        const query: Record<string, string> = {};
        if (scope.kind === "one" && scope.send) query.environment_id = scope.send;
        if (input.flag_id) query.flag_id = input.flag_id;
        if (input.flag_key !== undefined) {
          const resolved = await resolveFlagRefs(api, [{ flag_key: input.flag_key, value: true }]);
          if (!resolved.ok) return missingFlagsResult(resolved);
          query.flag_id = resolved.flags[0]!.flag_id;
        }
        const raw = await api.get<unknown>("/v1/rules", query);
        const parsed = z.object({ data: z.array(ruleRowSchema) }).safeParse(raw);
        if (!parsed.success) return unreadableResponse(false);
        const total = parsed.data.data.length;
        const shown = parsed.data.data.slice(0, MAX_LISTED_RULES);
        const more =
          total > shown.length
            ? `\n…and ${total - shown.length} more. Filter by flag_key or environment_id to see them.`
            : "";
        const label = await environmentLabels(environments);
        const where =
          scope.kind === "all"
            ? "all environments"
            : `${describeScope(scope)} (plus all-environment Rules)`;
        const text =
          total === 0
            ? `No Rules matched in ${where}. Create one with rule_create.`
            : `${total} Rule${total === 1 ? "" : "s"} in ${where}, in evaluation order:\n` +
              shown.map((r) => ` • ${describeRule(r, label)}`).join("\n") +
              more;
        return {
          content: [{ type: "text", text }],
          structuredContent: {
            environment: scopeStructured(scope),
            rules: shown.map(sanitizeRule),
            total,
            truncated: total > shown.length,
          },
        };
      },
    }),

    defineTool({
      name: "rule_create",
      title: "Create a targeting Rule for many flags",
      description:
        "Create one Rule that sets many flags at once for the users it matches — e.g. a 'TestFlight testers' " +
        "Rule with conditions [{field: 'user_group', op: 'in', values: ['testers']}] and 15 flags set to true. " +
        "List flags by flag_key (resolved here) or flag_id; each value must match the flag's value_type. " +
        "conditions [] matches everyone. The Rule is placed LAST unless sort_order is given, and is enabled by default. " +
        "Takes effect for SDKs on their next config fetch. Requires a secret API key with editor role (a dev key gets 403). " +
        "Errors: VALUE_TYPE_MISMATCH / INVALID_FLAG (details.flag_ids names the flags), INVALID_ENVIRONMENT, " +
        "409 RULE_LIMIT_REACHED (the project holds 500 Rules: switch off or delete unused ones on the Rules page).",
      inputSchema: z.object({
        ...ruleBodyFields,
        flags: z
          .array(flagRefSchema)
          .min(1)
          .max(100)
          .describe(
            "The flags this Rule sets, each once: [{flag_key, value}] or [{flag_id, value}] — exactly one of flag_key / flag_id per entry.",
          ),
      }),
      async handler(input) {
        const resolved = await resolveFlagRefs(api, input.flags);
        if (!resolved.ok) return missingFlagsResult(resolved);
        if (hasDuplicateIds(resolved.flags)) return duplicateFlagsResult();
        const { environment, environment_id, ...rest } = input;
        const env = await writeEnvironment({ environment, environment_id });
        if (!env.ok) return env.result;
        const parsed = parseBody(createProjectRuleSchema, {
          ...rest,
          ...env.field,
          flags: resolved.flags,
        });
        if (!parsed.ok) return parsed.result;
        const raw = await api.post<unknown>("/v1/rules", parsed.body);
        const res = z.object({ data: ruleRowSchema }).safeParse(raw);
        if (!res.success) return unreadableResponse(true);
        const label = await environmentLabels(environments);
        const text = `✓ Created Rule ${describeRule(res.data.data, label)}`;
        return {
          content: [{ type: "text", text }],
          structuredContent: {
            environment: scopeStructured(await ruleScope(res.data.data.environment_id)),
            rule: sanitizeRule(res.data.data),
          },
        };
      },
    }),

    defineTool({
      name: "rule_update",
      title: "Update a targeting Rule",
      description:
        "Change a Rule. Omitted fields keep their current value. Three ways to change its flags — use ONE: " +
        "`add_flags` adds flags or changes their values and keeps the rest; `remove_flags` takes flags out and " +
        "keeps the rest — both read the Rule's true values from the server, so PREFER them. `flags` REPLACES the " +
        "whole set (any flag you leave out is REMOVED); use it only with values you write yourself. " +
        "Never copy flag values or conditions out of rule_list into this call: rule_list shows display-sanitised " +
        "copies, and sending them back would change the Rule. `conditions` also replaces the whole list. " +
        "Naming one flag in both add_flags and remove_flags is refused. " +
        "A Rule must keep at least one flag. Set enabled: false to switch a Rule off without deleting it. " +
        "Requires a secret API key with editor role. Rules named admin-override:* are managed by the admin tool " +
        "and answer 409 RULE_RESERVED.",
      inputSchema: z
        .object({
          id: z.string().uuid().describe("Rule UUID (from rule_list)."),
          ...ruleBodyFields,
          name: ruleBodyFields.name.optional(),
          flags: z
            .array(flagRefSchema)
            .min(1)
            .max(100)
            .optional()
            .describe(
              "FULL replacement set: flags missing from it are removed from the Rule. Prefer add_flags / remove_flags.",
            ),
          add_flags: z
            .array(flagRefSchema)
            .min(1)
            .max(100)
            .optional()
            .describe("Flags to add, or whose value to change. Every other flag stays."),
          remove_flags: z
            .array(flagKeyOrIdSchema)
            .min(1)
            .max(100)
            .optional()
            .describe("Flags to take out of the Rule. Every other flag stays."),
        })
        .refine(
          (v) =>
            !(v.flags !== undefined && (v.add_flags !== undefined || v.remove_flags !== undefined)),
          { message: "Use flags (full replacement) OR add_flags/remove_flags, not both." },
        ),
      async handler(input) {
        const { id, flags, add_flags, remove_flags, environment, environment_id, ...fields } =
          input;
        const env = await writeEnvironment({ environment, environment_id });
        if (!env.ok) return env.result;
        let nextFlags: Array<{ flag_id: string; value: unknown }> | undefined;

        if (flags !== undefined) {
          const resolved = await resolveFlagRefs(api, flags);
          if (!resolved.ok) return missingFlagsResult(resolved);
          nextFlags = resolved.flags;
        } else if (add_flags !== undefined || remove_flags !== undefined) {
          // Read-modify-write: the API only takes the full set. Two editors racing
          // here last-write-wins, the same as the Rules page.
          const currentRaw = await api.get<unknown>(`/v1/rules/${id}`);
          const currentParsed = z.object({ data: ruleRowSchema }).safeParse(currentRaw);
          if (!currentParsed.success) return unreadableResponse(false);
          const current = currentParsed.data;
          const added = add_flags
            ? await resolveFlagRefs(api, add_flags)
            : { ok: true as const, flags: [] };
          if (!added.ok) return missingFlagsResult(added);
          const removeKeys = new Set(
            remove_flags?.flatMap((f) => (f.flag_key ? [f.flag_key] : [])),
          );
          const removeIds = new Set(remove_flags?.flatMap((f) => (f.flag_id ? [f.flag_id] : [])));
          // Keys against keys and ids against ids: a UUID passed as flag_key must not
          // pass this check and then match nothing below (a silent no-op write).
          const ruleKeys = new Set(current.data.flags.map((f) => f.flag_key));
          const ruleIds = new Set(current.data.flags.map((f) => f.flag_id));
          const notInRule = [
            ...[...removeKeys].filter((k) => !ruleKeys.has(k)),
            ...[...removeIds].filter((i) => !ruleIds.has(i)),
          ];
          if (notInRule.length > 0) {
            return refusal(
              `This Rule does not configure ${notInRule.map((k) => wrapUntrusted(k)).join(", ")}. ` +
                "Nothing was written. Read its flags with rule_list (flag_key is the key, flag_id the UUID).",
              { not_in_rule: stripList(notInRule) },
            );
          }
          const removedIds = new Set(
            current.data.flags
              .filter((f) => removeKeys.has(f.flag_key) || removeIds.has(f.flag_id))
              .map((f) => f.flag_id),
          );
          if (hasDuplicateIds(added.flags)) return duplicateFlagsResult();
          const both = added.flags.filter((f) => removedIds.has(f.flag_id));
          if (both.length > 0) {
            return refusal(
              "The same flag is in both add_flags and remove_flags. Nothing was written. Name it once.",
              { in_both: both.map((f) => f.flag_id) },
            );
          }
          const byId = new Map(
            current.data.flags
              .filter((f) => !removeKeys.has(f.flag_key) && !removeIds.has(f.flag_id))
              .map((f) => [f.flag_id, f.value] as const),
          );
          for (const f of added.flags) byId.set(f.flag_id, f.value);
          if (byId.size === 0) {
            return refusal(
              "That would leave the Rule with no flags. Nothing was written. A Rule needs at least one " +
                "flag; switch it off with enabled: false, or delete it on the Rules page.",
            );
          }
          nextFlags = [...byId].map(([flag_id, value]) => ({ flag_id, value }));
        }

        if (nextFlags !== undefined && hasDuplicateIds(nextFlags)) return duplicateFlagsResult();
        const parsed = parseBody(updateProjectRuleSchema, {
          ...fields,
          ...env.field,
          ...(nextFlags !== undefined ? { flags: nextFlags } : {}),
        });
        if (!parsed.ok) return parsed.result;
        const raw = await api.patch<unknown>(`/v1/rules/${id}`, parsed.body);
        const res = z.object({ data: ruleRowSchema }).safeParse(raw);
        if (!res.success) return unreadableResponse(true);
        const label = await environmentLabels(environments);
        const text = `✓ Updated Rule ${describeRule(res.data.data, label)}`;
        return {
          content: [{ type: "text", text }],
          structuredContent: {
            environment: scopeStructured(await ruleScope(res.data.data.environment_id)),
            rule: sanitizeRule(res.data.data),
          },
        };
      },
    }),
  ];
}
