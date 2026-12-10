/**
 * Guard: every tool-call example served by `sheepit_help` /
 * `sheepit_quickstart` (en + es) validates against that tool's REAL
 * `inputSchema`, taken from the same registry `src/index.ts` serves.
 *
 * Convention the content follows (and this test enforces): a tool call is a
 * fenced ```json block whose preceding non-blank line ends in
 * `` `<tool_name>`: ``. Outside fences, a tool name followed by an object
 * literal (`{ key: value }`) fails — nothing escapes extraction. Bare field
 * lists (`{ id, preview_token }`) are allowed: they name fields, they are not
 * an example. An agent that follows a recipe literally sends exactly what the
 * text shows, so a stale example is a failing tool call.
 */

import { describe, expect, it, vi } from "vitest";
import { HELP_BODY_EN, HELP_TOPICS, QUICKSTART_BODY_EN } from "./help-content-en.js";
import { HELP_BODY_ES, QUICKSTART_BODY_ES } from "./help-content-es.js";
import type { ApiClient } from "../lib/api-client.js";
import type { Tool } from "./define.js";
import { buildCampaignTools } from "./campaigns.js";
import { buildDashboardTools } from "./dashboards.js";
import { buildEventCatalogTools } from "./event-catalog.js";
import { buildExperimentTools } from "./experiments.js";
import { buildFeedbackTools } from "./feedback.js";
import { buildFlagTools } from "./flags.js";
import { buildGroupTools } from "./groups.js";
import { buildHelpTools } from "./help.js";
import { buildEnvironmentTools } from "./environments.js";
import { buildReleaseTools } from "./releases.js";
import { buildRuleTools } from "./rules.js";
import {
  DASHBOARD_TEMPLATE_BLUEPRINTS,
  findTemplateBlueprint,
  type DashboardTemplateWidget,
} from "../vendor/dashboard-templates.js";
import { offlineEnvironments } from "../lib/environments.test-support.js";

const api: ApiClient = { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() };
const REGISTRY: ReadonlyMap<string, Tool> = new Map(
  [
    ...buildHelpTools(),
    ...buildEnvironmentTools({ environments: offlineEnvironments }),
    ...buildEventCatalogTools({ api }),
    ...buildGroupTools({ api }),
    ...buildCampaignTools({ environments: offlineEnvironments, api }),
    ...buildDashboardTools({ environments: offlineEnvironments, api }),
    ...buildReleaseTools({ environments: offlineEnvironments, api }),
    ...buildFlagTools({ api, environments: offlineEnvironments }),
    ...buildRuleTools({ environments: offlineEnvironments, api }),
    ...buildExperimentTools({ environments: offlineEnvironments, api }),
    ...buildFeedbackTools({ api, mcpVersion: "0.0.0-test" }),
  ].map((t) => [t.name, t]),
);

const DASHBOARD_ID = "00000000-0000-0000-0000-000000000000";

/** Navigation references (`sheepit_help { topic: "x" }`) stay inline; their topic is checked separately. */
const INLINE_ALLOWED = new Set(["sheepit_help", "sheepit_quickstart"]);

const BODIES = {
  en: { ...prefixKeys("help", HELP_BODY_EN), ...prefixKeys("quickstart", QUICKSTART_BODY_EN) },
  es: { ...prefixKeys("help", HELP_BODY_ES), ...prefixKeys("quickstart", QUICKSTART_BODY_ES) },
} as const;

function prefixKeys(prefix: string, bodies: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(bodies).map(([k, v]) => [`${prefix}.${k}`, v]));
}

const FENCE = /```json\n([\s\S]*?)\n```/g;

interface Example {
  where: string;
  tool: string | null;
  raw: string;
}

function examples(bodies: Record<string, string>): Example[] {
  const out: Example[] = [];
  for (const [where, body] of Object.entries(bodies)) {
    for (const m of body.matchAll(FENCE)) {
      const before = body.slice(0, m.index).trimEnd().split("\n").at(-1) ?? "";
      const label = before.match(/`([a-z_]+)`:$/);
      out.push({ where, tool: label ? label[1]! : null, raw: m[1]! });
    }
  }
  return out;
}

/**
 * `"<…>"` placeholders are left for the agent to fill. In an id-typed field
 * (`id` / `*_id`) the schema wants a UUID, so stand one in; everywhere else
 * the placeholder is a legal string and validates as written.
 */
function fillIdPlaceholders(value: unknown, key = ""): unknown {
  if (typeof value === "string") {
    return /^<[^>]+>$/.test(value) && /(^|_)id$/.test(key)
      ? "00000000-0000-0000-0000-000000000000"
      : value;
  }
  if (Array.isArray(value)) return value.map((v) => fillIdPlaceholders(v, key));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillIdPlaceholders(v, k)]));
  }
  return value;
}

