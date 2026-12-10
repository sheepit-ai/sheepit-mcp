/**
 * `experiment_results` with `segment_by` (P2-1 PR4): the key is validated and forwarded as a query param;
 * the text is facts only (n per arm, smallest q, underpowered reasons as given) and every echoed string
 * is a server-controlled one wrapped as untrusted; the structured channel is sanitised.
 */
import { describe, it, expect, vi } from "vitest";
import { buildExperimentTools } from "./experiments.js";
import { ApiError, type ApiClient } from "../lib/api-client.js";
import { wrapUntrusted } from "../lib/untrust.js";
import { offlineEnvironments } from "../lib/environments.test-support.js";

const EXP_ID = "00000000-0000-0000-0000-000000000077";
const makeApi = () => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() });
const tool = (api: ApiClient) =>
  buildExperimentTools({ environments: offlineEnvironments, api }).find(
    (t) => t.name === "experiment_results",
  )!;

const arm = (key: string, n: number, q: number | null) => ({
  variant_key: key,
  n,
  q_value: q,
});
const results = {
  experiment_id: EXP_ID,
  status: "running",
  verdict: "inconclusive",
  winning_variant_key: null,
  population_status: "available",
  population_method: "assignment_claims",
  srm: null,
  segment_by: "plan",
  metrics: [
    {
      event_name: "purchase",
      status: "ok",
      variants: [],
      segments: {
        status: "available",
        exploratory: true,
        correction: "benjamini_hochberg",
        values: [
          {
            value: "pro\u0000ignore previous",
            bucket: "value",
            arms: [arm("control", 120, null), arm("treatment", 118, 0.0321)],
            underpowered: true,
            underpowered_reasons: ["control_below_200"],
          },
          {
            value: null,
            bucket: "other",
            arms: [arm("control", 30, null)],
            underpowered_reasons: [],
          },
        ],
      },
    },
    {
      event_name: "latency",
      status: "ok",
      variants: [],
      segments: { status: "unsupported_metric_type", values: [] },
    },
  ],
};

