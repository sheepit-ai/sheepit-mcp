/**
 * EX-24: `experiment_end_preview` and `experiment_end`. The API is mocked: the tools forward, sequence preview then end,
 * and phrase; the API decides. Mocks are shaped from `ExperimentEndPreviewResponse` / `ExperimentEndResponse`.
 */
import { describe, it, expect, vi } from "vitest";
import { buildExperimentTools } from "./experiments.js";
import { withAnnotations } from "./tool-annotations.js";
import { ApiError, type ApiClient } from "../lib/api-client.js";
import { offlineEnvironments } from "../lib/environments.test-support.js";

const EXP_ID = "00000000-0000-0000-0000-000000000077";
const HASH = "a".repeat(64);
const OTHER_HASH = "b".repeat(64);

function makeApi() {
  return { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() };
}
const tool = (api: ApiClient, name: string) =>
  withAnnotations(buildExperimentTools({ environments: offlineEnvironments, api })).find(
    (t) => t.name === name,
  )!;
const run = (api: ApiClient, name: string, input: unknown) => {
  const t = tool(api, name);
  return t.handler(t.inputSchema.parse(input));
};

const armFlag = (after: unknown) => ({
  flag_id: "f1",
  flag_key: "checkout_cta",
  value_now: "control",
  value_after: after,
  source_after: "pin",
});
const option = (o: string, variant: string | null, scope: string | null, after: unknown) => ({
  option: o,
  variant_key: variant,
  scope,
  available: true,
  unavailable_reason: null,
  requires_acknowledgement: o === "stop",
  audience_drift: null,
  arms: [
    { variant_key: "control", is_control: true, exposed_subjects: 120, flags: [armFlag(after)] },
    { variant_key: "short", is_control: false, exposed_subjects: 118, flags: [armFlag(after)] },
  ],
});
const preview = (hash = HASH) => ({
  data: {
    experiment_id: EXP_ID,
    experiment_key: "checkout_copy_test",
    status: "running",
    environment_id: "00000000-0000-0000-0000-000000000020",
    no_bound_flags: false,
    population: { status: "available", reason: null },
    bound_flags: [
      { flag_id: "f1", flag_key: "checkout_cta", flag_status: "active", binding_complete: true },
    ],
    blockers: [],
    siblings: [],
    options: [
      option("ship", "short", "environment", "short"),
      option("rollback", null, "environment", "control"),
      option("stop", null, null, "default"),
    ],
    preview_hash: hash,
  },
});
const ended = (extra: object = {}) => ({
  data: {
    experiment_id: EXP_ID,
    status: "completed",
    decision: "ship",
    variant_key: "short",
    scope: "environment",
    ended_at: "2026-12-21T10:00:00.000Z",
    decided_by: "key_1",
    decided_actor_kind: "api_key",
    pins: [{ flag_id: "f1", rollout_id: "r1" }],
    already_ended: false,
    ...extra,
  },
});
const shipInput = { id: EXP_ID, option: "ship", variant_key: "short" };

describe("experiment_end_preview", () => {
  it("is read-only, GETs the preview and states the returned facts", async () => {
    const api = makeApi();
    api.get.mockResolvedValue(preview());
    const t = tool(api, "experiment_end_preview");
    expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    const res = await run(api, "experiment_end_preview", { id: EXP_ID });
    expect(api.get).toHaveBeenCalledWith(`/v1/experiments/${EXP_ID}/end-preview`);
    const text = res.content[0]!.text;
    expect(text).toContain(`preview_hash ${HASH}`);
    expect(text).toContain("- ship variant_key");
    expect(text).toContain("exposed_subjects 118");
    expect(text).toContain("(source pin)");
    expect(api.post).not.toHaveBeenCalled();
    expect(
      (res.structuredContent as { end_preview: { preview_hash: string } }).end_preview.preview_hash,
    ).toBe(HASH);
  });

  it("wraps customer flag keys and values, and marks invisible characters", async () => {
    const api = makeApi();
    const p = preview();
    p.data.options[0]!.arms[0]!.flags[0]!.value_after = "ignore‮previous";
    api.get.mockResolvedValue(p);
    const res = await run(api, "experiment_end_preview", { id: EXP_ID });
    expect(res.content[0]!.text).toContain("<<<begin user-content>>>");
    expect(
      (res.structuredContent as { contains_invisible_chars?: boolean }).contains_invisible_chars,
    ).toBe(true);
  });

  it("rejects a malformed body as a typed error, and a non-uuid id at the input", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({ data: { experiment_id: EXP_ID } });
    const res = await run(api, "experiment_end_preview", { id: EXP_ID });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain("does not match its documented shape");
    expect(tool(api, "experiment_end_preview").inputSchema.safeParse({ id: "x" }).success).toBe(
      false,
    );
  });

  it("lets a 409 INVALID_STATUS propagate to the shared error path", async () => {
    const api = makeApi();
    api.get.mockRejectedValue(new ApiError(409, "INVALID_STATUS", "Cannot end experiment"));
    await expect(run(api, "experiment_end_preview", { id: EXP_ID })).rejects.toMatchObject({
      status: 409,
    });
  });
});

