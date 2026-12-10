import { describe, expect, it, vi } from "vitest";
import { ApiError, recoveryHint } from "../lib/api-client.js";
import { createEnvironmentResolver } from "../lib/environments.js";
import {
  DEV,
  ENVIRONMENTS,
  PRD,
  PROJECT,
  STG,
  directoryApi,
} from "../lib/environments.test-support.js";
import { buildCampaignTools } from "./campaigns.js";
import { buildDashboardTools } from "./dashboards.js";
import type { Tool } from "./define.js";
import { buildEnvironmentTools } from "./environments.js";
import { buildExperimentTools } from "./experiments.js";
import { buildReleaseTools } from "./releases.js";
import { buildRuleTools } from "./rules.js";

/**
 * 0.6-B done criteria: a fresh `sheepit login` session lists the environments, queries `dev` by
 * slug, and sees which environment it read. Before this, `insights_query` took a UUID no tool
 * returned, read Production silently, and answered a foreign id with "try an admin key".
 */

const FOREIGN = "55555555-5555-4555-8555-555555555555";

const DEV_RELEASE = "77777777-7777-4777-8777-777777777777";

function setup() {
  const { api, get } = directoryApi(ENVIRONMENTS, {
    "/v1/releases": { data: [], pagination: { cursor: null, has_more: false } },
    [`/v1/releases/${DEV_RELEASE}`]: {
      data: {
        id: DEV_RELEASE,
        version: "2.4.0",
        platform: "ios",
        channel: "beta",
        status: "active",
        environment_id: DEV,
      },
    },
    [`/v1/releases/${DEV_RELEASE}/health`]: new ApiError(
      403,
      "SCOPE_REQUIRED",
      "Select this release's authenticated project and environment.",
    ),
  });
  const environments = createEnvironmentResolver(api);
  const deps = { api, environments };
  const tools: Tool[] = [
    ...buildEnvironmentTools({ environments }),
    ...buildDashboardTools(deps),
    ...buildReleaseTools(deps),
    ...buildRuleTools(deps),
    ...buildExperimentTools(deps),
    ...buildCampaignTools(deps),
  ];
  const tool = (name: string) => tools.find((t) => t.name === name)!;
  return { api, get, tool, post: api.post as ReturnType<typeof vi.fn> };
}

const text = (r: { content: Array<{ text: string }> }) => r.content[0]!.text;

function timeseries(value: number) {
  return {
    data: {
      kind: "timeseries",
      interval: "day",
      fromIso: "2026-10-14T00:00:00.000Z",
      toIso: "2026-10-21T00:00:00.000Z",
      series: [{ name: "signup", points: [{ bucketIso: "2026-10-14T00:00:00.000Z", value }] }],
    },
  };
}

const QUERY = {
  kind: "timeseries",
  event: "signup",
  interval: "day",
  range: { kind: "relative", last: "7d" },
};

