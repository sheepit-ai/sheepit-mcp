import { describe, it, expect } from "vitest";
import { buildHelpTools } from "./help.js";
import { HELP_BODY_EN } from "./help-content-en.js";
import { HELP_BODY_ES } from "./help-content-es.js";
import { insightsQueryRequestSchema } from "../vendor/index.js";
import { insightsQuerySchema } from "../vendor/insights-query.js";

/**
 * Discovery tools must:
 *   - register exactly the two documented tools
 *   - return non-trivial text for every topic / recipe in EVERY supported
 *     language (no silent stubs, no English leaking into a Spanish reply)
 *   - reject unknown topics + recipes + languages at the schema layer
 */

describe("Help tool registry", () => {
  it("registers sheepit_help + sheepit_quickstart", () => {
    const names = buildHelpTools()
      .map((t) => t.name)
      .sort();
    expect(names).toEqual(["sheepit_help", "sheepit_quickstart"]);
  });

  it("every tool has a non-empty description", () => {
    for (const t of buildHelpTools()) {
      expect(t.description.length).toBeGreaterThan(40);
    }
  });

  it("every tool description mentions Spanish so the LLM knows to pass language=es", () => {
    for (const t of buildHelpTools()) {
      expect(t.description.toLowerCase()).toMatch(/spanish|español/);
    }
  });
});

describe("sheepit_help", () => {
  const tool = buildHelpTools().find((t) => t.name === "sheepit_help")!;

  it("returns the overview when no topic is supplied (default English)", async () => {
    const parsed = tool.inputSchema.safeParse({});
    expect(parsed.success).toBe(true);
    const res = await tool.handler({});
    expect(res.content[0].type).toBe("text");
    expect(res.content[0].text).toContain("Sheepit MCP");
    expect(res.content[0].text).toContain("sheepit_quickstart");
  });

  it("returns Spanish overview when language=es", async () => {
    const res = await tool.handler({ language: "es" });
    expect(res.content[0].text).toContain("Sheepit MCP");
    expect(res.content[0].text).toContain("qué puedes hacer");
    // Spanish-specific phrasing — won't match English content.
    expect(res.content[0].text).toMatch(/audiencia|campaña|previsualiza/);
  });

  it("returns topic-specific text for each known topic in BOTH languages", async () => {
    const overview = await tool.handler({});
    const topics = (overview.structuredContent as { available_topics: readonly string[] })
      .available_topics;
    expect(topics.length).toBeGreaterThanOrEqual(7);

    for (const topic of topics) {
      for (const language of ["en", "es"] as const) {
        const res = await tool.handler({ topic, language });
        const text = res.content[0].text;
        expect(text.length).toBeGreaterThan(200);
      }
    }
  });

  it("Spanish content differs from English content for every topic", async () => {
    const overview = await tool.handler({});
    const topics = (overview.structuredContent as { available_topics: readonly string[] })
      .available_topics;
    for (const topic of topics) {
      const en = await tool.handler({ topic, language: "en" });
      const es = await tool.handler({ topic, language: "es" });
      expect(es.content[0].text).not.toEqual(en.content[0].text);
    }
  });

  it("integration-coach topics ship — sdk_integration / event_conventions / flag_patterns / debugging_with_sheepit", async () => {
    const overview = await tool.handler({});
    const topics = (overview.structuredContent as { available_topics: readonly string[] })
      .available_topics;
    for (const required of [
      "sdk_integration",
      "event_conventions",
      "flag_patterns",
      "debugging_with_sheepit",
    ]) {
      expect(topics).toContain(required);
    }
  });

  it("debugging_with_sheepit lists every vendored query kind, in both languages", () => {
    const kinds = insightsQuerySchema.options.map((o) => o.shape.kind.value);
    for (const body of [HELP_BODY_EN.debugging_with_sheepit, HELP_BODY_ES.debugging_with_sheepit]) {
      const line = body.split("\n").find((l) => l.includes("Kinds:"))!;
      for (const kind of kinds) expect(line, kind).toContain(kind);
    }
  });

  it("insights help scopes gap-fill to timeseries and states numeric empty = null in both languages", () => {
    for (const body of [HELP_BODY_EN.insights, HELP_BODY_ES.insights]) {
      expect(body).not.toContain("p50–p99");
      expect(body).toContain("p50, p75, p90, p95, p99");
      expect(body).toContain("`numeric_property`");
      expect(body).toContain("`null`");
    }
    expect(HELP_BODY_EN.insights).toContain("Timeseries returns gap-filled buckets");
    expect(HELP_BODY_ES.insights).toContain("En timeseries los buckets vienen con gap-fill");
  });

  it("insights help names the compare kind: arms on base, refusal instead of an interval, lift only for experiment, in both languages", () => {
    for (const body of [HELP_BODY_EN.insights, HELP_BODY_ES.insights]) {
      expect(body).toContain("compare");
      expect(body).toContain("deltaSeries");
      expect(body).toContain("detectableAt");
      expect(body).toContain("observational");
    }
    expect(HELP_BODY_EN.insights).toContain('"lift" only for `experiment`');
    expect(HELP_BODY_ES.insights).toContain('"lift" solo con `experiment`');
    expect(HELP_BODY_EN.insights).toContain("an older API answers 400 for `compare`");
    expect(HELP_BODY_EN.insights).toContain("(non-override records disagree)");
    expect(HELP_BODY_EN.insights).toContain("no complete day");
    expect(HELP_BODY_ES.insights).toContain("sin ningún día completo");
    expect(HELP_BODY_ES.insights).toContain("una API más antigua responde 400 a `compare`");
  });

  it("insights help scopes aggregation to timeseries, states the timestamp breakdown refusal and the total-window clamp, in both languages", () => {
    expect(HELP_BODY_EN.insights).toContain("`query.aggregation` (timeseries only;");
    expect(HELP_BODY_ES.insights).toContain("`query.aggregation` (solo timeseries;");
    expect(HELP_BODY_EN.insights).toContain("A `timestamp`\n  breakdown is refused (400)");
    expect(HELP_BODY_EN.insights).toContain("`timeseries`, `numeric_property` and `ratio`");
    expect(HELP_BODY_ES.insights).toContain(
      "se rechaza (400) en `timeseries`, `numeric_property` y `ratio`",
    );
    expect(HELP_BODY_EN.insights).toContain(
      "the API ends the window at the last complete local day",
    );
    expect(HELP_BODY_ES.insights).toContain(
      "la API termina la ventana en el último día local completo",
    );
    // Since #1736 every stat over interval total is clamped; the help must not single out sum.
    expect(HELP_BODY_EN.insights).toContain("For any stat with interval 'total'");
    expect(HELP_BODY_ES.insights).toContain("Con cualquier stat e");
    expect(HELP_BODY_EN.insights).not.toContain("'sum' follows");
    expect(HELP_BODY_ES.insights).not.toContain("'sum' sigue");
  });

  it("rejects unknown topics at the schema layer", () => {
    const parsed = tool.inputSchema.safeParse({ topic: "campaigns_v2" });
    expect(parsed.success).toBe(false);
  });

  it("rejects unknown languages at the schema layer", () => {
    const parsed = tool.inputSchema.safeParse({ language: "fr" });
    expect(parsed.success).toBe(false);
  });

  it("structuredContent reports the language back so the LLM can verify routing", async () => {
    const en = await tool.handler({});
    expect((en.structuredContent as { language: string }).language).toBe("en");
    const es = await tool.handler({ language: "es" });
    expect((es.structuredContent as { language: string }).language).toBe("es");
  });
});

