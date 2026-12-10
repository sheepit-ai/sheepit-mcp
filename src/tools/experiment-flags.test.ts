import { describe, it, expect, vi } from "vitest";
import { zodToJsonSchema } from "zod-to-json-schema";
import { buildExperimentTools } from "./experiments.js";
import { hasHiddenChars, truncateUntrusted } from "../lib/untrust.js";
import type { ApiClient } from "../lib/api-client.js";
import { offlineEnvironments } from "../lib/environments.test-support.js";

const EXP_ID = "00000000-0000-0000-0000-000000000077";
const FLAG_ID = "00000000-0000-0000-0000-000000000088";

function makeApi() {
  return { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() };
}
const tool = (api: ApiClient, name: string) =>
  buildExperimentTools({ environments: offlineEnvironments, api }).find((t) => t.name === name)!;

/** Whether the production path (experiment_flag_list) marks a binding value `contains_invisible_chars`. */
async function flagged(value: unknown): Promise<boolean> {
  const api = makeApi();
  api.get.mockResolvedValue({
    data: [{ ...binding, values: [{ variant_id: bid(100), variant_key: "a", value }] }],
  });
  const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
  const vals = (
    res.structuredContent as {
      bindings: Array<{ values: Array<{ contains_invisible_chars?: boolean }> }>;
    }
  ).bindings[0].values;
  return vals[0].contains_invisible_chars === true;
}

const bid = (i: number) => `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`;
const binding = {
  id: "00000000-0000-0000-0000-0000000000b1",
  experiment_id: EXP_ID,
  flag_id: FLAG_ID,
  precedence: 0,
  flag_key: "checkout_cta",
  flag_name: "Checkout CTA",
  values: [
    { variant_id: bid(101), variant_key: "control", value: false },
    { variant_id: bid(102), variant_key: "short", value: { label: "Buy\u0000now" } },
  ],
};

