/**
 * Experiment↔flag control bindings — how variant payloads are attached to a flag. Wraps
 * `/v1/experiments/:id/flags` (apps/api/src/routes/v1/experiment-bindings.ts; secret key, viewer for
 * reads, editor for writes). The API has GET list, POST bind, PATCH, DELETE and no PUT.
 *
 *   experiment_flag_list   → GET    /v1/experiments/:id/flags
 *   experiment_flag_bind   → POST   /v1/experiments/:id/flags
 *   experiment_flag_update → PATCH  /v1/experiments/:id/flags/:flagId
 *   experiment_flag_unbind → DELETE /v1/experiments/:id/flags/:flagId   (destructive)
 *
 * Bindings are CAUSAL: they decide what devices are served on /v1/config. Registered by
 * `buildExperimentTools` (experiments.ts).
 */

import { z } from "zod";
import { bindExperimentFlagSchema, updateExperimentFlagBodySchema } from "../vendor/index.js";
import type { ApiClient } from "../lib/api-client.js";
import {
  wrapUntrusted,
  truncateUntrusted,
  sanitizeUntrustedFields,
  hasHiddenChars,
  UNTRUSTED_MARKERS,
} from "../lib/untrust.js";
import { type Tool, type ToolHandlerResult, defineTool } from "./define.js";

/**
 * The binding as parsed from the API. Unknown keys are dropped, which is what makes `contains_invisible_chars` (set
 * only by this tool, in `cleanBinding`) impossible for the server to forge: it is recomputed, never read.
 */
const bindingSchema = z.object({
  id: z.string().uuid(),
  experiment_id: z.string().uuid(),
  flag_id: z.string().uuid(),
  precedence: z.number(),
  // The API emits `Date#toISOString()` (always `Z`), so no offset form is accepted.
  created_at: z.string().datetime().optional(),
  flag_key: z.string().nullable(),
  flag_name: z.string().nullable(),
  values: z
    .array(
      z.object({
        // `ExperimentVariant.id` is written by Prisma `@default(uuid())`. The key cap is the vendored input cap: a key
        // within it is never cut by the 200-char sanitiser, so `variant_key_altered` cannot miss a truncation. The
        // `.max(50)` on `values` is the API's input cap on a binding's values.
        variant_id: z.string().uuid(),
        variant_key: z.string().max(128).nullable(),
        value: z.unknown(),
      }),
    )
    .max(50)
    .optional(),
});
type ParsedBinding = z.infer<typeof bindingSchema>;
type Binding = Omit<ParsedBinding, "values"> & {
  values?: Array<
    NonNullable<ParsedBinding["values"]>[number] & {
      /** Set by this tool (never by the API) when `value` holds invisible characters or a sentinel marker. */
      contains_invisible_chars?: boolean;
      /** Set by this tool when `variant_key` had characters replaced for display: it is NOT the real key. */
      variant_key_altered?: boolean;
    }
  >;
};

type BadResponseOp = "list" | "bind" | "update";

const WRITE_AFTERMATH: Record<Exclude<BadResponseOp, "list">, string> = {
  bind: "The bind may have been applied: re-read with experiment_flag_list before retrying (a retry of a bind that did succeed returns 409 EXPERIMENT_FLAG_ALREADY_BOUND).",
  update:
    "The update may have been applied: re-read with experiment_flag_list before retrying (two updates of the same binding at once can make the loser fail with a generic 409 CONFLICT; re-read, then send it again).",
};

/** A typed tool error (isError result) for an API response that does not have the documented shape. A read changed nothing; a write may have. */
function badResponse(op: BadResponseOp, error: z.ZodError): ToolHandlerResult {
  const paths = [...new Set(error.issues.map((i) => i.path.join(".") || "(root)"))].slice(0, 5);
  const what = op === "list" ? "binding list" : "binding";
  const aftermath = op === "list" ? "Nothing was changed (this was a read)." : WRITE_AFTERMATH[op];
  return {
    content: [
      {
        type: "text",
        text: `The Sheepit API returned a ${what} that does not match its documented shape (${paths.join(", ")}). ${aftermath}`,
      },
    ],
    structuredContent: { error: { code: "invalid_api_response", paths } },
    isError: true,
  };
}

