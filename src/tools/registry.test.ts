/**
 * Whole-surface guards over every registered tool's `tools/list` schema.
 *
 * zod-to-json-schema's openApi3 target turns `.positive()` / `.negative()` into a BOOLEAN
 * `exclusiveMinimum` / `exclusiveMaximum` (OpenAPI 3.0 style). The Anthropic API requires a number
 * there and drops the whole tool from the client when it is a boolean, so one bad field removes a
 * tool entirely (dashboard_materialize did). Use `.min(n)` / `.max(n)` instead.
 */

import { describe, it, expect, vi } from "vitest";
import { zodToJsonSchema } from "zod-to-json-schema";
import { buildAllTools } from "./registry.js";
import { buildDiscoveryTools } from "./discovery.js";
import { buildUnconfigured } from "../lib/unconfigured.js";
import { CLASSIFIED_TOOL_NAMES } from "./tool-annotations.js";
import { TOOL_COUNT } from "../generated/build-meta.js";
import type { ApiClient } from "../lib/api-client.js";
import { offlineEnvironments } from "../lib/environments.test-support.js";

const api: ApiClient = { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() };
const tools = buildAllTools({
  api,
  environments: offlineEnvironments,
  profileName: undefined,
  mcpVersion: "0.0.0",
});
// search_tools / load_tool are advertised in lazy mode and have their own schemas.
const allSchemaTools = [...tools, ...buildDiscoveryTools({ registry: tools })];

/** Paths of every boolean `exclusiveMinimum` / `exclusiveMaximum` in a JSON schema. */
function booleanExclusiveBounds(node: unknown, path = "$"): string[] {
  if (Array.isArray(node))
    return node.flatMap((n, i) => booleanExclusiveBounds(n, `${path}[${i}]`));
  if (node === null || typeof node !== "object") return [];
  return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) =>
    (k === "exclusiveMinimum" || k === "exclusiveMaximum") && typeof v === "boolean"
      ? [`${path}.${k}`]
      : booleanExclusiveBounds(v, `${path}.${k}`),
  );
}

describe("tools/list schemas", () => {
  it("registers the experiment results + flag-binding tools", () => {
    const names = tools.map((t) => t.name);
    for (const n of [
      "experiment_results",
      "experiment_flag_list",
      "experiment_flag_bind",
      "experiment_flag_update",
      "experiment_flag_unbind",
    ]) {
      expect(names).toContain(n);
    }
  });

  it("the registry size equals the generated TOOL_COUNT (discovery tools excluded)", () => {
    expect(tools).toHaveLength(TOOL_COUNT);
  });

  it("the guard covers the discovery tools", () => {
    expect(allSchemaTools.map((t) => t.name)).toEqual(
      expect.arrayContaining(["search_tools", "load_tool"]),
    );
  });

  it("has unique tool names", () => {
    const names = tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("every tool has a title, explicit hints and a name of at most 64 chars (directory scan)", () => {
    const bad = allSchemaTools.flatMap((t) => {
      const a = t.annotations;
      const why: string[] = [];
      if (t.name.length > 64) why.push("name > 64 chars");
      if (!t.title.trim() || !a?.title?.trim()) why.push("missing title");
      if (typeof a?.readOnlyHint !== "boolean") why.push("readOnlyHint");
      if (typeof a?.openWorldHint !== "boolean") why.push("openWorldHint");
      // project_create deliberately omits destructiveHint (review S7, pinned in projects.test.ts).
      if (typeof a?.destructiveHint !== "boolean" && t.name !== "project_create")
        why.push("destructiveHint");
      if (typeof a?.idempotentHint !== "boolean") why.push("idempotentHint");
      if (a?.readOnlyHint === true && a.destructiveHint === true)
        why.push("read-only but destructive");
      return why.length ? [`${t.name}: ${why.join(", ")}`] : [];
    });
    expect(bad).toEqual([]);
  });

  it("the pre-login tools carry the same explicit hints", () => {
    const pre = buildUnconfigured().tools;
    expect(pre.map((t) => t.name)).toEqual(
      expect.arrayContaining(["sheepit_help", "sheepit_quickstart", "sheepit_connect"]),
    );
    const bad = pre.filter((t) => {
      const a = t.annotations;
      return (
        a?.readOnlyHint !== true ||
        a.destructiveHint !== false ||
        a.idempotentHint !== true ||
        a.openWorldHint !== false ||
        !a.title?.trim()
      );
    });
    expect(bad.map((t) => t.name)).toEqual([]);
  });

  it("every name in the annotation table is a real tool", () => {
    const real = new Set([...allSchemaTools, ...buildUnconfigured().tools].map((t) => t.name));
    expect(CLASSIFIED_TOOL_NAMES.filter((n) => !real.has(n))).toEqual([]);
  });

  it("no tool whose name says it writes is advertised read-only", () => {
    const writes =
      /_(create|update|delete|archive|kill|revive|bind|unbind|submit|use|materialize|add_member|remove_member)$/;
    const offenders = tools.filter((t) => writes.test(t.name) && t.annotations?.readOnlyHint);
    expect(offenders.map((t) => t.name)).toEqual([]);
  });

  it("no tool emits a boolean exclusiveMinimum / exclusiveMaximum", () => {
    const offenders = allSchemaTools.flatMap((t) =>
      booleanExclusiveBounds(zodToJsonSchema(t.inputSchema, { target: "openApi3" })).map(
        (p) => `${t.name}${p.slice(1)}`,
      ),
    );
    expect(offenders).toEqual([]);
  });

  it("the guard detects a `.positive()` field (it is not vacuous)", async () => {
    const { z } = await import("zod");
    const schema = zodToJsonSchema(z.object({ n: z.number().positive() }), { target: "openApi3" });
    expect(booleanExclusiveBounds(schema)).toHaveLength(1);
  });
});
