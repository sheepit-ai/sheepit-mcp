/** `dashboard_template_get` shows a template's `params` (names, kinds, defaults) in its text and structured content. */
import { describe, expect, it, vi } from "vitest";

vi.mock("../vendor/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../vendor/index.js")>();
  const withParams = {
    ...actual.DASHBOARD_TEMPLATE_BLUEPRINTS[0]!,
    id: "with-params",
    params: [
      { id: "KEY", label: "Experiment key", kind: "experiment_key" as const },
      {
        id: "PRIMARY",
        label: "Engagement event",
        kind: "event" as const,
        default: "$session_start",
      },
    ],
  };
  return {
    ...actual,
    findTemplateBlueprint: (id: string) =>
      id === "with-params" ? withParams : actual.findTemplateBlueprint(id),
  };
});

const { buildDashboardTools } = await import("./dashboards.js");
const { offlineEnvironments } = await import("../lib/environments.test-support.js");

const tool = buildDashboardTools({
  environments: offlineEnvironments,
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}).find((t) => t.name === "dashboard_template_get")!;

describe("dashboard_template_get with params", () => {
  it("lists each param, its kind and its default, and returns them structured", async () => {
    const res = await tool.handler({ template_id: "with-params" });
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain("$KEY = Experiment key [experiment_key]");
    expect(text).toContain("$PRIMARY = Engagement event [event] default $session_start");
    const sc = res.structuredContent as { template: { params: { id: string }[] } };
    expect(sc.template.params.map((p) => p.id)).toEqual(["KEY", "PRIMARY"]);
  });

  it("a template without params says nothing about them", async () => {
    const res = await tool.handler({ template_id: "friction" });
    expect((res.content[0] as { text: string }).text).not.toContain("Params");
  });
});