function parseBinding(raw: unknown): { binding: Binding } | { error: z.ZodError } {
  const r = bindingSchema.safeParse(raw);
  return r.success ? { binding: r.data } : { error: r.error };
}

// Identifiers and names only; `values.*.value` is deliberately absent (see `cleanBinding`).
export const BINDING_FIELDS = [
  "flag_key",
  "flag_name",
  "values.*.variant_key",
  "values.*.variant_id",
];

const experimentId = z.string().uuid().describe("Experiment UUID.");
const flagId = z.string().uuid().describe("Flag UUID (from flag_list).");

const COVERAGE =
  '`values` must cover EVERY variant of the experiment ({variant_key, value}; value is any JSON, including false/0/""/null): ' +
  "a variant with no value silently falls through to the rollout and that arm vanishes from the readout. ";
const PRECEDENCE_BASE =
  "`precedence` (0-9999, lowest claims a device first) sets the EXPERIMENT's claim order across its whole exclusion group";
const PRECEDENCE =
  `${PRECEDENCE_BASE}; it is required only ` +
  "when another non-terminal experiment already owns the flag (otherwise 409 EXPERIMENT_FLAG_PRECEDENCE_REQUIRED; the tool output lists the experiments that already own the flag, with their status and precedence). ";
/** PATCH has no such 409 (only POST bind checks for an owning experiment), so the update text must not name it. */
const PRECEDENCE_UPDATE = `${PRECEDENCE_BASE}. `;
const COPY_FROM_STRUCTURED =
  "To update a binding, copy `values` from structuredContent, NOT from the text (the text shows values wrapped and truncated). ";
const INVISIBLE_NOTE =
  "A returned value that holds invisible characters is flagged `contains_invisible_chars: true` by this tool (the value itself is unchanged; the flag is ignored if sent back). " +
  "Entries whose `variant_key` is null cannot be sent back (the input requires a non-empty string `variant_key`), and an entry flagged `variant_key_altered: true` (its key had characters replaced for display, so it is not the real key) is refused with a message; drop it or correct the key before sending. ";
const NOT_ATOMIC =
  "The PATCH applies precedence first and is not atomic: if it fails after a precedence change, re-read with experiment_flag_list before retrying. ";

const VALUE_TEXT_MAX = 200;
/** Same cap as `rule_list` (MAX_LISTED_RULES): a rendered list never exceeds 50 rows. */
const MAX_LISTED_BINDINGS = 50;
/** The API returns at most this many bindings per experiment (take: 500), so a flag_key search covers only that window. */
const API_LIST_WINDOW = 500;

const MAX_TEXT_DEPTH = 64;
const DEEP_PLACEHOLDER = "[value too deeply nested to display; see structuredContent]";

/** True when a JSON value nests deeper than `limit` (iterative, so a hostile depth cannot overflow the stack). */
function deeperThan(v: unknown, limit: number): boolean {
  const stack: Array<[unknown, number]> = [[v, 0]];
  while (stack.length > 0) {
    const [node, depth] = stack.pop()!;
    if (node === null || typeof node !== "object") continue;
    if (depth >= limit) return true;
    for (const child of Array.isArray(node) ? node : Object.values(node)) {
      stack.push([child, depth + 1]);
    }
  }
  return false;
}

/**
 * A value for the TEXT channel only. Normally it is `wrapUntrusted` (spotlighted, control/format characters
 * stripped from this copy, cut at VALUE_TEXT_MAX and labelled when cut). A value nested past MAX_TEXT_DEPTH, or one
 * `JSON.stringify` cannot serialise, is NOT shown at all: the text carries a placeholder and the value exists only in
 * structuredContent, where `contains_invisible_chars` flags it instead.
 */
export function valueText(value: unknown): string {
  if (deeperThan(value, MAX_TEXT_DEPTH)) return DEEP_PLACEHOLDER;
  let json: string;
  try {
    json = JSON.stringify(value) ?? "undefined";
  } catch {
    return DEEP_PLACEHOLDER;
  }
  const wrapped = wrapUntrusted(json, VALUE_TEXT_MAX);
  // Same measure `wrapUntrusted` cuts on (length after its own stripping), so the label never lies.
  return truncateUntrusted(json, Number.POSITIVE_INFINITY).length > VALUE_TEXT_MAX
    ? `${wrapped} (truncated to ${VALUE_TEXT_MAX} chars; full value in structuredContent)`
    : wrapped;
}

