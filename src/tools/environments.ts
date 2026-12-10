/**
 * `environment_list` and `environment_use` (0.6-B, sticky environment 0.6): the environments of
 * the API key's project, which one the key reads by default, which one a call with no
 * `environment` resolves to, and the one call that sets the global (sticky) environment shared
 * with `sheepit env use`. Every tool that takes `environment_id` also takes `environment`, a
 * slug from this list; resolution lives in `lib/environments.ts`.
 *
 * Environment names are chosen by people, so they are wrapped on the text channel and
 * sanitised on the structured one. A refused `environment_use` is an `isError` result, so
 * `$mcp_tool_invoked` (tool_name, success=false) already records it; no event of its own.
 */

import { z } from "zod";
import { ApiError } from "../lib/api-client.js";
import { writeStickyEnvironment } from "../lib/credentials.js";
import {
  type EnvironmentResolver,
  environmentText,
  environmentSlugField,
} from "../lib/environments.js";
import { sanitizeUntrustedFields, truncateUntrusted, wrapUntrusted } from "../lib/untrust.js";
import { type Tool, type ToolHandlerResult, defineTool } from "./define.js";

function refused(text: string): ToolHandlerResult {
  return { content: [{ type: "text", text }], isError: true };
}

export function buildEnvironmentTools(deps: {
  environments: EnvironmentResolver;
  /** The profile the global environment is saved under; undefined for a `SHEEPIT_API_KEY` key. */
  profileName?: string;
  /** Test seam: where the global is written. Defaults to credentials.json. */
  write?: (profileName: string, slug: string | undefined) => Promise<void>;
}): Tool[] {
  const write = deps.write ?? writeStickyEnvironment;

  return [
    defineTool({
      name: "environment_list",
      title: "List the project's environments",
      description: [
        "List the environments of the project this API key belongs to, with each one's id, name",
        "and slug; which one is the key's default (Production for a `sheepit login` key); and which",
        "one a call that names none resolves to (`active_environment`). Call it before naming an",
        "environment: slugs differ per project (new projects get `dev`, `stg`, `prd`; older ones",
        "may use e.g. `production`, `staging`).",
        "Which environment a call acts on, first match wins: the call's own `environment` (or",
        "`environment_id`), then the global one saved with `environment_use` or `sheepit env use`,",
        "then the key's default. No environment is ever fixed at login.",
        'Pass a slug as `environment` (e.g. `environment: "dev"`) to any tool that takes an',
        "environment, such as `insights_query`, `release_list` or `rule_list`. Read-only.",
      ].join(" "),
      inputSchema: z.object({}),
      async handler() {
        // `current`, not `directory`: an environment created mid-session shows up here too.
        const dir = await deps.environments.current();
        const environments = dir.environments.map((e) => ({
          id: e.id,
          name: e.name,
          slug: e.slug,
          is_production: e.is_production,
          is_key_default: e.id === dir.default_environment_id,
        }));
        sanitizeUntrustedFields(environments, ["*.name", "*.slug"]);
        const defaultEnv = dir.environments.find((e) => e.id === dir.default_environment_id);
        const active = await deps.environments.active();
        const lines = dir.environments.map(
          (e) =>
            `  - ${environmentText(e)} id=${e.id}` +
            (e.is_production ? " [production]" : "") +
            (e.id === dir.default_environment_id ? " ← this key's default" : "") +
            (active.environment?.id === e.id ? " ← active" : ""),
        );
        const activeText = active.error
          ? `Your saved default environment cannot be used: ${wrapUntrusted(active.error, 400)}`
          : active.environment
            ? `Calls that name no environment use ${environmentText(active.environment)}` +
              (active.source === "global"
                ? " (the global default you saved)."
                : " (the key's default).")
            : "Calls that name no environment use the key's own environment.";
        const summary =
          `${environments.length} environment(s) in this project. ${activeText}` +
          (defaultEnv
            ? ""
            : ` This key's default is environment ${dir.default_environment_id}, which is not in the list.`) +
          " The saved default applies to `insights_query`, `release_list`, `release_regressions`, `rule_list`, `user_flags_explain` and `experiment_create`; `release_health` and the rule and campaign writes use an environment only when the call names one." +
          (lines.length > 0 ? `\n${lines.join("\n")}` : "");
        const activeStructured = active.environment
          ? {
              id: active.environment.id,
              name: truncateUntrusted(active.environment.name, 64),
              slug: truncateUntrusted(active.environment.slug, 40),
              source: active.source,
            }
          : null;
        return {
          content: [{ type: "text", text: summary }],
          structuredContent: {
            project_id: dir.project_id,
            default_environment_id: dir.default_environment_id,
            active_environment: activeStructured,
            ...(active.error ? { active_environment_error: wrapUntrusted(active.error, 400) } : {}),
            environments,
          },
        };
      },
    }),
    defineTool({
      name: "environment_use",
      title: "Set or clear the global default environment",
      description: [
        "Save ONE global default environment for this profile. It is used, without being told, by",
        "`insights_query`, `release_list`, `release_regressions`, `rule_list`, `user_flags_explain` and `experiment_create`",
        "(where it satisfies the required environment). `release_health`, `rule_create`, `rule_update`",
        "and `campaign_create` ignore it and use an environment only when the call names one.",
        "Same setting as `sheepit env use`, so the CLI and this server share it.",
        "Pass `environment` (a slug from `environment_list`) to set it, or `clear: true` to drop it,",
        "after which calls use the key's default (Production for a `sheepit login` key).",
        "A call's own `environment` still wins over the saved one. The slug is checked against the",
        "project's environments first. Nothing is chosen at login. Writes only the one saved",
        "setting in ~/.sheepit/credentials.json.",
      ].join(" "),
      inputSchema: z.object({
        environment: environmentSlugField
          .describe(
            "Slug of the environment to save as the global default, from `environment_list`.",
          )
          .optional(),
        clear: z.boolean().optional().describe("true: remove the saved default instead."),
      }),
      async handler(input) {
        const { environment: slug, clear } = input;
        if ((slug === undefined) === (clear !== true)) {
          return refused(
            "Pass either `environment` (a slug) to set the default, or `clear: true` to drop it.",
          );
        }
        const profile = deps.profileName;
        if (!profile) {
          return refused(
            "This server was started with SHEEPIT_API_KEY, which has no saved profile to hold a default environment. Start it from a `sheepit login` profile instead.",
          );
        }
        if (slug === undefined) {
          try {
            await write(profile, undefined);
          } catch (err) {
            return refused(
              `Could not save the change: ${wrapUntrusted((err as Error).message, 300)}`,
            );
          }
          return {
            content: [
              {
                type: "text",
                text: "Cleared the global default environment. Calls that name none use the key's default (Production for a `sheepit login` key).",
              },
            ],
            structuredContent: { environment: null, verified: true },
          };
        }

        // Validate online, as `sheepit env use` does. A directory this key cannot read is not
        // proof the slug is wrong: that case saves it anyway, and a wrong value then fails
        // loudly at the next call that uses it. A dead key (401) is not that case.
        let verified = true;
        try {
          const dir = await deps.environments.current();
          if (!dir.environments.some((e) => e.slug === slug)) {
            const valid =
              dir.environments.length === 0
                ? "none"
                : dir.environments.map(environmentText).join(", ");
            return refused(
              `No environment \`${slug}\` in this project. Valid environments: ${valid}. Nothing was changed.`,
            );
          }
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) throw err;
          verified = false;
        }
        try {
          await write(profile, slug);
        } catch (err) {
          return refused(
            `Could not save the change: ${wrapUntrusted((err as Error).message, 300)}`,
          );
        }
        return {
          content: [
            {
              type: "text",
              text:
                `Saved \`${slug}\` as the global default environment. Tools that take an environment use it unless the call names one; ` +
                "`sheepit env show` and `environment_list` show it, and `clear: true` drops it." +
                (verified
                  ? ""
                  : " Could not check it against the project's environments (this key cannot list them), so a wrong slug will fail at the next call that uses it."),
            },
          ],
          structuredContent: { environment: slug, verified },
        };
      },
    }),
  ];
}
