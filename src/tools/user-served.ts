/**
 * `user_flags_explain` — what an app user's devices are served, and why. Read-only wrapper over
 * `GET /v1/audience-users/:userId/evaluation` (+ `/devices` for metadata), which needs a secret
 * key with `end_users:read` + `config:read`; a dev key gets 403. No exposures, no flag metering, no device writes.
 * Output rules: src/lib/untrust.ts (every string a customer or SDK controls is wrapped in the
 * text and stripped in structuredContent); environment rules: src/lib/environments.ts.
 */

import { z } from "zod";
import type { ApiClient } from "../lib/api-client.js";
import {
  type EnvironmentResolver,
  describeScope,
  environmentSlugField,
  scopeStructured,
} from "../lib/environments.js";
import { truncateUntrusted, wrapUntrusted } from "../lib/untrust.js";
import { PLATFORM_VALUES } from "../vendor/flag-schemas.js";
import { type Tool, defineTool } from "./define.js";

const inputSchema = z.object({
  identified_user_id: z
    .string()
    .min(1)
    .max(256)
    .refine((v) => !/[/\\]/.test(v) && v !== "." && v !== "..", {
      message: "ids containing / or \\, and . or .., are not supported by the API path",
    })
    .describe(
      "The id the customer's own app passes to the SDK's identify(userId:). Not a Sheepit dashboard account id.",
    ),
  environment: environmentSlugField.optional(),
  environment_id: z
    .string()
    .uuid()
    .optional()
    .describe("Environment UUID. Use this OR `environment`."),
  flag: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe(
      "Only this flag key. The common question is why user X gets flag Y; this keeps the output small.",
    ),
  platform: z
    .enum(PLATFORM_VALUES)
    .optional()
    .describe(
      "Only used when the user has no bound device (the user-level evaluation); the API ignores it when devices are bound.",
    ),
});

const nStr = z.string().nullable();
const stepSchema = z
  .object({
    stage: z.string(),
    id: nStr,
    matched: z.boolean(),
    reason: nStr,
    bucket: z.number().nullable(),
    current_pct: z.number().nullable(),
    experiment_key: nStr,
    variant_key: nStr,
  })
  .passthrough();
const servedFlagSchema = z
  .object({
    value: z.unknown(),
    source: z.string(),
    source_id: nStr,
    variant_key: nStr,
    stopped_by: nStr,
    steps: z.array(stepSchema),
  })
  .passthrough();
const flagsSchema = z.record(servedFlagSchema);
const deviceEvalSchema = z
  .object({
    device_id: z.string(),
    platform: nStr,
    app_version: nStr,
    last_seen_at: z.string(),
    device_resolution: z.string(),
    identity_verified: z.boolean(),
    flags: flagsSchema,
    groups_unavailable: z.boolean(),
  })
  .passthrough();
const userLevelSchema = z
  .object({
    basis: z.string(),
    platform: nStr,
    flags: flagsSchema,
    pending_device_experiments: z.array(z.string()),
    groups_unavailable: z.boolean(),
  })
  .passthrough();
const evaluationSchema = z.object({
  data: z
    .object({
      user_id: z.string(),
      environment: z.object({ id: z.string(), slug: z.string() }).passthrough(),
      config_version: z.string(),
      devices: z.array(deviceEvalSchema),
      devices_truncated: z.boolean(),
      user_level: userLevelSchema.nullable(),
    })
    .passthrough(),
});
const deviceMetaSchema = z
  .object({
    device_id: z.string(),
    platform: nStr,
    app_version: nStr,
    build_number: nStr,
    os_name: nStr,
    os_version: nStr,
    device_model: nStr,
    locale: nStr,
    country: nStr,
  })
  .passthrough();
const devicesSchema = z.object({
  data: z.object({
    environments: z.array(
      z.object({ environment_id: z.string(), devices: z.array(deviceMetaSchema) }).passthrough(),
    ),
  }),
});
type ServedFlag = z.infer<typeof servedFlagSchema>;
type DeviceEval = z.infer<typeof deviceEvalSchema>;
type Evaluation = z.infer<typeof evaluationSchema>["data"];
type DeviceMeta = z.infer<typeof deviceMetaSchema>;