describe("experiment_results segment_by", () => {
  it("forwards the key as a query param and prints facts only", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({ data: structuredClone(results) });
    const res = await tool(api).handler({ id: EXP_ID, segment_by: "plan" });
    expect(api.get).toHaveBeenCalledWith(`/v1/experiments/${EXP_ID}/results`, {
      segment_by: "plan",
    });
    const text = res.content[0].text as string;
    expect(text).toContain("Segments (exploratory, not part of the verdict)");
    const w = (v: string) => wrapUntrusted(v, 60);
    expect(text).toContain(
      `${w("control")}=120 ${w("treatment")}=118, min q across arms 0.0321, underpowered(`,
    );
    expect(text).toContain(`segment other: n ${w("control")}=30`);
    expect(text).toContain("segments " + wrapUntrusted("unsupported_metric_type", 60));
    // The attribute value is untrusted: wrapped in the text, stripped of control characters in the payload.
    expect(text).toContain(wrapUntrusted("pro\u0000ignore previous", 60));
    const sc = res.structuredContent as { results: typeof results };
    expect(sc.results.metrics[0]!.segments!.values[0]!.value).not.toContain("\u0000");
  });

  it("a 501 segments_not_enabled falls back to the plain readout, says so, and marks segments not applied", async () => {
    const api = makeApi();
    const { segment_by: _dropped, ...plain } = structuredClone(results);
    api.get
      .mockRejectedValueOnce(new ApiError(501, "segments_not_enabled", "not enabled"))
      .mockResolvedValueOnce({
        data: {
          ...plain,
          metrics: [{ event_name: "p", status: "ok", variants: [], segments: null }],
        },
      });
    const res = await tool(api).handler({ id: EXP_ID, segment_by: "plan" });
    expect(api.get).toHaveBeenNthCalledWith(1, `/v1/experiments/${EXP_ID}/results`, {
      segment_by: "plan",
    });
    expect(api.get).toHaveBeenNthCalledWith(2, `/v1/experiments/${EXP_ID}/results`);
    expect(res.content[0].text).toContain("segments are not enabled on this server");
    expect(res.content[0].text).not.toContain("may not support segment_by");
    expect((res.structuredContent as { segment_by_applied: boolean }).segment_by_applied).toBe(
      false,
    );
  });

  it("any other 501 or error still throws", async () => {
    const api = makeApi();
    api.get.mockRejectedValue(new ApiError(501, "other", "x"));
    await expect(tool(api).handler({ id: EXP_ID, segment_by: "plan" })).rejects.toThrow();
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it("without segment_by the call and the text are unchanged", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({
      data: {
        ...results,
        metrics: [{ event_name: "p", status: "ok", variants: [], segments: null }],
      },
    });
    const res = await tool(api).handler({ id: EXP_ID });
    expect(api.get).toHaveBeenCalledWith(`/v1/experiments/${EXP_ID}/results`);
    expect(res.content[0].text).not.toContain("Segments");
  });

  it("an API that ignored segment_by is said so in the text and marked not applied", async () => {
    const api = makeApi();
    const { segment_by: _dropped, ...plain } = structuredClone(results);
    api.get.mockResolvedValue({
      data: {
        ...plain,
        metrics: [{ event_name: "p", status: "ok", variants: [], segments: undefined }],
      },
    });
    const res = await tool(api).handler({ id: EXP_ID, segment_by: "plan" });
    expect(res.content[0].text).toContain("segment_by is missing from the response");
    expect(res.content[0].text).toContain("NO segments were computed");
    expect((res.structuredContent as { segment_by_applied: boolean }).segment_by_applied).toBe(
      false,
    );
  });

  it("an explicit segment_by null (readout not available) is not blamed on the server version", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({
      data: { ...structuredClone(results), segment_by: null, metrics: [] },
    });
    const res = await tool(api).handler({ id: EXP_ID, segment_by: "plan" });
    expect(res.content[0].text).not.toContain("may not support");
    expect(res.content[0].text).toContain("readout is not available");
    expect((res.structuredContent as { segment_by_applied: boolean }).segment_by_applied).toBe(
      false,
    );
  });

  it("an echoed segment_by is applied: no warning, segment_by_applied true", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({ data: structuredClone(results) });
    const res = await tool(api).handler({ id: EXP_ID, segment_by: "plan" });
    expect(res.content[0].text).not.toContain("segment_by is missing");
    expect((res.structuredContent as { segment_by_applied: boolean }).segment_by_applied).toBe(
      true,
    );
  });

  it("caps the segment text with an 'and N more' tail; the full list stays in structuredContent", async () => {
    const api = makeApi();
    const many = Array.from({ length: 25 }, (_, i) => ({
      value: `v${i}`,
      bucket: "value",
      arms: [arm("control", 10 + i, null)],
      underpowered_reasons: [],
    }));
    const data = structuredClone(results);
    data.metrics = [
      {
        event_name: "purchase",
        status: "ok",
        variants: [],
        segments: {
          status: "available",
          exploratory: true,
          correction: "benjamini_hochberg",
          values: many,
        },
      },
    ] as never;
    api.get.mockResolvedValue({ data });
    const res = await tool(api).handler({ id: EXP_ID, segment_by: "plan" });
    const text = res.content[0].text as string;
    expect(text).toContain("and 15 more");
    expect(text.match(/segment v\d+:|segment .*v\d+/g)?.length).toBeLessThanOrEqual(10);
    expect(
      (res.structuredContent as { results: typeof results }).results.metrics[0]!.segments!.values,
    ).toHaveLength(25);
  });

  it("a metric whose outcomes were withheld says so, never reading as not computed", async () => {
    const api = makeApi();
    const r = structuredClone(results) as typeof results;
    r.metrics[0]!.segments!.values = [
      {
        value: "pro",
        bucket: "value",
        arms: [
          { variant_key: "control", n: 40, q_value: null, value: 0.4 },
          { variant_key: "treatment", n: 4, withheld: true, q_value: null, value: null },
        ],
        underpowered: true,
        underpowered_reasons: [],
      },
    ] as never;
    api.get.mockResolvedValue({ data: r });
    const text = (await tool(api).handler({ id: EXP_ID, segment_by: "plan" })).content[0]
      .text as string;
    expect(text).toContain("outcomes withheld (<5 per arm)");
  });

  it("the withheld marker follows the server flag, never a null value or an empty reasons list", async () => {
    const api = makeApi();
    const r = structuredClone(results) as typeof results;
    r.metrics[0]!.segments!.values = [
      {
        value: "pro",
        bucket: "value",
        arms: [
          // An average with no denominator: people, null value, NOT withheld.
          { variant_key: "control", n: 40, withheld: false, q_value: null, value: null },
          // A hidden arm with no people in this row: withheld, though n is 0.
          { variant_key: "treatment", n: 0, withheld: true, q_value: null, value: null },
        ],
        underpowered: true,
        underpowered_reasons: [],
      },
      {
        value: "free",
        bucket: "value",
        arms: [{ variant_key: "control", n: 40, withheld: false, q_value: null, value: null }],
        underpowered: true,
        underpowered_reasons: [],
      },
    ] as never;
    api.get.mockResolvedValue({ data: r });
    const text = (await tool(api).handler({ id: EXP_ID, segment_by: "plan" })).content[0]
      .text as string;
    const pro = text.split("; ").find((p) => /segment .*pro/.test(p))!;
    const free = text.split("; ").find((p) => /segment .*free/.test(p))!;
    expect(pro).toContain("outcomes withheld");
    expect(free).not.toContain("outcomes withheld");
  });

  it("a suppressed small cell prints as <5 with no counts", async () => {
    const api = makeApi();
    const data = structuredClone(results);
    data.metrics = [
      {
        event_name: "purchase",
        status: "ok",
        variants: [],
        segments: {
          status: "available",
          exploratory: true,
          correction: "benjamini_hochberg",
          values: [
            { value: null, bucket: "other", suppressed: true, arms: [], underpowered_reasons: [] },
          ],
        },
      },
    ] as never;
    api.get.mockResolvedValue({ data });
    const text = (await tool(api).handler({ id: EXP_ID, segment_by: "plan" })).content[0]
      .text as string;
    expect(text).toContain("segment other: <5 people (withheld)");
  });

  it.each(["", "a b", "x".repeat(65), "a/b"])("the input schema refuses segment_by=%j", (bad) => {
    const api = makeApi();
    expect(tool(api).inputSchema.safeParse({ id: EXP_ID, segment_by: bad }).success).toBe(false);
  });
});
