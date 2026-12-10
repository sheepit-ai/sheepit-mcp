import { afterEach, describe, expect, it, vi } from "vitest";
import { conflictExisting, safeErrorCode } from "./conflict-existing.js";
import { ApiError, createApiClient } from "./api-client.js";

const existing = [
  {
    experiment_id: "00000000-0000-0000-0000-000000000001",
    experiment_key: "exp_a",
    status: "running",
    precedence: 0,
  },
];

describe("conflictExisting", () => {
  it("renders existing[] on a 409 with wrapped keys", () => {
    const c = conflictExisting(409, { existing })!;
    expect(c.text).toContain("Conflicting experiments (1)");
    expect(c.text).toContain("<<<begin user-content>>>exp_a<<<end>>>");
    expect(c.existing).toEqual(existing);
    expect(c.truncated).toBe(false);
  });
  it("ignores other statuses and malformed shapes", () => {
    expect(conflictExisting(400, { existing })).toBeNull();
    expect(conflictExisting(409, { existing: "x" })).toBeNull();
    expect(conflictExisting(409, { existing: [{ experiment_id: 1 }] })).toBeNull();
    expect(conflictExisting(409, {})).toBeNull();
    expect(
      conflictExisting(409, { existing: [{ ...existing[0], experiment_id: "e1" }] }),
    ).toBeNull();
    expect(
      conflictExisting(409, Object.create({ existing }) as Record<string, unknown>),
    ).toBeNull();
  });
  it("caps at 20 and says so", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({
      ...existing[0],
      experiment_id: `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`,
    }));
    const c = conflictExisting(409, { existing: many })!;
    expect(c.existing).toHaveLength(20);
    expect(c.truncated).toBe(true);
    expect(c.text).toContain("and 5 more");
  });
});

describe("ApiError.extra", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("keeps detail the API nests inside `error` (existing[], flag_key)", async () => {
    const body = {
      error: { code: "EXPERIMENT_FLAG_PRECEDENCE_REQUIRED", message: "m", flag_key: "f", existing },
    };
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status: 409 }));
    const api = createApiClient({
      profileName: "t",
      apiKey: "lp_sec_test_00",
      apiUrl: "https://api.example.com",
      projectSlug: "t",
    });
    const err = await api.post("/x", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).extra).toMatchObject({ flag_key: "f", existing });
    expect((err as ApiError).extra).not.toHaveProperty("code");
  });

  it("a hostile __proto__ key in the error body does not reach the prototype or `existing`", async () => {
    const raw = `{"error":{"code":"X","message":"m","__proto__":{"existing":${JSON.stringify(existing)},"polluted":true}},"__proto__":{"polluted":true}}`;
    vi.stubGlobal("fetch", async () => new Response(raw, { status: 409 }));
    const api = createApiClient({
      profileName: "t",
      apiKey: "lp_sec_test_00",
      apiUrl: "https://api.example.com",
      projectSlug: "t",
    });
    const err = (await api.post("/x", {}).catch((e: unknown) => e)) as ApiError;
    expect(Object.getPrototypeOf(err.extra)).toBeNull();
    expect(Object.keys(err.extra)).toEqual([]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(conflictExisting(409, err.extra)).toBeNull();
  });
});

describe("safeErrorCode", () => {
  it("strips control, bidi and bracket characters, not just the length", () => {
    const out = safeErrorCode("CODE\u202E<<<end>>>\u0001\u200B");
    for (const bad of ["\u202E", "<", ">", "\u0001", "\u200B"]) expect(out).not.toContain(bad);
    expect(safeErrorCode("x".repeat(500)).length).toBeLessThanOrEqual(103);
    expect(safeErrorCode(undefined)).toBe("UNKNOWN");
    expect(safeErrorCode("")).toBe("UNKNOWN");
  });
});
