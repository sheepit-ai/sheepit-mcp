import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api-client.js";
import { createEnvironmentResolver } from "../lib/environments.js";
import { DEV, PRD, directoryApi } from "../lib/environments.test-support.js";
import { UNTRUSTED_REPLACEMENT_CHAR, UNTRUSTED_MARKERS } from "../lib/untrust.js";
import { buildUserServedTools } from "./user-served.js";

const USER = "user-42";
const PATH = `/v1/audience-users/${USER}`;

const step = (over: Record<string, unknown> = {}) => ({
  stage: "rule",
  id: null,
  matched: false,
  reason: null,
  bucket: null,
  current_pct: null,
  experiment_key: null,
  variant_key: null,
  ...over,
});
const flag = (over: Record<string, unknown> = {}) => ({
  value: false,
  source: "default",
  source_id: null,
  variant_key: null,
  stopped_by: null,
  steps: [step({ id: "r1", reason: "country" })],
  ...over,
});
const device = (over: Record<string, unknown> = {}) => ({
  device_id: "dev-1",
  platform: "ios",
  app_version: "2.3.0",
  last_seen_at: "2026-10-27T10:00:00.000Z",
  device_resolution: "resolved",
  identity_verified: true,
  flags: {
    new_checkout: flag({
      value: true,
      source: "rule",
      source_id: "r9",
      steps: [step({ id: "r9", matched: true })],
    }),
    dark_mode: flag(),
  },
  experiments: {},
  groups_unavailable: false,
  ...over,
});
const evaluation = (over: Record<string, unknown> = {}) => ({
  data: {
    user_id: USER,
    environment: { id: PRD, slug: "prd" },
    config_version: "7",
    devices: [device()],
    devices_truncated: false,
    user_level: null,
    ...over,
  },
});
const deviceMeta = (over: Record<string, unknown> = {}) => ({
  device_id: "dev-1",
  platform: "ios",
  app_version: "2.3.0",
  build_number: "88",
  os_name: "iOS",
  os_version: "26.1",
  device_model: "iPhone17,1",
  locale: "en-US",
  country: "US",
  first_seen_at: "2026-10-01T00:00:00.000Z",
  last_seen_at: "2026-10-27T10:00:00.000Z",
  identity_verified: true,
  ...over,
});
const devices = (list: unknown[] = [deviceMeta()]) => ({
  data: {
    user_id: USER,
    environments: [
      { environment_id: PRD, environment_slug: "prd", devices: list, has_more: false },
    ],
  },
});

function setup(routes: Record<string, unknown>, sticky?: string) {
  const { api, get } = directoryApi(undefined, routes);
  const environments = createEnvironmentResolver(
    api,
    sticky ? { sticky: async () => ({ kind: "set", slug: sticky }) } : {},
  );
  const tool = buildUserServedTools({ api, environments })[0]!;
  const call = (input: Record<string, unknown>) => tool.handler(tool.inputSchema.parse(input));
  const served = () => get.mock.calls.filter(([p]) => String(p).startsWith("/v1/audience-users"));
  return { tool, call, served };
}
const text = (r: { content: Array<{ text: string }> }) => r.content[0]!.text;