describe("sheepit_quickstart", () => {
  const tool = buildHelpTools().find((t) => t.name === "sheepit_quickstart")!;

  it("requires a recipe (no implicit default)", () => {
    const parsed = tool.inputSchema.safeParse({});
    expect(parsed.success).toBe(false);
  });

  it("returns recipe text for each known recipe in BOTH languages", async () => {
    const someRecipe = await tool.handler({ recipe: "measure_a_campaign" });
    const recipes = (someRecipe.structuredContent as { available_recipes: readonly string[] })
      .available_recipes;
    expect(recipes.length).toBeGreaterThanOrEqual(5);

    for (const recipe of recipes) {
      for (const language of ["en", "es"] as const) {
        const res = await tool.handler({ recipe, language });
        const text = res.content[0].text;
        expect(text.length).toBeGreaterThan(200);
        // Every recipe must reference at least one tool, command, or
        // canonical event name — otherwise it's not actually actionable.
        // Code identifiers stay byte-identical across translations, so
        // this regex catches BOTH languages.
        expect(text).toMatch(
          /(campaign_|dashboard_|widget_|insights_query|feedback_submit|event_catalog_canonical|useFlag|useTrack|signup_completed|sheepit )/,
        );
      }
    }
  });

  it("Spanish recipes preserve every code identifier byte-identical to English", async () => {
    // Translation contract: code identifiers (tool names, endpoint paths,
    // env vars, JSON snippets) are addressable contracts and must NOT be
    // translated. Prose may be localized freely. Spot-check on a recipe
    // that exercises many identifiers.
    const en = await tool.handler({ recipe: "measure_a_campaign" });
    const es = await tool.handler({ recipe: "measure_a_campaign", language: "es" });
    const enText = en.content[0].text;
    const esText = es.content[0].text;

    const sentinels = [
      "campaign_create",
      "campaign_results",
      "insights_query",
      "utm_campaign",
      "event_context.attribution.utm_campaign",
    ];
    for (const s of sentinels) {
      expect(enText).toContain(s);
      expect(esText).toContain(s);
    }
  });

  it("integration recipes ship — instrument_signup_funnel / add_first_flag / wire_release_health / diagnose_a_regression", async () => {
    const someRecipe = await tool.handler({ recipe: "measure_a_campaign" });
    const recipes = (someRecipe.structuredContent as { available_recipes: readonly string[] })
      .available_recipes;
    for (const required of [
      "instrument_signup_funnel",
      "add_first_flag",
      "wire_release_health",
      "diagnose_a_regression",
    ]) {
      expect(recipes).toContain(required);
    }
  });

  it("rejects unknown recipes", () => {
    const parsed = tool.inputSchema.safeParse({ recipe: "send_sms_campaign" });
    expect(parsed.success).toBe(false);
  });

  it("rejects unknown languages at the schema layer", () => {
    const parsed = tool.inputSchema.safeParse({
      recipe: "measure_a_campaign",
      language: "pt",
    });
    expect(parsed.success).toBe(false);
  });
});