/**
 * Strip every string value AND object key of a payload that holds customer- or SDK-controlled data.
 * Values keep `maxChars` (the text channel's flag-value cap, so both channels report the same value).
 */
function cleanDeep(node: unknown, maxChars = 200, depth = 0): unknown {
  if (typeof node === "string") return truncateUntrusted(node, maxChars);
  if (depth > 32) return "[depth limit]";
  if (Array.isArray(node)) return node.map((n) => cleanDeep(n, maxChars, depth + 1));
  if (node !== null && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      let key = truncateUntrusted(k);
      // Two keys can sanitize to the same string; keep both rather than dropping one.
      // Own keys only: `in` would also match `toString`, `constructor`… on Object.prototype.
      for (let n = 2; Object.hasOwn(out, key); n++) key = `${truncateUntrusted(k)}#${n}`;
      out[key] = cleanDeep(v, maxChars, depth + 1);
    }
    return out;
  }
  return node;
}

function pickFlags(flags: Record<string, ServedFlag>, flag: string | undefined) {
  const entries = Object.entries(flags);
  return flag === undefined ? entries : entries.filter(([k]) => k === flag);
}

/** With `flag`, only the experiments that flag's evaluation names; otherwise all of them. */
function pickExperiments(d: DeviceEval, flag: string | undefined): unknown {
  // `experiments` rides through the schema's passthrough, so it is untyped here.
  const all = (d as { experiments?: unknown }).experiments;
  if (flag === undefined || all === null || typeof all !== "object") return all;
  const keys = new Set(
    pickFlags(d.flags, flag).flatMap(([, f]) => f.steps.map((st) => st.experiment_key)),
  );
  return Object.fromEntries(Object.entries(all).filter(([k]) => keys.has(k)));
}

/** One clause: why the flag has this value, from the deciding source and the stages that did not decide. */
function reasonOf(f: ServedFlag): string {
  if (f.stopped_by === "groups_unavailable") {
    return "a group lookup was unavailable, so evaluation stopped at the default";
  }
  if (f.stopped_by) {
    return `evaluation stopped (${wrapUntrusted(f.stopped_by, 64)}, not known to this tool version)`;
  }
  const decided = f.steps.find((s) => s.matched);
  const missed = f.steps
    .filter((s) => !s.matched)
    .slice(0, 3)
    .map(
      (s) =>
        `${s.stage}${s.id ? ` ${wrapUntrusted(s.id, 64)}` : ""} skipped${s.reason ? ` (${wrapUntrusted(s.reason, 80)})` : ""}`,
    );
  const tail = missed.length > 0 ? `; ${missed.join(", ")}` : "";
  switch (f.source) {
    case "kill_switch":
      return `kill switch is open${tail}`;
    case "rule":
      return `matched rule ${wrapUntrusted(f.source_id, 64)}${tail}`;
    case "experiment":
      return `assigned by experiment ${wrapUntrusted(decided?.experiment_key ?? f.source_id, 64)}${tail}`;
    case "rollout": {
      const where =
        typeof decided?.bucket === "number" && typeof decided.current_pct === "number"
          ? `bucket ${decided.bucket} < ${decided.current_pct}%`
          : "inside the rollout";
      return `${where} of rollout ${wrapUntrusted(f.source_id, 64)}${tail}`;
    }
    case "default":
      return `nothing decided, so the flag's default${tail}`;
    default:
      return `decided by ${wrapUntrusted(f.source, 64)}, a source not known to this tool version${tail}`;
  }
}

function valueText(f: ServedFlag): string {
  if (f.value === undefined) return "(no value in the response)";
  // A deeply nested value overflows JSON.stringify's recursion on Node 20's
  // default stack (the published floor), which would fail the whole tool call.
  let text: string;
  try {
    text = JSON.stringify(f.value);
  } catch {
    return "(value too deeply nested to show)";
  }
  return wrapUntrusted(text, 2000);
}