// Detection is `hasHiddenChars` (lib/untrust.ts): the three explicit classes plus every Cf/Cc code point, so it flags
// any other format character too. It is NOT a superset of the text channel's strip set: 27 structural code points are
// stripped from the text but never flagged (TAB, LF, CR, the ASCII angle brackets and 22 angle-bracket lookalikes),
// because ordinary values hold newlines. In the text channel the ASCII angle brackets in the strip set are what make a literal
// sentinel marker unforgeable (a value cannot contain the marker once `<` and `>` are gone). That list is a SNAPSHOT of the lookalikes known on the day it was written
// (the golden code-point test pins it), not an exhaustive defense. A literal sentinel marker is flagged separately. The value itself is never altered.
const hasMarker = (s: string) =>
  s.includes(UNTRUSTED_MARKERS.END) || s.includes(UNTRUSTED_MARKERS.BEGIN);
const TAG_CHARS = "[\\u{E0000}-\\u{E007F}]";
const HAS_TAG = new RegExp(TAG_CHARS, "u");
const ALL_TAGS = new RegExp(TAG_CHARS, "gu");

/** What kind of finding a value produced: shown in the text note so the reader knows which class fired. */
type InvisibleKind =
  | "hidden/format characters"
  | "Tag characters"
  | "a sentinel marker"
  | "content too large or deep to scan";

function addKinds(kinds: Set<InvisibleKind>, s: string): void {
  if (hasMarker(s)) kinds.add("a sentinel marker");
  if (HAS_TAG.test(s)) kinds.add("Tag characters");
  if (hasHiddenChars(s.replace(ALL_TAGS, ""))) kinds.add("hidden/format characters");
}
const MAX_SCAN_DEPTH = 64;
const MAX_SCAN_NODES = 100_000;

/**
 * The kinds of invisible/format content inside `v` (strings and object keys); empty = none. Iterative; a value nested
 * past MAX_SCAN_DEPTH or larger than MAX_SCAN_NODES nodes cannot be fully checked, so it reports "too large or deep to
 * scan" (fail closed). The scan runs before, and independently of, the text channel's depth placeholder.
 */
export function invisibleKinds(v: unknown): Set<InvisibleKind> {
  const kinds = new Set<InvisibleKind>();
  const stack: Array<[unknown, number]> = [[v, 0]];
  let visited = 0;
  while (stack.length > 0) {
    const [node, depth] = stack.pop()!;
    if (++visited > MAX_SCAN_NODES) return kinds.add("content too large or deep to scan");
    if (typeof node === "string") {
      addKinds(kinds, node);
      continue;
    }
    if (node === null || typeof node !== "object") continue;
    if (depth >= MAX_SCAN_DEPTH) return kinds.add("content too large or deep to scan");
    if (Array.isArray(node)) {
      for (const child of node) stack.push([child, depth + 1]);
    } else {
      for (const [k, child] of Object.entries(node)) {
        addKinds(kinds, k);
        stack.push([child, depth + 1]);
      }
    }
  }
  return kinds;
}

/** The scan result per flagged value entry, so `describeBinding` reuses it instead of scanning the value a second time. */
const SCANNED_KINDS = new WeakMap<object, Set<InvisibleKind>>();

/**
 * Identifiers and names go through the sanitiser; `values.*.value` is left exactly as the API returned it
 * (byte-identical, keys included): it is JSON data the agent sends back verbatim on update, and any stripping
 * corrupts it (emoji tag sequences, colliding keys). Because hosts may show structuredContent to the model, each
 * value that holds invisible/format characters is instead MARKED with `contains_invisible_chars: true` (see
 * `contains_invisible_chars`, set by `invisibleKinds`); the text channel spotlights values (`valueText`) and notes the flag.
 */