/**
 * Schema drift gate: the `insights` topic in `help-content-en.ts` +
 * `help-content-es.ts` embeds a JSON example of `insights_query`'s wire
 * envelope. If the schema drifts (renamed field, removed enum value, new
 * required field), this test fails — surfaces doc drift in CI instead of
 * silently misleading an LLM caller.
 *
 * The example is extracted from the markdown by locating the first
 * fenced ```json block in each language's insights topic and running it
 * through `insightsQueryRequestSchema.safeParse`.
 */
function extractFirstJsonFence(markdown: string): string | null {
  const match = markdown.match(/```json\n([\s\S]*?)\n```/);
  return match ? match[1]! : null;
}

describe("insights help-content example matches insightsQueryRequestSchema", () => {
  for (const [lang, body] of [
    ["en", HELP_BODY_EN.insights],
    ["es", HELP_BODY_ES.insights],
  ] as const) {
    it(`${lang}: the documented JSON example parses against insightsQueryRequestSchema`, () => {
      const json = extractFirstJsonFence(body);
      expect(json, `no json fence found in ${lang} insights help`).not.toBeNull();
      const parsed = JSON.parse(json!);
      const result = insightsQueryRequestSchema.safeParse(parsed);
      if (!result.success) {
        // Surface the first issue verbatim — makes drift debuggable.
        throw new Error(
          `${lang} insights help example does not match insightsQueryRequestSchema:\n` +
            JSON.stringify(result.error.issues, null, 2),
        );
      }
    });
  }
});

/** A kind cannot be added to the vendored DSL without a line in the insights help, in both languages. */
describe("insights help names every vendored query kind", () => {
  const kinds = insightsQuerySchema.options.map((o) => o.shape.kind.value);
  for (const [lang, body] of [
    ["en", HELP_BODY_EN.insights],
    ["es", HELP_BODY_ES.insights],
  ] as const) {
    it(`${lang}: mentions ${kinds.join(", ")}`, () => {
      expect(kinds).toContain("numeric_property");
      for (const kind of kinds) expect(body, kind).toContain(kind);
    });
  }
});

/**
 * PR #1120 round 5 (sdk-auditor): `dataCoverageFromIso` gained the caller's
 * PLAN retention, and a query starting before it is refused as
 * `range_beyond_retention` — neither was documented, so an LLM read a 400 as a
 * transient failure (and retried) and read the floor as "no data can exist".
 * Both languages must say it, or a Spanish-speaking user gets the old story.
 */
describe("insights help documents plan retention in both languages", () => {
  for (const [lang, body] of [
    ["en", HELP_BODY_EN.insights],
    ["es", HELP_BODY_ES.insights],
  ] as const) {
    it(`${lang}: names range_beyond_retention, its 400, its details.reason, and the plan floor`, () => {
      expect(body).toContain("`range_beyond_retention` (400)");
      expect(body).toContain('error.details.reason: "range_beyond_retention"');
      expect(body).toMatch(/30 (on|en) Free\/Hobby\/Solo, 90 (on|en) Team/);
      expect(body).not.toContain("no data can exist");
    });
  }
});

describe("help body reaches structuredContent", () => {
  it("sheepit_help carries the same body in content text and structuredContent", async () => {
    const tool = buildHelpTools().find((t) => t.name === "sheepit_help")!;
    const res = await tool.handler({ topic: "overview", language: "es" });
    const sc = res.structuredContent as { body: string; topic: string };
    expect(sc.body).toBe(HELP_BODY_ES.overview);
    expect(sc.body).toBe(res.content[0].text);
    expect(sc.topic).toBe("overview");
  });

  it("sheepit_quickstart does too", async () => {
    const tool = buildHelpTools().find((t) => t.name === "sheepit_quickstart")!;
    const res = await tool.handler({ recipe: "measure_a_campaign" });
    expect((res.structuredContent as { body: string }).body).toBe(res.content[0].text);
    expect(res.content[0].text.length).toBeGreaterThan(40);
  });
});