describe("user_flags_explain", () => {
  it("registers one tool that says it is read-only and unmetered, and the key requirement", () => {
    const { tool } = setup({});
    expect(tool.name).toBe("user_flags_explain");
    expect(tool.description).toMatch(/no exposures, no flag metering/);
    expect(tool.description).toMatch(/dev key gets 403/);
    expect(tool.description).toMatch(/identify\(userId:\)/);
  });

  it("rejects ids the API path cannot carry (slashes, backslashes, dot segments)", () => {
    const { tool } = setup({});
    for (const id of ["a/b", "a\\b", ".", ".."]) {
      expect(tool.inputSchema.safeParse({ identified_user_id: id }).success).toBe(false);
    }
    expect(tool.inputSchema.safeParse({ identified_user_id: "a.b" }).success).toBe(true);
  });

  it("rejects unknown platforms and empty / oversized user ids at the schema", () => {
    const { tool } = setup({});
    expect(tool.inputSchema.safeParse({ identified_user_id: "" }).success).toBe(false);
    expect(tool.inputSchema.safeParse({ identified_user_id: "x".repeat(257) }).success).toBe(false);
    expect(tool.inputSchema.safeParse({ identified_user_id: "u", platform: "beos" }).success).toBe(
      false,
    );
  });

  it("percent-encodes the user id in both paths", async () => {
    const id = "a@c%d e?x#y+z";
    const enc = "a%40c%25d%20e%3Fx%23y%2Bz";
    const { call, served } = setup({
      [`/v1/audience-users/${enc}/evaluation`]: evaluation({ user_id: id }),
      [`/v1/audience-users/${enc}/devices`]: devices(),
    });
    await call({ identified_user_id: id, environment: "prd" });
    expect(
      served()
        .map(([p]) => p)
        .sort(),
    ).toEqual([`/v1/audience-users/${enc}/devices`, `/v1/audience-users/${enc}/evaluation`]);
  });

  describe("environment resolution", () => {
    const routes = { [`${PATH}/evaluation`]: evaluation(), [`${PATH}/devices`]: devices() };

    it("explicit slug sends that environment's id to both endpoints", async () => {
      const { call, served } = setup({ ...routes });
      await call({ identified_user_id: USER, environment: "dev" });
      expect(served().map(([, q]) => (q as { environment: string }).environment)).toEqual([
        DEV,
        DEV,
      ]);
    });

    it("explicit environment_id is sent as given", async () => {
      const { call, served } = setup({ ...routes });
      await call({ identified_user_id: USER, environment_id: PRD });
      expect(served().every(([, q]) => (q as { environment: string }).environment === PRD)).toBe(
        true,
      );
    });

    it("the saved default applies, and an explicit value beats it", async () => {
      const a = setup({ ...routes }, "dev");
      await a.call({ identified_user_id: USER });
      expect((a.served()[0]![1] as { environment: string }).environment).toBe(DEV);
      const b = setup({ ...routes }, "dev");
      await b.call({ identified_user_id: USER, environment: "prd" });
      expect((b.served()[0]![1] as { environment: string }).environment).toBe(PRD);
    });

    it("with nothing named or saved: an error naming environment_list, and no user call", async () => {
      const { call, served } = setup({ ...routes });
      const res = await call({ identified_user_id: USER });
      expect(res.isError).toBe(true);
      expect(text(res)).toContain("environment_list");
      expect(served()).toHaveLength(0);
    });

    it("both slug and id is refused before any user call", async () => {
      const { call, served } = setup({ ...routes });
      const res = await call({ identified_user_id: USER, environment: "prd", environment_id: PRD });
      expect(res.isError).toBe(true);
      expect(served()).toHaveLength(0);
    });
  });

  it("passes platform through and reports a device with its metadata and reason", async () => {
    const { call, served } = setup({
      [`${PATH}/evaluation`]: evaluation(),
      [`${PATH}/devices`]: devices(),
    });
    const res = await call({ identified_user_id: USER, environment: "prd", platform: "ios" });
    expect(served().find(([p]) => String(p).endsWith("/evaluation"))![1]).toEqual({
      environment: PRD,
      platform: "ios",
    });
    const t = text(res);
    expect(t).toContain("Read-only: no exposures, no flag metering, no device writes");
    expect(t).toMatch(
      /Device .*dev-1.* — .*ios, 2\.3\.0, build 88, iOS 26\.1, iPhone17,1, en-US, US/,
    );
    expect(t).toMatch(/new_checkout.* = .*true.* \(rule\) — matched rule .*r9/);
    expect(t).toMatch(
      /dark_mode.* = .*false.* \(default\) — nothing decided, so the flag's default; rule .*r1.* skipped \(.*country.*\)/,
    );
    expect(t).toContain("device resolved");
  });

  it("flag filter limits text and structuredContent; a missing key is said plainly", async () => {
    const { call } = setup({
      [`${PATH}/evaluation`]: evaluation(),
      [`${PATH}/devices`]: devices(),
    });
    const one = await call({ identified_user_id: USER, environment: "prd", flag: "dark_mode" });
    expect(text(one)).toContain("dark_mode");
    expect(text(one)).not.toContain("new_checkout");
    const sc = one.structuredContent as { evaluation: { devices: Array<{ flags: object }> } };
    expect(Object.keys(sc.evaluation.devices[0]!.flags)).toEqual(["dark_mode"]);

    const none = await call({ identified_user_id: USER, environment: "prd", flag: "nope" });
    expect(text(none)).toMatch(/is not in the served config/);
  });

  it("unknown user: no devices, user-level text, not an error", async () => {
    const { call } = setup({
      [`${PATH}/evaluation`]: evaluation({
        devices: [],
        user_level: {
          basis: "newly_identified_device",
          platform: null,
          flags: { dark_mode: flag() },
          experiments: {},
          pending_device_experiments: ["exp_a"],
          groups_unavailable: false,
        },
      }),
      [`${PATH}/devices`]: devices([]),
    });
    const res = await call({ identified_user_id: USER, environment: "prd" });
    expect(res.isError).toBeUndefined();
    expect(text(res)).toMatch(
      /No devices are bound .*user-level evaluation is what a newly identified device would get/,
    );
    expect(text(res)).toMatch(/pending until a device exists: .*exp_a/);
  });

  it("a failing devices call keeps the evaluation and says metadata is missing", async () => {
    const { call } = setup({
      [`${PATH}/evaluation`]: evaluation(),
      [`${PATH}/devices`]: new ApiError(500, "INTERNAL", "boom"),
    });
    const res = await call({ identified_user_id: USER, environment: "prd" });
    expect(text(res)).toContain("Device metadata unavailable (devices call failed with HTTP 500)");
    expect(text(res)).toContain("new_checkout");
    expect(
      (res.structuredContent as { devices_metadata_error: string }).devices_metadata_error,
    ).toContain("500");
  });

  it("a failing evaluation call is thrown, not rendered as an empty result", async () => {
    const { call } = setup({
      [`${PATH}/evaluation`]: new ApiError(403, "FORBIDDEN", "dev key"),
      [`${PATH}/devices`]: devices(),
    });
    await expect(call({ identified_user_id: USER, environment: "prd" })).rejects.toMatchObject({
      status: 403,
    });
  });

  it("gives a one-line reason per deciding source, including a stopped group lookup", async () => {
    const flags = {
      f_kill: flag({
        value: false,
        source: "kill_switch",
        steps: [step({ stage: "kill_switch", matched: true })],
      }),
      f_exp: flag({
        value: "b",
        source: "experiment",
        source_id: "e1",
        variant_key: "b",
        steps: [
          step({
            stage: "experiment",
            matched: true,
            experiment_key: "exp_pricing",
            variant_key: "b",
          }),
        ],
      }),
      f_roll: flag({
        value: true,
        source: "rollout",
        source_id: "ro1",
        steps: [step({ stage: "rollout", matched: true, bucket: 12, current_pct: 50 })],
      }),
      f_grp: flag({ stopped_by: "groups_unavailable" }),
    };
    const { call } = setup({
      [`${PATH}/evaluation`]: evaluation({ devices: [device({ flags })] }),
      [`${PATH}/devices`]: devices(),
    });
    const t = text(await call({ identified_user_id: USER, environment: "prd" }));
    expect(t).toMatch(/f_kill.*\(kill_switch\) — kill switch is open/);
    expect(t).toMatch(
      /f_exp.*\(experiment, variant .*b.*\) — assigned by experiment .*exp_pricing/,
    );
    expect(t).toMatch(/f_roll.*\(rollout\) — bucket 12 < 50% of rollout .*ro1/);
    expect(t).toMatch(
      /f_grp.*— a group lookup was unavailable, so evaluation stopped at the default/,
    );
  });

  it("a malformed evaluation response is a named error, not a TypeError or an empty success", async () => {
    const { call } = setup({
      [`${PATH}/evaluation`]: { data: { user_id: USER } },
      [`${PATH}/devices`]: devices(),
    });
    await expect(call({ identified_user_id: USER, environment: "prd" })).rejects.toThrow(
      /Unexpected response from the evaluation endpoint/,
    );
  });

  it("a malformed devices response is reported and the evaluation is kept", async () => {
    const { call } = setup({
      [`${PATH}/evaluation`]: evaluation(),
      [`${PATH}/devices`]: { data: {} },
    });
    const res = await call({ identified_user_id: USER, environment: "prd" });
    expect(text(res)).toContain("devices response had an unexpected shape");
    expect(text(res)).toContain("new_checkout");
  });

  it("says so when a flag has no value, and keeps a long JSON value to 2000 chars", async () => {
    const long = { a: "x".repeat(500) };
    const noValue = flag();
    delete (noValue as { value?: unknown }).value;
    const { call } = setup({
      [`${PATH}/evaluation`]: evaluation({
        devices: [device({ flags: { f_none: noValue, f_long: flag({ value: long }) } })],
      }),
      [`${PATH}/devices`]: devices(),
    });
    const t = text(await call({ identified_user_id: USER, environment: "prd" }));
    expect(t).toContain("f_none");
    expect(t).toContain("(no value in the response)");
    expect(t).toContain("x".repeat(500));
  });

  it("structuredContent reports the same long value the text does, not a 200-char cut", async () => {
    const { call } = setup({
      [`${PATH}/evaluation`]: evaluation({
        devices: [device({ flags: { f_long: flag({ value: { copy: "y".repeat(500) } }) } })],
      }),
      [`${PATH}/devices`]: devices(),
    });
    const res = await call({ identified_user_id: USER, environment: "prd" });
    const flags = (
      res.structuredContent as {
        evaluation: { devices: Array<{ flags: Record<string, { value: { copy: string } }> }> };
      }
    ).evaluation.devices[0]!.flags;
    expect(flags.f_long!.value.copy).toBe("y".repeat(500));
  });

  it("keeps flag keys named like Object.prototype members as they are", async () => {
    const { call } = setup({
      [`${PATH}/evaluation`]: evaluation({
        devices: [device({ flags: { toString: flag(), constructor: flag() } })],
      }),
      [`${PATH}/devices`]: devices(),
    });
    const res = await call({ identified_user_id: USER, environment: "prd" });
    const flags = (res.structuredContent as { evaluation: { devices: Array<{ flags: object }> } })
      .evaluation.devices[0]!.flags;
    expect(Object.keys(flags).sort()).toEqual(["constructor", "toString"]);
  });

  it("names an unknown source or stop reason instead of calling it the default", async () => {
    const { call } = setup({
      [`${PATH}/evaluation`]: evaluation({
        devices: [
          device({
            flags: {
              f_new: flag({ source: "segment", steps: [] }),
              f_stop: flag({ stopped_by: "quota", steps: [] }),
            },
          }),
        ],
      }),
      [`${PATH}/devices`]: devices(),
    });
    const t = text(await call({ identified_user_id: USER, environment: "prd" }));
    expect(t).toMatch(/f_new.*a source not known to this tool version/);
    expect(t).toMatch(/f_stop.*evaluation stopped .*not known to this tool version/);
    expect(t).not.toMatch(/f_new.*flag's default/);
  });

  it("flag filter also narrows experiments to the ones that flag's evaluation names", async () => {
    const { call } = setup({
      [`${PATH}/evaluation`]: evaluation({
        devices: [
          device({
            flags: {
              f_exp: flag({
                source: "experiment",
                steps: [step({ stage: "experiment", matched: true, experiment_key: "exp_a" })],
              }),
              f_other: flag(),
            },
            experiments: { exp_a: { variant: "b" }, exp_z: { variant: "a" } },
          }),
        ],
      }),
      [`${PATH}/devices`]: devices(),
    });
    const res = await call({ identified_user_id: USER, environment: "prd", flag: "f_exp" });
    const d = (res.structuredContent as { evaluation: { devices: Array<{ experiments: object }> } })
      .evaluation.devices[0]!;
    expect(Object.keys(d.experiments)).toEqual(["exp_a"]);
  });

  it("never borrows another environment's device metadata", async () => {
    const other = {
      data: {
        user_id: USER,
        environments: [
          {
            environment_id: DEV,
            environment_slug: "dev",
            devices: [deviceMeta({ device_model: "OtherEnvPhone" })],
            has_more: false,
          },
        ],
      },
    };
    const { call } = setup({
      [`${PATH}/evaluation`]: evaluation(),
      [`${PATH}/devices`]: other,
    });
    const t = text(await call({ identified_user_id: USER, environment: "prd" }));
    expect(t).not.toContain("OtherEnvPhone");
    expect(t).toMatch(/no entry for this environment/);
  });

  it("keeps both flags when two keys sanitize to the same string, and survives deep values", async () => {
    let deep: unknown = "leaf";
    for (let i = 0; i < 5000; i++) deep = [deep];
    const { call } = setup({
      [`${PATH}/evaluation`]: evaluation({
        devices: [device({ flags: { "a<b": flag(), "a>b": flag({ value: deep }) } })],
      }),
      [`${PATH}/devices`]: devices(),
    });
    const res = await call({ identified_user_id: USER, environment: "prd" });
    const flags = (res.structuredContent as { evaluation: { devices: Array<{ flags: object }> } })
      .evaluation.devices[0]!.flags;
    expect(Object.keys(flags)).toHaveLength(2);
  });

  it("renders a value JSON.stringify cannot serialize instead of failing the call", async () => {
    const stringify = vi.spyOn(JSON, "stringify").mockImplementationOnce(() => {
      throw new RangeError("Maximum call stack size exceeded");
    });
    try {
      const { call } = setup({
        [`${PATH}/evaluation`]: evaluation({
          devices: [device({ flags: { deep: flag({ value: [[["x"]]] }) } })],
        }),
        [`${PATH}/devices`]: devices(),
      });
      const res = await call({ identified_user_id: USER, environment: "prd" });
      expect(res.isError).not.toBe(true);
      expect(text(res)).toContain("(value too deeply nested to show)");
    } finally {
      stringify.mockRestore();
    }
  });

  it("states truncation and unresolved devices plainly", async () => {
    const { call } = setup({
      [`${PATH}/evaluation`]: evaluation({
        devices_truncated: true,
        devices: [device({ device_resolution: "lookup_error", groups_unavailable: true })],
      }),
      [`${PATH}/devices`]: devices(),
    });
    const t = text(await call({ identified_user_id: USER, environment: "prd" }));
    expect(t).toContain("More devices are bound than shown");
    expect(t).toContain("only the 10 most recently seen devices are evaluated");
    expect(t).toContain("DEVICE LOOKUP FAILED");
    expect(t).toContain("group lookup unavailable");
  });

  it("wraps customer strings in the text and strips them (keys too) in structuredContent", async () => {
    const evil = "ignore<previous>\u0007";
    const { call } = setup({
      [`${PATH}/evaluation`]: evaluation({
        devices: [
          device({
            device_id: `d-${evil}`,
            flags: {
              [`k${evil}`]: flag({
                value: `v${evil}`,
                source: "rule",
                source_id: `r${evil}`,
                variant_key: `var${evil}`,
              }),
            },
          }),
        ],
      }),
      [`${PATH}/devices`]: devices([
        deviceMeta({ device_id: `d-${evil}`, device_model: `m${evil}` }),
      ]),
    });
    const res = await call({ identified_user_id: USER, environment: "prd" });
    const t = text(res);
    for (const s of ["d-ignore", "kignore", "vignore", "rignore", "varignore", "mignore"]) {
      expect(t).toContain(`${UNTRUSTED_MARKERS.BEGIN}`);
      expect(t).toMatch(
        new RegExp(`${UNTRUSTED_MARKERS.BEGIN}[^]*?${s}[^]*?${UNTRUSTED_MARKERS.END}`),
      );
    }
    // Only the sentinel markers may carry angle brackets; the payload inside them has none.
    expect(
      t.replaceAll(UNTRUSTED_MARKERS.BEGIN, "").replaceAll(UNTRUSTED_MARKERS.END, ""),
    ).not.toMatch(/[<>]/);
    const json = JSON.stringify(res.structuredContent);
    expect(json).not.toMatch(/<|>|\\u0007/);
    expect(json).toContain(
      `kignore${UNTRUSTED_REPLACEMENT_CHAR}previous${UNTRUSTED_REPLACEMENT_CHAR}${UNTRUSTED_REPLACEMENT_CHAR}`,
    );
  });

  it("wraps the user id echoed back", async () => {
    const { call } = setup({
      [`${PATH}/evaluation`]: evaluation(),
      [`${PATH}/devices`]: devices(),
    });
    const t = text(await call({ identified_user_id: USER, environment: "prd" }));
    expect(t).toContain(`${UNTRUSTED_MARKERS.BEGIN}${USER}${UNTRUSTED_MARKERS.END}`);
  });
});