function flagLine(key: string, f: ServedFlag): string {
  const variant = f.variant_key ? `, variant ${wrapUntrusted(f.variant_key, 64)}` : "";
  return `    ${wrapUntrusted(key, 128)} = ${valueText(f)} (${f.source}${variant}) — ${reasonOf(f)}`;
}

function flagBlock(flags: Record<string, ServedFlag>, flag: string | undefined): string[] {
  const picked = pickFlags(flags, flag);
  if (picked.length > 0) return picked.map(([k, f]) => flagLine(k, f));
  return [
    flag === undefined
      ? "    (no flags in this environment's config)"
      : `    flag ${wrapUntrusted(flag, 128)} is not in the served config (unknown key, draft, archived, or not for this platform)`,
  ];
}

function metaText(m: DeviceMeta | undefined, d: DeviceEval): string {
  const bits = [
    d.platform ?? m?.platform,
    d.app_version ?? m?.app_version,
    m?.build_number ? `build ${m.build_number}` : null,
    m?.os_name ? `${m.os_name} ${m.os_version ?? ""}`.trim() : null,
    m?.device_model,
    m?.locale,
    m?.country,
  ].filter((x): x is string => !!x);
  return `${bits.length > 0 ? wrapUntrusted(bits.join(", ")) : "no metadata"}; last seen ${d.last_seen_at}`;
}

const RESOLUTION_NOTE: Record<string, string> = {
  resolved: "device resolved",
  unknown_device:
    "UNKNOWN DEVICE: it could not be resolved, so values may not reflect its real attributes",
  lookup_error: "DEVICE LOOKUP FAILED: values may be incomplete",
};

function renderText(
  ev: Evaluation,
  metas: Map<string, DeviceMeta>,
  devicesError: string | null,
  envText: string,
  flag: string | undefined,
): string {
  const out: string[] = [
    `Flags served to user ${wrapUntrusted(ev.user_id)} in ${envText} (config version ${ev.config_version}). Read-only: no exposures, no flag metering, no device writes.`,
  ];
  if (devicesError) {
    out.push(`Device metadata unavailable (${devicesError}); the evaluation below is complete.`);
  }
  for (const d of ev.devices) {
    out.push(
      `Device ${wrapUntrusted(d.device_id, 128)} — ${metaText(metas.get(d.device_id), d)}; ${Object.hasOwn(RESOLUTION_NOTE, d.device_resolution) ? RESOLUTION_NOTE[d.device_resolution] : `resolution ${wrapUntrusted(d.device_resolution, 64)}`}${d.identity_verified ? "" : "; identity not verified"}${d.groups_unavailable ? "; group lookup unavailable" : ""}`,
      ...flagBlock(d.flags, flag),
    );
  }
  if (ev.devices_truncated) {
    out.push(
      "More devices are bound than shown: only the 10 most recently seen devices are evaluated.",
    );
  }
  if (ev.user_level) {
    out.push(
      "No devices are bound in this environment (or the user is unknown). The user-level evaluation is what a newly identified device would get:",
      ...flagBlock(ev.user_level.flags, flag),
    );
    if (ev.user_level.pending_device_experiments.length > 0) {
      out.push(
        `Device-level experiments pending until a device exists: ${ev.user_level.pending_device_experiments.map((k) => wrapUntrusted(k, 128)).join(", ")}.`,
      );
    }
    if (ev.user_level.groups_unavailable) {
      out.push("A group lookup was unavailable; group-dependent flags show their default.");
    }
  } else if (ev.devices.length === 0) {
    out.push("No devices and no user-level evaluation were returned.");
  }
  return out.join("\n");
}