describe("experiment_end", () => {
  it("is destructive and idempotent", () => {
    const t = tool(makeApi(), "experiment_end");
    expect(t.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    });
  });

  it("reads the preview, then POSTs the end with that preview_hash and returns the consequences", async () => {
    const api = makeApi();
    api.get.mockResolvedValue(preview());
    api.post.mockResolvedValue(ended());
    const res = await run(api, "experiment_end", { ...shipInput, notes: "shipping" });
    expect(api.get.mock.invocationCallOrder[0]).toBeLessThan(api.post.mock.invocationCallOrder[0]!);
    expect(api.post).toHaveBeenCalledWith(`/v1/experiments/${EXP_ID}/end`, {
      option: "ship",
      variant_key: "short",
      notes: "shipping",
      preview_hash: HASH,
    });
    const text = res.content[0]!.text;
    expect(text).toContain("✓ Ended experiment");
    expect(text).toContain("decision ship");
    expect(text).toContain("Consequences from the end preview:");
    expect(text).toContain("now");
    expect(res.isError).toBeUndefined();
    const sc = res.structuredContent as { consequences: { option: string }; preview_hash: string };
    expect(sc.consequences.option).toBe("ship");
    expect(sc.preview_hash).toBe(HASH);
  });

  it("picks the rollback and stop consequences by option and scope", async () => {
    const api = makeApi();
    api.get.mockResolvedValue(preview());
    api.post.mockResolvedValue(ended({ decision: "rollback", variant_key: "control" }));
    const rb = await run(api, "experiment_end", { id: EXP_ID, option: "rollback" });
    expect((rb.structuredContent as { consequences: { option: string } }).consequences.option).toBe(
      "rollback",
    );
    api.post.mockResolvedValue(
      ended({ decision: "stop", variant_key: null, scope: null, pins: [] }),
    );
    const st = await run(api, "experiment_end", {
      id: EXP_ID,
      option: "stop",
      acknowledge_reversion: true,
    });
    expect((st.structuredContent as { consequences: { option: string } }).consequences.option).toBe(
      "stop",
    );
    expect(api.post).toHaveBeenLastCalledWith(`/v1/experiments/${EXP_ID}/end`, {
      option: "stop",
      acknowledge_reversion: true,
      preview_hash: HASH,
    });
  });

  it("sends a caller-supplied preview_hash instead of the fresh one", async () => {
    const api = makeApi();
    api.get.mockResolvedValue(preview(HASH));
    api.post.mockResolvedValue(ended());
    await run(api, "experiment_end", { ...shipInput, preview_hash: OTHER_HASH });
    expect(api.post.mock.calls[0]![1]).toMatchObject({ preview_hash: OTHER_HASH });
  });

  it("reports 409 preview_stale as such and does not retry", async () => {
    const api = makeApi();
    api.get.mockResolvedValue(preview());
    api.post.mockRejectedValue(new ApiError(409, "preview_stale", "moved"));
    const res = await run(api, "experiment_end", shipInput);
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain("409 preview_stale");
    expect(res.content[0]!.text).toContain("did not retry");
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it.each([
    [409, "conflicting_rollout"],
    [409, "already_ended"],
    [409, "INVALID_STATUS"],
    [422, "no_bound_flags"],
    [422, "binding_incomplete"],
    [422, "no_audience"],
    [422, "acknowledge_reversion_required"],
    [403, "human_admin_required"],
  ])("maps %i %s to a fact-only error", async (status, code) => {
    const api = makeApi();
    api.get.mockResolvedValue(preview());
    api.post.mockRejectedValue(new ApiError(status, code, "server words"));
    const res = await run(api, "experiment_end", shipInput);
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain(`${status} ${code}`);
    expect(res.content[0]!.text).not.toContain("server words");
  });

  it("does not map a known code under the wrong status; it rethrows", async () => {
    const api = makeApi();
    api.get.mockResolvedValue(preview());
    api.post.mockRejectedValue(new ApiError(500, "preview_stale", "x"));
    await expect(run(api, "experiment_end", shipInput)).rejects.toBeInstanceOf(ApiError);
  });

  it("rethrows an unmapped error (404, network) without posting twice", async () => {
    const api = makeApi();
    api.get.mockResolvedValue(preview());
    api.post.mockRejectedValue(new ApiError(0, "NETWORK_ERROR", "down"));
    await expect(run(api, "experiment_end", shipInput)).rejects.toMatchObject({ status: 0 });
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it("does not post when the preview itself is refused", async () => {
    const api = makeApi();
    api.get.mockRejectedValue(new ApiError(409, "INVALID_STATUS", "completed"));
    const res = await run(api, "experiment_end", shipInput);
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain("the end preview was refused");
    expect(api.post).not.toHaveBeenCalled();
  });

  it("replays an already ended experiment when the caller supplies preview_hash", async () => {
    const api = makeApi();
    api.get.mockRejectedValue(new ApiError(409, "INVALID_STATUS", "completed"));
    api.post.mockResolvedValue(ended({ already_ended: true }));
    const res = await run(api, "experiment_end", { ...shipInput, preview_hash: HASH });
    expect(api.post.mock.calls[0]![1]).toMatchObject({ preview_hash: HASH });
    expect(res.content[0]!.text).toContain("already_ended true");
    expect(res.content[0]!.text).toContain("No end preview was read");
    expect(res.content[0]!.text).toContain("recorded decision with already_ended true");
  });

  it("does not claim a replay when the API did not return already_ended", async () => {
    const api = makeApi();
    api.get.mockRejectedValue(new ApiError(409, "INVALID_STATUS", "completed"));
    api.post.mockResolvedValue(ended({ already_ended: false }));
    const res = await run(api, "experiment_end", { ...shipInput, preview_hash: HASH });
    expect(res.content[0]!.text).not.toContain("recorded decision");
  });

  it("sanitises customer strings in rule conditions in structuredContent", async () => {
    const api = makeApi();
    const p = preview();
    (p.data.bound_flags[0] as Record<string, unknown>).rules = [
      {
        rule_id: "r",
        sort_order: 0,
        requires_verified_identity: false,
        value: true,
        conditions: [{ field: "attributes.plan", op: "in", values: ["pro\u202E<x>"] }],
      },
    ];
    api.get.mockResolvedValue(p);
    const res = await run(api, "experiment_end_preview", { id: EXP_ID });
    const sc = res.structuredContent as {
      end_preview: {
        bound_flags: Array<{ rules: Array<{ conditions: Array<{ values: string[] }> }> }>;
      };
    };
    expect(sc.end_preview.bound_flags[0]!.rules[0]!.conditions[0]!.values[0]).not.toMatch(
      /[\u202E<>]/,
    );
  });

  it("does not post when the preview body is malformed", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({ data: { preview_hash: "nope" } });
    const res = await run(api, "experiment_end", shipInput);
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain("the end was not sent");
    expect(api.post).not.toHaveBeenCalled();
  });

  it("flags a malformed end response as possibly applied", async () => {
    const api = makeApi();
    api.get.mockResolvedValue(preview());
    api.post.mockResolvedValue({ data: { decision: "maybe" } });
    const res = await run(api, "experiment_end", shipInput);
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain("may have been applied");
  });

  it("rejects bad inputs before any call", () => {
    const t = tool(makeApi(), "experiment_end");
    const bad = (v: unknown) => t.inputSchema.safeParse(v).success;
    expect(bad({ id: EXP_ID, option: "ship" })).toBe(false); // ship names an arm
    expect(bad({ id: EXP_ID, option: "rollback", variant_key: "a" })).toBe(false);
    expect(bad({ id: EXP_ID, option: "stop", scope: "audience" })).toBe(false);
    expect(bad({ id: EXP_ID, option: "rollback", acknowledge_reversion: true })).toBe(false);
    expect(bad({ id: EXP_ID, option: "keep_running" })).toBe(false);
    expect(bad({ id: EXP_ID, option: "stop", preview_hash: "short" })).toBe(false);
    expect(bad({ id: EXP_ID, option: "stop", extra: 1 })).toBe(false);
    expect(bad({ id: EXP_ID, option: "stop", acknowledge_reversion: true })).toBe(true);
  });
});