describe("experiment flag-binding tools", () => {
  it("list GETs the bindings", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({ data: [binding] });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    expect(api.get).toHaveBeenCalledWith(`/v1/experiments/${EXP_ID}/flags`);
    expect(res.content[0].text).toContain("1 binding");
  });

  it("bind POSTs flag_id/values without the path id, keeps falsy values, sanitises echoes", async () => {
    const api = makeApi();
    api.post.mockResolvedValue({ data: binding });
    const input = {
      id: EXP_ID,
      flag_id: FLAG_ID,
      values: [
        { variant_key: "control", value: false },
        { variant_key: "short", value: { label: "Buy now" } },
      ],
    };
    const t = tool(api, "experiment_flag_bind");
    expect(t.inputSchema.safeParse(input).success).toBe(true);
    const res = await t.handler(input);
    expect(api.post).toHaveBeenCalledWith(`/v1/experiments/${EXP_ID}/flags`, {
      flag_id: FLAG_ID,
      values: input.values,
    });
    const sc = res.structuredContent as { binding: typeof binding };
    // Values are returned raw so an update can send them back unchanged.
    expect(sc.binding.values[1].value).toEqual(binding.values[1].value);
  });

  it("round-trips HTML and >200-char values through structuredContent unmangled", async () => {
    const html = '<div class="hero">Buy now</div>';
    const long = "x".repeat(300);
    const api = makeApi();
    const listed = {
      ...binding,
      values: [
        { variant_id: bid(101), variant_key: "control", value: html },
        { variant_id: bid(102), variant_key: "short", value: { long, nl: "a\nb" } },
      ],
    };
    api.get.mockResolvedValue({ data: [listed] });
    api.patch.mockResolvedValue({ data: listed });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    const sc = res.structuredContent as { bindings: Array<typeof listed> };
    expect(sc.bindings[0].values[0].value).toBe(html);
    expect((sc.bindings[0].values[1].value as { long: string }).long).toBe(long);
    // text channel: wrapped as untrusted and labelled when cut
    expect(res.content[0].text).toContain("<<<begin user-content>>>");
    expect(res.content[0].text).toContain("truncated to 200 chars");
    // sending structuredContent values straight back to update is accepted and forwarded verbatim
    const values = sc.bindings[0].values.map((v) => ({
      variant_key: v.variant_key!,
      value: v.value,
    }));
    const update = tool(api, "experiment_flag_update");
    expect(update.inputSchema.safeParse({ id: EXP_ID, flag_id: FLAG_ID, values }).success).toBe(
      true,
    );
    await update.handler({ id: EXP_ID, flag_id: FLAG_ID, values });
    expect(api.patch).toHaveBeenCalledWith(`/v1/experiments/${EXP_ID}/flags/${FLAG_ID}`, {
      values,
    });
  });

  it("tolerates a binding with no values array (older API)", async () => {
    const api = makeApi();
    const { values: _omit, ...bare } = binding;
    api.get.mockResolvedValue({ data: [bare] });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    expect(res.content[0].text).toContain("0 variant values");
  });

  it("rejects a NUL anywhere in a binding value", () => {
    const base = { id: EXP_ID, flag_id: FLAG_ID };
    const bad = [{ variant_key: "a", value: { k: ["ok", "x\u0000y"] } }];
    expect(
      tool(makeApi(), "experiment_flag_bind").inputSchema.safeParse({ ...base, values: bad })
        .success,
    ).toBe(false);
    expect(
      tool(makeApi(), "experiment_flag_update").inputSchema.safeParse({ ...base, values: bad })
        .success,
    ).toBe(false);
  });

  it("tells the agent to copy values from structuredContent and notes non-atomic PATCH", () => {
    const api = makeApi();
    expect(tool(api, "experiment_flag_update").description).toMatch(
      /copy `values` from structuredContent/,
    );
    expect(tool(api, "experiment_flag_update").description).toMatch(/not atomic/);
  });

  it("bind rejects unknown fields and empty values", () => {
    const t = tool(makeApi(), "experiment_flag_bind");
    const base = { id: EXP_ID, flag_id: FLAG_ID, values: [{ variant_key: "a", value: 1 }] };
    expect(t.inputSchema.safeParse({ ...base, precendence: 1 }).success).toBe(false);
    expect(t.inputSchema.safeParse({ ...base, values: [] }).success).toBe(false);
    expect(t.inputSchema.safeParse({ ...base, flag_id: "x" }).success).toBe(false);
  });

  it("update PATCHes only the body fields and requires one of them", async () => {
    const api = makeApi();
    api.patch.mockResolvedValue({ data: binding });
    const t = tool(api, "experiment_flag_update");
    expect(t.inputSchema.safeParse({ id: EXP_ID, flag_id: FLAG_ID }).success).toBe(false);
    await t.handler({ id: EXP_ID, flag_id: FLAG_ID, precedence: 2 });
    expect(api.patch).toHaveBeenCalledWith(`/v1/experiments/${EXP_ID}/flags/${FLAG_ID}`, {
      precedence: 2,
    });
  });

  it("unbind DELETEs and is described as destructive", async () => {
    const api = makeApi();
    api.delete.mockResolvedValue(undefined);
    const t = tool(api, "experiment_flag_unbind");
    const res = await t.handler({ id: EXP_ID, flag_id: FLAG_ID });
    expect(api.delete).toHaveBeenCalledWith(`/v1/experiments/${EXP_ID}/flags/${FLAG_ID}`);
    expect(res.structuredContent).toMatchObject({ unbound: true });
    expect(t.description).toContain("DESTRUCTIVE");
  });

  it("passes value strings through structuredContent untouched; the text channel stays spotlighted", async () => {
    const api = makeApi();
    const dirty = {
      ...binding,
      values: [
        {
          variant_id: bid(101),
          variant_key: "control",
          value: {
            html: "<b>hi</b>\n\t",
            evil: "a\u202Eb\u2067c\u0001d",
            n: 3,
            nested: ["x\u0007"],
          },
        },
      ],
    };
    api.get.mockResolvedValue({ data: [dirty] });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    const v = (res.structuredContent as { bindings: Array<typeof dirty> }).bindings[0].values[0]
      .value as Record<string, unknown>;
    expect(v.html).toBe("<b>hi</b>\n\t");
    expect(v.evil).toBe("a\u202Eb\u2067c\u0001d");
    expect(v.n).toBe(3);
    expect(v.nested).toEqual(["x\u0007"]);
    expect(res.content[0].text).toContain("<<<begin user-content>>>");
    expect(res.content[0].text).not.toContain("\u202E");
  });

  it("prints the truncation label only when the value was actually cut", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({ data: [binding] });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    expect(res.content[0].text).not.toContain("truncated");
  });

  it("refuses a value nested deeper than 64 levels, and accepts 64", () => {
    let deep: unknown = "x";
    for (let i = 0; i < 70; i++) deep = [deep];
    let ok: unknown = "x";
    for (let i = 0; i < 60; i++) ok = [ok];
    const t = tool(makeApi(), "experiment_flag_bind");
    const input = (value: unknown) => ({
      id: EXP_ID,
      flag_id: FLAG_ID,
      values: [{ variant_key: "a", value }],
    });
    const bad = t.inputSchema.safeParse(input(deep));
    expect(bad.success).toBe(false);
    if (!bad.success) expect(bad.error.issues[0].message).toContain("nested deeper than 64");
    expect(t.inputSchema.safeParse(input(ok)).success).toBe(true);
  });

  it("does not claim the 409 lists the conflicting experiments", () => {
    expect(tool(makeApi(), "experiment_flag_bind").description).not.toMatch(/lists them/);
  });

  it("keeps ZWJ / ZWNJ byte-identical (emoji sequences, Persian)", async () => {
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    const persian = "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645";
    const api = makeApi();
    api.get.mockResolvedValue({
      data: [
        {
          ...binding,
          values: [{ variant_id: bid(100), variant_key: "a", value: { family, persian } }],
        },
      ],
    });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    const v = (res.structuredContent as { bindings: Array<typeof binding> }).bindings[0].values[0]
      .value as Record<string, string>;
    expect(v.family).toBe(family);
    expect(v.persian).toBe(persian);
  });

  const listValues = async (value: unknown) => {
    const api = makeApi();
    api.get.mockResolvedValue({
      data: [{ ...binding, values: [{ variant_id: bid(100), variant_key: "a", value }] }],
    });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    const sc = res.structuredContent as { bindings: Array<typeof binding> };
    return { res, value: sc.bindings[0].values[0].value };
  };

  it("keeps a subdivision-flag emoji (Unicode Tag sequence) byte-identical in structuredContent", async () => {
    const scotland = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}";
    const { value } = await listValues({ flag: scotland });
    expect((value as { flag: string }).flag).toBe(scotland);
  });

  it("keeps keys that differ only by control/bidi characters distinct", async () => {
    const input = { "k\u202Ey": 1, "k\u0001y": 2, "k\u{E0041}y": 3 };
    const { value } = await listValues(input);
    expect(value).toEqual(input);
    expect(Object.keys(value as object)).toHaveLength(3);
  });

  it("returns a value nested past the text-display depth unchanged", async () => {
    let deep: unknown = "x\u0001";
    for (let i = 0; i < 200; i++) deep = { k: deep };
    const { value } = await listValues(deep);
    expect(JSON.stringify(value)).toBe(JSON.stringify(deep));
  });

  it("caps the rendered list at 50 and says how many exist", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({
      data: Array.from({ length: 60 }, (_, i) => ({ ...binding, id: bid(i) })),
    });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    expect(res.content[0].text).toContain("Showing 50 of 60 bindings");
    expect(res.structuredContent).toMatchObject({ total: 60, truncated: true });
    expect((res.structuredContent as { bindings: unknown[] }).bindings).toHaveLength(50);
  });

  it("advertises variant_id and contains_invisible_chars on `values` items (bind and update), so a verbatim copy validates", () => {
    for (const name of ["experiment_flag_bind", "experiment_flag_update"]) {
      const json = zodToJsonSchema(tool(makeApi(), name).inputSchema, { target: "openApi3" }) as {
        properties: { values: { items: { properties: Record<string, unknown> } } };
      };
      expect(Object.keys(json.properties.values.items.properties), name).toEqual(
        expect.arrayContaining(["variant_id", "variant_key", "value", "contains_invisible_chars"]),
      );
    }
  });

  it("accepts a verbatim copy from experiment_flag_list and does not forward the echoed fields", async () => {
    const api = makeApi();
    api.patch.mockResolvedValue({ data: binding });
    const t = tool(api, "experiment_flag_update");
    const copied = [
      { variant_id: "v1", variant_key: "control", value: false },
      { variant_id: "v2", variant_key: "short", value: "x\u200By", contains_invisible_chars: true },
    ];
    const parsed = t.inputSchema.safeParse({ id: EXP_ID, flag_id: FLAG_ID, values: copied });
    expect(parsed.success).toBe(true);
    if (parsed.success) await t.handler(parsed.data);
    const body = api.patch.mock.calls[0][1] as { values: Array<Record<string, unknown>> };
    expect(body.values).toEqual([
      { variant_key: "control", value: false },
      { variant_key: "short", value: "x\u200By" },
    ]);
  });

  it("flags (never alters) values with invisible characters; plain ASCII is not flagged", async () => {
    const scotland = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}";
    const api = makeApi();
    api.get.mockResolvedValue({
      data: [
        {
          ...binding,
          values: [
            { variant_id: bid(111), variant_key: "tag", value: { flag: scotland } },
            {
              variant_id: bid(112),
              variant_key: "plain",
              value: { label: "Buy now", n: [1, "x"] },
            },
            { variant_id: bid(113), variant_key: "key", value: { ["ke\u200Dy"]: 1 } },
            { variant_id: bid(114), variant_key: "zw", value: ["a\u202Eb"] },
          ],
        },
      ],
    });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    const vals = (res.structuredContent as { bindings: Array<typeof binding> }).bindings[0]
      .values as Array<{ value: unknown; contains_invisible_chars?: boolean }>;
    expect(vals.map((v) => v.contains_invisible_chars)).toEqual([true, undefined, true, true]);
    expect((vals[0].value as { flag: string }).flag).toBe(scotland);
    expect(Object.keys(vals[2].value as object)).toEqual(["ke\u200Dy"]);
    expect(res.content[0].text).toContain(
      "3 values contain invisible characters or a sentinel marker",
    );
  });

  it("flags a value too deep to scan (fail closed), before any depth early-return", async () => {
    let deep: unknown = "x";
    for (let i = 0; i < 100; i++) deep = [deep];
    expect(await flagged(deep)).toBe(true);
    expect(await flagged({ a: [{ b: "ok" }] })).toBe(false);
  });

  it("flag_key reaches a binding past the cap, applied before it", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({
      data: Array.from({ length: 60 }, (_, i) => ({ ...binding, id: bid(i), flag_key: `f${i}` })),
    });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID, flag_key: "f55" });
    expect(res.content[0].text).toContain("1 of 60 listed bindings match flag_key=");
    expect(res.structuredContent).toMatchObject({ total: 1, truncated: false });
    const miss = await tool(api, "experiment_flag_list").handler({ id: EXP_ID, flag_key: "nope" });
    expect(miss.content[0].text).toContain("No binding for that flag key among the 60 listed");
    expect(miss.content[0].text).not.toContain("first 500");
  });

  it("does not throw on ~10k-deep values; the text shows a placeholder, structuredContent keeps the value", async () => {
    let deep: unknown = "x";
    for (let i = 0; i < 10_000; i++) deep = [deep];
    const api = makeApi();
    api.get.mockResolvedValue({
      data: [{ ...binding, values: [{ variant_id: bid(100), variant_key: "a", value: deep }] }],
    });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    expect(res.content[0].text).toContain("too deeply nested to display");
    const v = (res.structuredContent as { bindings: Array<typeof binding> }).bindings[0].values[0]
      .value;
    expect(v).toBe(deep);
  });

  it("labels truncation by the same measure the cut uses (surrogate pairs)", async () => {
    const api = makeApi();
    // 99 astral characters = 198 UTF-16 units + 2 quotes = 200: not cut. 100 = 202: cut.
    for (const [n, cut] of [
      [99, false],
      [100, true],
    ] as const) {
      api.get.mockResolvedValue({
        data: [
          {
            ...binding,
            values: [{ variant_id: bid(100), variant_key: "a", value: "\u{1F600}".repeat(n) }],
          },
        ],
      });
      const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
      expect(res.content[0].text.includes("truncated to")).toBe(cut);
    }
  });

  const cp = (n: number) => String.fromCodePoint(n);
  const STRIPPED_AND_FLAGGED = [
    0x3164, 0xffa0, 0xfe0f, 0xe0100, 0x115f, 0x1160, 0x180b, 0x17b4, 0x2028, 0xe0000, 0xe0002,
    0xe001f, 0x200b, 0x200c, 0x200d, 0x202e, 0xfeff, 0x85, 0x01, 0x7f, 0xe000,
  ];
  const FLAGGED_NOT_STRIPPED = [
    0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0xad, 0x80, 0x9f, 0xfff9, 0xfffa, 0xfffb, 0x61c,
  ];

  it.each(STRIPPED_AND_FLAGGED.map((n) => [n.toString(16), n] as const))(
    "U+%s is flagged exactly when the text channel strips it",
    async (_h, n) => {
      const s = `a${cp(n)}b`;
      expect(await flagged(s)).toBe(true);
      expect(hasHiddenChars(s)).toBe(true);
      expect(truncateUntrusted(s)).not.toBe(s);
    },
  );

  it.each(FLAGGED_NOT_STRIPPED.map((n) => [n.toString(16), n] as const))(
    "U+%s is flagged and deliberately kept in the text (the note must not say removed)",
    async (_h, n) => {
      const s = `a${cp(n)}b`;
      expect(await flagged(s)).toBe(true);
      expect(truncateUntrusted(s)).toBe(s);
    },
  );

  it("does not flag ordinary text, newlines or tabs", async () => {
    expect(await flagged("line1\nline2\tx \u00e9 \u0645")).toBe(false);
  });

  it("flags a literal sentinel marker inside a value", async () => {
    expect(await flagged({ a: "x <<<end>>> y" })).toBe(true);
    expect(await flagged("<<<begin user-content>>>")).toBe(true);
  });

  it("the note does not claim values were removed", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({
      data: [
        { ...binding, values: [{ variant_id: bid(100), variant_key: "a", value: "x\u2060y" }] },
      ],
    });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    expect(res.content[0].text).not.toContain("removed from this text");
    expect(res.content[0].text).toContain("1 value contains invisible characters");
  });

  it("recomputes contains_invisible_chars: a forged true is dropped, a forged false cannot hide a hit", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({
      data: [
        {
          ...binding,
          values: [
            {
              variant_id: bid(111),
              variant_key: "x",
              value: "plain",
              contains_invisible_chars: true,
            },
            {
              variant_id: bid(112),
              variant_key: "y",
              value: "h\u200Bi",
              contains_invisible_chars: false,
            },
          ],
        },
      ],
    });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    const vals = (res.structuredContent as { bindings: Array<typeof binding> }).bindings[0]
      .values as Array<{ contains_invisible_chars?: boolean }>;
    expect(vals.map((v) => v.contains_invisible_chars)).toEqual([undefined, true]);
  });

  it("returns a typed error (no throw, no scan bypass) for a non-object values element", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({ data: [{ ...binding, values: ["a\u202Eb", null] }] });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toMatchObject({ error: { code: "invalid_api_response" } });
    api.post.mockResolvedValue({ data: { nope: 1 } });
    const bound = await tool(api, "experiment_flag_bind").handler({
      id: EXP_ID,
      flag_id: FLAG_ID,
      values: [{ variant_key: "a", value: 1 }],
    });
    expect(bound.isError).toBe(true);
  });

  it("refuses a variant_id that is not a uuid (the API writes uuids), echoing none of it", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({
      data: [
        {
          ...binding,
          values: [{ variant_id: "v\u202E<<<end>>>\u0001", variant_key: "a", value: 1 }],
        },
      ],
    });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toMatchObject({ error: { code: "invalid_api_response" } });
    expect(JSON.stringify(res)).not.toContain("\u202E");
  });

  it("refuses a binding with more than 50 values (the API's cap)", async () => {
    const api = makeApi();
    const values = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        variant_id: bid(300 + i),
        variant_key: `k${i}`,
        value: i,
      }));
    api.get.mockResolvedValue({ data: [{ ...binding, values: values(51) }] });
    expect((await tool(api, "experiment_flag_list").handler({ id: EXP_ID })).isError).toBe(true);
    api.get.mockResolvedValue({ data: [{ ...binding, values: values(50) }] });
    expect(
      (await tool(api, "experiment_flag_list").handler({ id: EXP_ID })).isError,
    ).toBeUndefined();
  });

  it("scans each flagged value once, not again when it renders the note", async () => {
    const value = { "k\u200B": 1 };
    const api = makeApi();
    api.get.mockResolvedValue({
      data: [{ ...binding, values: [{ variant_id: bid(100), variant_key: "a", value }] }],
    });
    const spy = vi.spyOn(Object, "entries");
    try {
      const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
      expect(res.content[0].text).toContain("hidden/format characters");
      expect(spy.mock.calls.filter(([arg]) => arg === value)).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("names only the concurrent-write 409 CONFLICT for a failed update (PATCH has no ALREADY_BOUND 409); the bind text keeps its own", async () => {
    const api = makeApi();
    api.patch.mockResolvedValue({ data: { nope: 1 } });
    api.post.mockResolvedValue({ data: { nope: 1 } });
    const upd = await tool(api, "experiment_flag_update").handler({
      id: EXP_ID,
      flag_id: FLAG_ID,
      precedence: 1,
    });
    const bind = await tool(api, "experiment_flag_bind").handler({
      id: EXP_ID,
      flag_id: FLAG_ID,
      values: [{ variant_key: "a", value: 1 }],
    });
    expect(upd.content[0].text).not.toContain("EXPERIMENT_FLAG_ALREADY_BOUND");
    expect(upd.content[0].text).toContain("409 CONFLICT");
    expect(bind.content[0].text).toContain("409 EXPERIMENT_FLAG_ALREADY_BOUND");
    const d = tool(api, "experiment_flag_update").description;
    expect(d).not.toContain("409");
  });

  it("the variant_key_altered remedy does not send the agent to experiment_get, which strips the same characters", async () => {
    const entry = {
      variant_id: bid(100),
      variant_key: "ab\uFFFDc",
      variant_key_altered: true,
      value: 1,
    };
    const t = tool(makeApi(), "experiment_flag_update");
    const r = t.inputSchema.safeParse({ id: EXP_ID, flag_id: FLAG_ID, values: [entry] });
    expect(r.success).toBe(false);
    const msg = r.success ? "" : r.error.issues[0].message;
    expect(msg).toContain("cannot be recovered through this MCP");
    expect(msg).toContain("dashboard");
    expect(msg).not.toMatch(/look up the real variant key \(experiment_get/);
    const api = makeApi();
    api.get.mockResolvedValue({
      data: [
        { ...binding, values: [{ variant_id: bid(100), variant_key: "control\u200Dx", value: 1 }] },
      ],
    });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    expect(res.content[0].text).toContain("cannot be recovered through this MCP");
    expect(res.content[0].text).not.toContain("use the variant_id to find the real key");
  });

  it("the characters the text strips but hasHiddenChars never flags are exactly the 27 structural ones", () => {
    const stripped: number[] = [];
    for (let n = 0; n <= 0x10ffff; n++) {
      if (n >= 0xd800 && n <= 0xdfff) continue;
      const ch = String.fromCodePoint(n);
      if (truncateUntrusted(ch, 10) !== ch && !hasHiddenChars(ch)) stripped.push(n);
    }
    expect(stripped).toEqual([
      0x09, 0x0a, 0x0d, 0x3c, 0x3e, 0x2039, 0x203a, 0x226e, 0x226f, 0x2329, 0x232a, 0x276e, 0x276f,
      0x27e8, 0x27e9, 0x3008, 0x3009, 0x300a, 0x300b, 0xfe3d, 0xfe3e, 0xfe3f, 0xfe40, 0xfe64,
      0xfe65, 0xff1c, 0xff1e,
    ]);
  });

  it("filtered list says so, and says when only the first 500 were searched", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({
      data: Array.from({ length: 500 }, (_, i) => ({ ...binding, id: bid(i), flag_key: `f${i}` })),
    });
    const t = tool(api, "experiment_flag_list");
    const hit = await t.handler({ id: EXP_ID, flag_key: "f3" });
    expect(hit.content[0].text).toContain("1 of 500 listed bindings match flag_key=");
    const miss = await t.handler({ id: EXP_ID, flag_key: "zzz" });
    expect(miss.content[0].text).toContain("first 500 bindings the API returns were searched");
  });

  it("rejects a null variant_key entry with a message naming it", () => {
    const r = tool(makeApi(), "experiment_flag_update").inputSchema.safeParse({
      id: EXP_ID,
      flag_id: FLAG_ID,
      values: [
        { variant_key: "a", value: 1 },
        { variant_id: bid(102), variant_key: null, value: 2 },
      ],
    });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues[0].path).toEqual(["values", 1, "variant_key"]);
      expect(r.error.issues[0].message).toContain("variant_key null");
    }
  });

  it("describes contains_invisible_chars on bind and update, and rejects a non-finite precedence", () => {
    for (const n of ["experiment_flag_bind", "experiment_flag_update"]) {
      expect(tool(makeApi(), n).description).toContain("contains_invisible_chars");
    }
    const t = tool(makeApi(), "experiment_flag_update");
    expect(
      t.inputSchema.safeParse({ id: EXP_ID, flag_id: FLAG_ID, precedence: Infinity }).success,
    ).toBe(false);
  });

  it("round-trips a ZWJ emoji and a subdivision flag byte-identical through list, bind and update", async () => {
    const technologist = "\u{1F469}\u200D\u{1F4BB}";
    const scotland = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}";
    const value = { technologist, scotland };
    const b = { ...binding, values: [{ variant_id: bid(100), variant_key: "a", value }] };
    const api = makeApi();
    api.get.mockResolvedValue({ data: [b] });
    api.post.mockResolvedValue({ data: b });
    api.patch.mockResolvedValue({ data: b });
    const fromList = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    const fromBind = await tool(api, "experiment_flag_bind").handler({
      id: EXP_ID,
      flag_id: FLAG_ID,
      values: [{ variant_key: "a", value }],
    });
    const fromUpdate = await tool(api, "experiment_flag_update").handler({
      id: EXP_ID,
      flag_id: FLAG_ID,
      values: [{ variant_key: "a", value }],
    });
    for (const sc of [
      (fromList.structuredContent as { bindings: Array<typeof b> }).bindings[0],
      (fromBind.structuredContent as { binding: typeof b }).binding,
      (fromUpdate.structuredContent as { binding: typeof b }).binding,
    ]) {
      expect(JSON.stringify(sc.values[0].value)).toBe(JSON.stringify(value));
    }
    expect(api.post.mock.calls[0][1]).toEqual({
      flag_id: FLAG_ID,
      values: [{ variant_key: "a", value }],
    });
  });

  it("marks a variant_key whose characters were replaced for display, in both channels", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({
      data: [
        { ...binding, values: [{ variant_id: bid(100), variant_key: "control\u200Dx", value: 1 }] },
      ],
    });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    const v = (res.structuredContent as { bindings: Array<typeof binding> }).bindings[0]
      .values[0] as { variant_key: string; variant_key_altered?: boolean };
    expect(v.variant_key_altered).toBe(true);
    expect(res.content[0].text).toContain("variant_key was altered");
  });

  // --- #1699 review fixes -------------------------------------------------------------------------

  it.each([
    ["U+1D173", "buy\u{1D173}now"],
    ["U+0600", "a\u0600b"],
    ["U+06DD", "a\u06DDb"],
    ["U+070F", "a\u070Fb"],
    ["U+0890", "a\u0890b"],
    ["U+08E2", "a\u08E2b"],
    ["U+110BD", "a\u{110BD}b"],
    ["U+13430", "a\u{13430}b"],
    ["U+1BCA0", "a\u{1BCA0}b"],
  ])(
    "flags Cf code point %s that no explicit class lists, without stripping it from text",
    async (_n, s) => {
      expect(hasHiddenChars(s)).toBe(true);
      expect(await flagged({ k: s })).toBe(true);
      expect(truncateUntrusted(s)).toBe(s);
    },
  );

  it("every Cf and Cc code point is flagged except TAB / LF / CR, over the whole Unicode range", () => {
    const missed: string[] = [];
    for (let n = 0; n <= 0x10ffff; n++) {
      if (n >= 0xd800 && n <= 0xdfff) continue;
      const ch = String.fromCodePoint(n);
      const expected = /[\p{Cf}\p{Cc}]/u.test(ch) && ![9, 10, 13].includes(n);
      if (expected && !hasHiddenChars(ch)) missed.push(n.toString(16));
    }
    expect(missed).toEqual([]);
    expect(hasHiddenChars("a\tb\nc\rd")).toBe(false);
  });

  it("refuses an entry flagged variant_key_altered, with a message, on bind and update; accepts it absent or false", () => {
    const entry = { variant_id: "v1", variant_key: "ab\uFFFDc", value: 1 };
    for (const name of ["experiment_flag_bind", "experiment_flag_update"]) {
      const t = tool(makeApi(), name);
      const base = { id: EXP_ID, flag_id: FLAG_ID };
      const bad = t.inputSchema.safeParse({
        ...base,
        values: [{ ...entry, variant_key_altered: true }],
      });
      expect(bad.success).toBe(false);
      if (!bad.success) expect(bad.error.issues[0].message).toContain("variant_key_altered");
      for (const flag of [false, undefined]) {
        expect(
          t.inputSchema.safeParse({ ...base, values: [{ ...entry, variant_key_altered: flag }] })
            .success,
        ).toBe(true);
      }
      expect(JSON.stringify(zodToJsonSchema(t.inputSchema))).toContain("variant_key_altered");
    }
    expect(tool(makeApi(), "experiment_flag_bind").description).toContain("refused");
  });

  it("does not forward variant_key_altered to the API", async () => {
    const api = makeApi();
    api.post.mockResolvedValue({ data: binding });
    const t = tool(api, "experiment_flag_bind");
    const parsed = t.inputSchema.parse({
      id: EXP_ID,
      flag_id: FLAG_ID,
      values: [{ variant_id: "v1", variant_key: "control", variant_key_altered: false, value: 0 }],
    });
    await t.handler(parsed);
    expect(api.post.mock.calls[0][1]).toEqual({
      flag_id: FLAG_ID,
      values: [{ variant_key: "control", value: 0 }],
    });
  });

  it("badResponse is per-operation: a read changed nothing, a write may have been applied", async () => {
    const bad = { data: { ...binding, flag_id: "nope" } };
    const api = makeApi();
    api.get.mockResolvedValue({ data: [bad.data] });
    api.post.mockResolvedValue(bad);
    api.patch.mockResolvedValue(bad);
    const list = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    const bind = await tool(api, "experiment_flag_bind").handler({
      id: EXP_ID,
      flag_id: FLAG_ID,
      values: [{ variant_key: "control", value: 1 }],
    });
    const upd = await tool(api, "experiment_flag_update").handler({
      id: EXP_ID,
      flag_id: FLAG_ID,
      precedence: 1,
    });
    expect(list.content[0].text).toContain("Nothing was changed");
    for (const w of [bind, upd]) {
      expect(w.isError).toBe(true);
      expect(w.content[0].text).toContain("may have been applied");
      expect(w.content[0].text).toContain("experiment_flag_list");
      expect(w.content[0].text).not.toContain("nothing was changed");
      expect(w.content[0].text).not.toContain("Nothing was changed");
    }
  });

  it("refuses a binding response whose variant_key is past 128 chars or whose variant_id is not a uuid, instead of letting the sanitiser cut it silently", async () => {
    const api = makeApi();
    for (const values of [
      [{ variant_id: bid(100), variant_key: "k".repeat(129), value: 1 }],
      [{ variant_id: "v".repeat(129), variant_key: "k", value: 1 }],
    ]) {
      api.get.mockResolvedValue({ data: [{ ...binding, values }] });
      const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
      expect(res.isError).toBe(true);
    }
    api.get.mockResolvedValue({
      data: [
        { ...binding, values: [{ variant_id: bid(100), variant_key: "k".repeat(128), value: 1 }] },
      ],
    });
    expect(
      (await tool(api, "experiment_flag_list").handler({ id: EXP_ID })).isError,
    ).toBeUndefined();
  });

  it("rejects a non-uuid binding id and a non-ISO created_at; accepts the API's toISOString form", async () => {
    const api = makeApi();
    for (const patch of [{ id: "b1" }, { created_at: "yesterday" }, { created_at: "x\u0000y" }]) {
      api.get.mockResolvedValue({ data: [{ ...binding, ...patch }] });
      expect((await tool(api, "experiment_flag_list").handler({ id: EXP_ID })).isError).toBe(true);
    }
    api.get.mockResolvedValue({ data: [{ ...binding, created_at: "2026-06-14T10:00:00.000Z" }] });
    expect(
      (await tool(api, "experiment_flag_list").handler({ id: EXP_ID })).isError,
    ).toBeUndefined();
  });

  it("an unfiltered list that hits the 500 window says so and does not present the total as exact", async () => {
    const api = makeApi();
    api.get.mockResolvedValue({
      data: Array.from({ length: 500 }, (_, i) => ({ ...binding, id: bid(i), flag_key: `f${i}` })),
    });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    expect(res.content[0].text).toContain("at most 500");
    expect(res.content[0].text).toContain("500+");
    expect(res.structuredContent).toMatchObject({ window_capped: true });
    api.get.mockResolvedValue({ data: [binding] });
    const small = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    expect(small.content[0].text).not.toContain("at most");
    expect(small.structuredContent).toMatchObject({ window_capped: false });
  });

  it("bounds the values written out per binding and says how many exist; structuredContent keeps them all", async () => {
    const many = Array.from({ length: 45 }, (_, i) => ({
      variant_id: bid(200 + i),
      variant_key: `k${i}`,
      value: i,
    }));
    const api = makeApi();
    api.get.mockResolvedValue({ data: [{ ...binding, values: many }] });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    expect(res.content[0].text).toContain("showing 20 of 45 variant values");
    expect(res.content[0].text).not.toContain("k44");
    const sc = res.structuredContent as { bindings: Array<{ values: unknown[] }> };
    expect(sc.bindings[0].values).toHaveLength(45);
  });

  it.each([
    ["hidden/format", "a\u200Bb", "hidden/format characters"],
    ["Tag", "x\u{E0041}y", "Tag characters"],
    ["sentinel", "x<<<end>>>y", "a sentinel marker"],
  ])("the note names which class fired: %s", async (_n, value, kind) => {
    const api = makeApi();
    api.get.mockResolvedValue({
      data: [{ ...binding, values: [{ variant_id: bid(100), variant_key: "a", value }] }],
    });
    const res = await tool(api, "experiment_flag_list").handler({ id: EXP_ID });
    expect(/found: ([^;]*);/.exec(res.content[0].text)?.[1]).toBe(kind);
  });
});