function cleanBinding(b: Binding): Binding {
  // Identifier fields are sanitised, so a variant_key holding stripped characters no longer matches the real one:
  // mark it, because sending it back would name a variant that does not exist.
  for (const v of b.values ?? []) {
    if (
      v.variant_key !== null &&
      truncateUntrusted(v.variant_key, Number.POSITIVE_INFINITY) !== v.variant_key
    ) {
      v.variant_key_altered = true;
    }
  }
  sanitizeUntrustedFields(b, BINDING_FIELDS);
  for (const v of b.values ?? []) {
    const kinds = invisibleKinds(v.value);
    if (kinds.size > 0) {
      v.contains_invisible_chars = true;
      SCANNED_KINDS.set(v, kinds);
    }
  }
  return b;
}

/** At most this many variant values are written out per binding (an experiment has at most 10 variants; this bounds a hostile response). */
const MAX_RENDERED_VALUES = 20;

function describeBinding(b: Binding): string {
  const values = b.values ?? [];
  const shown = values.slice(0, MAX_RENDERED_VALUES);
  const detail = shown
    .map(
      (v) =>
        `\n     ${wrapUntrusted(v.variant_key)} (variant ${wrapUntrusted(v.variant_id)}) = ${valueText(v.value)}`,
    )
    .join("");
  const more =
    values.length > shown.length
      ? `\n     (showing ${shown.length} of ${values.length} variant values; all of them are in structuredContent)`
      : "";
  const flaggedValues = values.filter((v) => v.contains_invisible_chars);
  const kinds = new Set<InvisibleKind>();
  for (const v of flaggedValues.slice(0, MAX_RENDERED_VALUES))
    for (const k of SCANNED_KINDS.get(v) ?? invisibleKinds(v.value)) kinds.add(k);
  const flagged = flaggedValues.length;
  const note = flagged
    ? `\n     ⚠ ${flagged} value${flagged === 1 ? " contains" : "s contain"} invisible characters or a sentinel marker (found: ${[...kinds].join(", ")}; this text may drop or keep them; the exact characters are in structuredContent, flagged contains_invisible_chars).`
    : "";
  const altered = values.filter((v) => v.variant_key_altered).length;
  const keyNote = altered
    ? `\n     ⚠ ${altered} variant_key${altered === 1 ? " was" : "s were"} altered for display (flagged variant_key_altered); do not send ${altered === 1 ? "it" : "them"} back (it is refused). The real key cannot be recovered through this MCP (experiment_get strips the same characters); read it in the Sheepit dashboard or the API.`
    : "";
  return `${wrapUntrusted(b.flag_key)} (flag ${b.flag_id}) — precedence ${b.precedence}, ${values.length} variant value${values.length === 1 ? "" : "s"}${detail}${more}${note}${keyNote}`;
}