describe("environment_list", () => {
  it("lists id, name and slug, and marks the key's environment", async () => {
    const { tool } = setup();
    const res = await tool("environment_list").handler({});
    expect(res.structuredContent).toEqual({
      project_id: PROJECT,
      default_environment_id: PRD,
      active_environment: { id: PRD, name: "Production", slug: "prd", source: "default" },
      environments: ENVIRONMENTS.map((e) => ({ ...e, is_key_default: e.id === PRD })),
    });
    expect(text(res)).toContain(
      "Calls that name no environment use <<<begin user-content>>>Production (prd)<<<end>>> (the key's default).",
    );
    expect(text(res)).toContain(`<<<begin user-content>>>Development (dev)<<<end>>> id=${DEV}`);
    expect(text(res)).toMatch(/\(prd\)<<<end>>> id=\S+ \[production\] ← this key's default/);
  });
});

describe("insights_query", () => {
  it("an empty result names the environment and window it read", async () => {
    const { tool, post } = setup();
    post.mockResolvedValue(timeseries(0));
    const res = await tool("insights_query").handler({ query: QUERY });
    expect(text(res)).toMatch(
      /^0 events in <<<begin user-content>>>Production \(prd\)<<<end>>>, 2026-10-14T00:00:00\.000Z → 2026-10-21T00:00:00\.000Z\./,
    );
    expect(text(res)).toContain("`environment_list`");
    expect(res.structuredContent).toMatchObject({
      environment: { id: PRD, name: "Production", slug: "prd" },
    });
    // No environment named: the API applies the key's own, as before.
    expect(post.mock.calls[0]![1]).toEqual({ query: QUERY });
  });

  it("queries `dev` by slug: sends its id, never the slug, and says it read dev", async () => {
    const { tool, post } = setup();
    post.mockResolvedValue(timeseries(3));
    const res = await tool("insights_query").handler({ environment: "dev", query: QUERY });
    expect(post).toHaveBeenCalledWith("/v1/insights/query", { query: QUERY, environment_id: DEV });
    expect(text(res)).toMatch(/^Read from <<<begin user-content>>>Development \(dev\)<<<end>>>, /);
    expect(res.structuredContent).toMatchObject({
      environment: { id: DEV, name: "Development", slug: "dev" },
    });
  });

  it("both forms, an unknown slug, or a foreign id never reach the API", async () => {
    const { tool, post } = setup();
    for (const input of [
      { environment: "dev", environment_id: DEV },
      { environment: "qa" },
      { environment_id: FOREIGN },
    ]) {
      const res = await tool("insights_query").handler({ ...input, query: QUERY });
      expect(res.isError).toBe(true);
      expect(text(res)).toContain("environment_list");
    }
    expect(post).not.toHaveBeenCalled();
  });
});

describe("the other environment-taking tools", () => {
  it("release_list: a slug filters, and no environment reads as all environments", async () => {
    const { tool, get } = setup();
    const all = await tool("release_list").handler({ limit: 25 });
    expect(text(all)).toContain("0 releases in all environments");
    expect(all.structuredContent).toMatchObject({ environment: null });

    const res = await tool("release_list").handler({ environment: "stg", limit: 25 });
    expect(get).toHaveBeenLastCalledWith("/v1/releases", { environment_id: STG, limit: 25 });
    expect(res.structuredContent).toMatchObject({ environment: { slug: "stg" } });
  });

  it("rule_create sends the slug's id; rule_update with environment_id null clears it", async () => {
    const { tool, get, api } = setup();
    const row = (environment_id: string | null) => ({
      data: {
        id: "00000000-0000-4000-8000-0000000000a1",
        name: "Testers",
        environment_id,
        conditions: [],
        enabled: true,
        requires_verified_identity: false,
        sort_order: 0,
        flags: [
          {
            flag_id: "00000000-0000-4000-8000-0000000000f1",
            flag_key: "alpha",
            flag_name: "Alpha",
            value_type: "boolean",
            value: true,
          },
        ],
        created_at: "2026-10-21T00:00:00.000Z",
        updated_at: "2026-10-21T00:00:00.000Z",
      },
    });
    (api.post as ReturnType<typeof vi.fn>).mockResolvedValue(row(STG));
    const created = await tool("rule_create").handler({
      name: "Testers",
      environment: "stg",
      flags: [{ flag_id: "00000000-0000-4000-8000-0000000000f1", value: true }],
    });
    const body = (api.post as ReturnType<typeof vi.fn>).mock.calls[0]![1] as Record<
      string,
      unknown
    >;
    expect(body.environment_id).toBe(STG);
    expect(body).not.toHaveProperty("environment");
    expect(text(created)).toContain("<<<begin user-content>>>Staging (stg)<<<end>>>");
    expect(created.structuredContent).toMatchObject({ environment: { id: STG } });

    (api.patch as ReturnType<typeof vi.fn>).mockResolvedValue(row(null));
    const updated = await tool("rule_update").handler({
      id: "00000000-0000-4000-8000-0000000000a1",
      environment_id: null,
    });
    expect((api.patch as ReturnType<typeof vi.fn>).mock.calls[0]![1]).toEqual({
      environment_id: null,
    });
    expect(updated.structuredContent).toMatchObject({ environment: null });
    expect(get).toHaveBeenCalled();
  });

  it("release_health 403 for a server key says so, instead of 'try an admin key'", async () => {
    // sdk-auditor on #1316: a Production key can list a dev release, then gets 403
    // SCOPE_REQUIRED on its health (a server key pinned to Production); no key or role reaches it.
    const { tool } = setup();
    const res = await tool("release_health").handler({
      release_id: DEV_RELEASE,
      environment: "dev",
      window_minutes: 60,
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("is in <<<begin user-content>>>Development (dev)<<<end>>>");
    expect(text(res)).toContain("only in <<<begin user-content>>>Production (prd)<<<end>>>");
    expect(text(res)).toContain("`release_list`");
    expect(text(res)).not.toMatch(/admin/);
    expect(res.structuredContent).toMatchObject({
      error: "OTHER_ENVIRONMENT",
      environment: { id: DEV, slug: "dev" },
    });
  });

  it("release_health 403 after an explicit differing environment tells the caller to retry without it", async () => {
    // A login key on a 0.6+ server is not gated by its own environment, so this 403 is the
    // caller's own `environment` (prd) differing from the release's (dev).
    const { tool } = setup();
    const res = await tool("release_health").handler({
      release_id: DEV_RELEASE,
      environment: "prd",
      window_minutes: 60,
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("Retry without `environment`");
    expect(text(res)).toContain("Development (dev)");
    expect(text(res)).not.toContain("server API key");
    expect(res.structuredContent).toMatchObject({ error: "OTHER_ENVIRONMENT" });
  });

  it("experiment_create requires an environment and accepts a slug", async () => {
    const { tool, api } = setup();
    const input = {
      key: "checkout_copy",
      name: "Checkout copy",
      flag_key: "checkout_copy",
      variants: [
        { key: "control", name: "Control", is_control: true, weight: 50 },
        { key: "b", name: "B", is_control: false, weight: 50 },
      ],
      metrics: [
        { name: "Purchases", event_name: "purchase", metric_type: "conversion", is_primary: true },
      ],
    };
    const missing = await tool("experiment_create").handler(input);
    expect(missing.isError).toBe(true);
    expect(text(missing)).toContain("Name an environment");
    expect(api.post).not.toHaveBeenCalled();

    (api.post as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: {
        id: "e1",
        key: "checkout_copy",
        name: "Checkout copy",
        environment_id: DEV,
        variants: [],
      },
    });
    const res = await tool("experiment_create").handler({ ...input, environment: "dev" });
    const body = (api.post as ReturnType<typeof vi.fn>).mock.calls[0]![1] as Record<
      string,
      unknown
    >;
    expect(body.environment_id).toBe(DEV);
    expect(body).not.toHaveProperty("environment");
    expect(text(res)).toContain("in <<<begin user-content>>>Development (dev)<<<end>>>");
  });

  it("campaign_create ties to a slug's environment, or to every environment", async () => {
    const { tool, api } = setup();
    (api.post as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { id: "c1", key: "fall_launch", name: "Fall launch" },
    });
    const res = await tool("campaign_create").handler({
      key: "fall_launch",
      name: "Fall launch",
      environment: "prd",
    });
    const body = (api.post as ReturnType<typeof vi.fn>).mock.calls[0]![1] as Record<
      string,
      unknown
    >;
    expect(body.environment_id).toBe(PRD);
    expect(body).not.toHaveProperty("environment");
    expect(res.structuredContent).toMatchObject({ environment: { slug: "prd" } });

    await tool("campaign_create").handler({ key: "fall_launch_2", name: "Fall launch 2" });
    const second = (api.post as ReturnType<typeof vi.fn>).mock.calls[1]![1] as Record<
      string,
      unknown
    >;
    expect(second).not.toHaveProperty("environment_id");
  });
});

describe("recovery hint for an environment of another project", () => {
  it("names environment_list, not an admin key, for the insights 403 and for INVALID_ENVIRONMENT", () => {
    const insights403 = recoveryHint(
      403,
      "FORBIDDEN",
      "The supplied environment_id does not belong to this project.",
    );
    expect(insights403).toContain("`environment_list`");
    expect(insights403).not.toMatch(/admin/);
    expect(recoveryHint(400, "INVALID_ENVIRONMENT", "Environment not found in project.")).toContain(
      "`environment_list`",
    );
    // An unrelated 403 keeps the role hint, and a 401 always keeps the re-login hint.
    expect(recoveryHint(403, "FORBIDDEN", "Insufficient role.")).toContain("admin");
    expect(recoveryHint(401, "UNAUTHORIZED", "does not belong to this project")).toContain(
      "sheepit login",
    );
  });
});