/** Documented recipe (quickstart `create_dashboard` step 4): template widget → widget_create input. */
function templateWidgetToCreate(w: DashboardTemplateWidget, dashboardId: string) {
  const fallbackName = w.query.breakdownProperty
    ? `${w.query.event} by ${w.query.breakdownProperty}`
    : w.query.event;
  return {
    dashboard_id: dashboardId,
    type: w.query.kind,
    name: w.name || fallbackName,
    query: w.query,
    viz: w.viz,
    position: w.position,
  };
}

describe("help/quickstart tool-call examples", () => {
  for (const lang of ["en", "es"] as const) {
    const bodies = BODIES[lang];

    it(`${lang}: every JSON fence is labelled with a real tool`, () => {
      const bad = examples(bodies)
        .filter((e) => e.tool === null || !REGISTRY.has(e.tool))
        .map((e) => `${e.where}: label=${e.tool ?? "(none)"}`);
      expect(bad).toEqual([]);
    });

    it(`${lang}: every example validates against its tool's inputSchema`, () => {
      const all = examples(bodies);
      // insights_query examples + other calls (floor 23); a drop means an example regressed
      // out of the extractable form.
      expect(all.filter((e) => e.tool === "insights_query").length).toBeGreaterThanOrEqual(13);
      expect(all.length).toBeGreaterThanOrEqual(23);
      const failures = all.flatMap(({ where, tool, raw }) => {
        const schema = tool ? REGISTRY.get(tool)?.inputSchema : undefined;
        if (!schema) return [];
        const result = schema.safeParse(fillIdPlaceholders(JSON.parse(raw)));
        return result.success ? [] : [`${where} ${tool}: ${JSON.stringify(result.error.issues)}`];
      });
      expect(failures).toEqual([]);
    });

    it(`${lang}: dashboard_template_get examples name a template that exists`, () => {
      const ids = examples(bodies)
        .filter((e) => e.tool === "dashboard_template_get")
        .map((e) => (JSON.parse(e.raw) as { template_id: string }).template_id);
      expect(ids.length).toBeGreaterThan(0);
      for (const id of ids) expect(findTemplateBlueprint(id), id).toBeDefined();
    });

    it(`${lang}: no tool call is shown outside a JSON fence`, () => {
      const names = [...REGISTRY.keys()].join("|");
      const inline = new RegExp(`\\b(${names})\\b\`?:?\\s*\\{([^}]*)\\}`, "g");
      const hits: string[] = [];
      for (const [where, body] of Object.entries(bodies)) {
        const unfenced = body.replace(FENCE, "");
        for (const m of unfenced.matchAll(inline)) {
          const [, tool, inner] = m;
          if (!inner!.includes(":")) continue; // bare field list, not an example
          if (INLINE_ALLOWED.has(tool!)) {
            const topic = inner!.match(/topic:\s*"([a-z_]+)"/)?.[1];
            if (
              tool === "sheepit_help" &&
              topic &&
              !(HELP_TOPICS as readonly string[]).includes(topic)
            ) {
              hits.push(`${where}: unknown help topic "${topic}"`);
            }
            continue;
          }
          hits.push(`${where}: ${m[0].replace(/\s+/g, " ").slice(0, 80)}`);
        }
      }
      expect(hits).toEqual([]);
    });

    it(`${lang}: create_dashboard spells out how to turn a template widget into widget_create`, () => {
      const recipe = bodies["quickstart.create_dashboard"];
      expect(recipe).toContain("`query.kind`");
      expect(recipe).toContain('`name: ""`');
    });

    it(`${lang}: diagnose_a_regression Step 5 moves the Step 3 window forward`, () => {
      const recipe = bodies["quickstart.diagnose_a_regression"];
      const step5 = recipe.match(/## (?:Step|Paso) 5[^\n]*\n([\s\S]*?)\n## /)?.[1] ?? "";
      expect(step5).toContain("`fromIso`");
      expect(step5).toContain("`toIso`");
    });
  }

  it("the documented template→widget_create mapping validates for every template widget", () => {
    const schema = REGISTRY.get("widget_create")!.inputSchema;
    const failures = DASHBOARD_TEMPLATE_BLUEPRINTS.flatMap((tpl) =>
      tpl.widgets.flatMap((w, i) => {
        const result = schema.safeParse(templateWidgetToCreate(w, DASHBOARD_ID));
        return result.success ? [] : [`${tpl.id}#${i}: ${JSON.stringify(result.error.issues)}`];
      }),
    );
    expect(failures).toEqual([]);
  });

  it("copying a template widget verbatim is NOT a valid widget_create (why the recipe maps it)", () => {
    const friction = findTemplateBlueprint("friction")!;
    const verbatim = friction.widgets.map((w) => ({ dashboard_id: DASHBOARD_ID, ...w }));
    const schema = REGISTRY.get("widget_create")!.inputSchema;
    expect(verbatim.some((w) => !schema.safeParse(w).success)).toBe(true);
  });

  it("en and es carry the same examples per tool", () => {
    const tally = (bodies: Record<string, string>) =>
      examples(bodies)
        .map((e) => e.tool)
        .sort()
        .join(",");
    expect(tally(BODIES.es)).toBe(tally(BODIES.en));
  });
});