export function buildExperimentFlagTools(api: ApiClient): Tool[] {
  return [
    defineTool({
      name: "experiment_flag_list",
      title: "List an experiment's flag bindings",
      description:
        "List the flags bound to an experiment and the value each variant serves for each flag. The API returns up to 500 bindings; this shows at most 50 " +
        "(`total` = bindings matched, `truncated` in structuredContent). Pass `flag_key` to reach one binding when there are more than 50. " +
        "A value that holds invisible characters or a sentinel marker is marked `contains_invisible_chars: true` (left unchanged). " +
        COPY_FROM_STRUCTURED +
        "Requires a secret API key with viewer role. Use experiment_flag_bind to attach a flag.",
      inputSchema: z.object({
        id: experimentId,
        flag_key: z
          .string()
          .min(1)
          .max(128)
          .optional()
          .describe("Only the binding for this flag key."),
      }),
      async handler({ id, flag_key }) {
        const res = await api.get<{ data: unknown }>(`/v1/experiments/${id}/flags`);
        const parsed = z.array(bindingSchema).safeParse(res.data);
        if (!parsed.success) return badResponse("list", parsed.error);
        const all: Binding[] = parsed.data;
        const searched = all.length;
        const windowCapped = searched >= API_LIST_WINDOW;
        const matched = flag_key === undefined ? all : all.filter((b) => b.flag_key === flag_key);
        const total = matched.length;
        const shown = matched.slice(0, MAX_LISTED_BINDINGS);
        shown.forEach(cleanBinding);
        const searchedNote = windowCapped
          ? ` (only the first ${API_LIST_WINDOW} bindings the API returns were searched)`
          : "";
        const lines =
          total === 0
            ? flag_key === undefined
              ? "No flags bound."
              : `No binding for that flag key among the ${searched} listed${searchedNote}.`
            : shown.map((b) => ` • ${describeBinding(b)}`).join("\n");
        const filtered =
          flag_key === undefined
            ? `${total}${windowCapped ? "+" : ""} binding${total === 1 ? "" : "s"}${windowCapped ? ` (the API returns at most ${API_LIST_WINDOW} per experiment, so this is the first ${API_LIST_WINDOW}, not necessarily all)` : ""}`
            : `${total} of ${searched} listed bindings match flag_key=${wrapUntrusted(flag_key, 128)}${searchedNote}`;
        const header =
          total > shown.length
            ? `Showing ${shown.length} of ${filtered} (the rest are not listed; pass flag_key to reach one):`
            : `${filtered}:`;
        return {
          content: [{ type: "text", text: `${header}\n${lines}` }],
          structuredContent: {
            bindings: shown,
            total,
            truncated: total > shown.length,
            window_capped: windowCapped,
          },
        };
      },
    }),

    defineTool({
      name: "experiment_flag_bind",
      title: "Bind a flag to an experiment",
      description:
        "Bind a flag to an experiment so each variant serves its own value for that flag: this is how variant payloads are attached. " +
        "It changes what devices are served on /v1/config (the config version is bumped and caches invalidated). " +
        COVERAGE +
        PRECEDENCE +
        INVISIBLE_NOTE +
        NOT_ATOMIC +
        "409 EXPERIMENT_FLAG_ALREADY_BOUND if already bound (use experiment_flag_update). " +
        "Not idempotent: repeating a successful call returns 409. Requires a secret API key with editor role.",
      inputSchema: bindExperimentFlagSchema.extend({ id: experimentId }),
      async handler(input) {
        const { id, ...body } = input;
        const res = await api.post<{ data: unknown }>(`/v1/experiments/${id}/flags`, body);
        const parsed = parseBinding(res.data);
        if ("error" in parsed) return badResponse("bind", parsed.error);
        const binding = cleanBinding(parsed.binding);
        return {
          content: [{ type: "text", text: `✓ Bound ${describeBinding(binding)}.` }],
          structuredContent: { binding },
        };
      },
    }),

    defineTool({
      name: "experiment_flag_update",
      title: "Change an experiment flag binding's values or precedence",
      description:
        "Replace the per-variant values and/or the claim precedence of an existing experiment-flag binding (PATCH; send at least one). " +
        "Live: devices are re-served on /v1/config after the cache refresh. " +
        COVERAGE +
        PRECEDENCE_UPDATE +
        COPY_FROM_STRUCTURED +
        INVISIBLE_NOTE +
        NOT_ATOMIC +
        "404 if the experiment or binding does not exist. Requires a secret API key with editor role.",
      inputSchema: updateExperimentFlagBodySchema
        .extend({ id: experimentId, flag_id: flagId })
        .refine((v) => v.precedence !== undefined || v.values !== undefined, {
          message: "send `precedence` and/or `values`",
        }),
      async handler(input) {
        const { id, flag_id, ...body } = input;
        const res = await api.patch<{ data: unknown }>(
          `/v1/experiments/${id}/flags/${flag_id}`,
          body,
        );
        const parsed = parseBinding(res.data);
        if ("error" in parsed) return badResponse("update", parsed.error);
        const binding = cleanBinding(parsed.binding);
        return {
          content: [{ type: "text", text: `✓ Updated ${describeBinding(binding)}.` }],
          structuredContent: { binding },
        };
      },
    }),

    defineTool({
      name: "experiment_flag_unbind",
      title: "Unbind a flag from an experiment (destructive)",
      description:
        "DESTRUCTIVE: remove a flag's binding from an experiment. The experiment stops deciding that flag and devices fall through to the rollout / default on the next config refresh. " +
        "To restore it, bind again with experiment_flag_bind (the values are not kept). Requires a secret API key with editor role.",
      inputSchema: z.object({ id: experimentId, flag_id: flagId }),
      async handler({ id, flag_id }) {
        await api.delete(`/v1/experiments/${id}/flags/${flag_id}`);
        return {
          content: [{ type: "text", text: `Unbound flag ${flag_id} from experiment ${id}.` }],
          structuredContent: { experiment_id: id, flag_id, unbound: true },
        };
      },
    }),
  ];
}