export function buildUserServedTools({
  api,
  environments,
}: {
  api: ApiClient;
  environments: EnvironmentResolver;
}): Tool[] {
  return [
    defineTool({
      name: "user_flags_explain",
      title: "Explain the flags a user is served",
      description:
        "Explain what flag values an app user is served and why. identified_user_id is the id the customer's app passes to the SDK's identify(userId:), not a dashboard account. " +
        "Evaluates up to 10 of the user's bound devices (most recently seen first) in ONE environment and, per flag, reports the value, the deciding source (kill_switch|rule|experiment|rollout|default), the variant and the stages that did not decide. " +
        "Pass `flag` with a flag key to answer why user X gets flag Y. " +
        "An environment is required: `environment` (slug) or `environment_id`, else the default saved with `environment_use`; with none the call fails and points to `environment_list`. " +
        "A user with no bound device (or an unknown user, which is not an error) gets the user-level evaluation, what a newly identified device would get; `platform` applies only then. " +
        "Read-only: no exposures, no flag metering, no device writes. Requires a secret API key with end_users:read and config:read; a dev key gets 403.",
      inputSchema,
      async handler(input) {
        const { identified_user_id, environment, environment_id, flag, platform } = input;
        const selection = await environments.select({ environment, environment_id }, "required");
        if (!selection.ok) return selection.result;
        const { scope } = selection;
        if (scope.kind !== "one" || !scope.send) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: "Name an environment: pass `environment` (a slug) or `environment_id`. Call `environment_list` to see them.",
              },
            ],
          };
        }

        const base = `/v1/audience-users/${encodeURIComponent(identified_user_id)}`;
        // A devices failure is reported, never allowed to hide the evaluation.
        const devicesP = api.get<unknown>(`${base}/devices`, { environment: scope.send }).then(
          (r) => ({ ok: true as const, r }),
          (e: unknown) => ({ ok: false as const, e }),
        );
        const evalP = api
          .get<unknown>(`${base}/evaluation`, { environment: scope.send, platform })
          .then(
            (r) => ({ ok: true as const, r }),
            (e: unknown) => ({ ok: false as const, e }),
          );
        const [evalRes, devRes] = await Promise.all([evalP, devicesP]);
        if (!evalRes.ok) throw evalRes.e;

        const parsedEval = evaluationSchema.safeParse(evalRes.r);
        if (!parsedEval.success) {
          throw new Error(
            "Unexpected response from the evaluation endpoint (does this Sheepit install predate it?).",
          );
        }
        const ev = parsedEval.data.data;
        const metas = new Map<string, DeviceMeta>();
        let devicesError: string | null = null;
        const parsedDevices = devRes.ok ? devicesSchema.safeParse(devRes.r) : null;
        if (parsedDevices?.success) {
          const envs = parsedDevices.data.data.environments;
          const forEnv = envs.find((e) => e.environment_id === ev.environment.id);
          if (forEnv) for (const m of forEnv.devices) metas.set(m.device_id, m);
          // Never borrow another environment's metadata.
          else if (envs.length > 0)
            devicesError = "devices response had no entry for this environment";
        } else if (parsedDevices) {
          devicesError = "devices response had an unexpected shape";
        } else if (!devRes.ok) {
          const status = (devRes.e as { status?: number }).status;
          devicesError = status ? `devices call failed with HTTP ${status}` : "devices call failed";
        }

        // Text is built from the original strings (wrapped); structuredContent is a cleaned copy.
        const text = renderText(ev, metas, devicesError, describeScope(scope), flag);
        const filtered = {
          ...ev,
          devices: ev.devices.map((d) => ({
            ...d,
            flags: Object.fromEntries(pickFlags(d.flags, flag)),
            experiments: pickExperiments(d, flag),
          })),
          user_level: ev.user_level
            ? { ...ev.user_level, flags: Object.fromEntries(pickFlags(ev.user_level.flags, flag)) }
            : null,
        };
        return {
          content: [{ type: "text", text }],
          structuredContent: {
            environment: scopeStructured(scope),
            evaluation: cleanDeep(filtered, 2000),
            devices_metadata: parsedDevices?.success ? cleanDeep([...metas.values()]) : null,
            devices_metadata_error: devicesError,
          },
        };
      },
    }),
  ];
}
