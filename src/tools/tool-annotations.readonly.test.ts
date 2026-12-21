import { describe, expect, it } from "vitest";
import { z } from "zod";
import { withAnnotations } from "./tool-annotations.js";
import type { Tool } from "./define.js";

const mk = (name: string, readOnlyHint: boolean): Tool => ({
  name,
  title: name,
  description: name,
  annotations: { readOnlyHint },
  inputSchema: z.object({}),
  handler: async () => ({ content: [] }),
});

describe("withAnnotations: readOnlyHint comes from the table only", () => {
  it("an inline value can neither mark a write tool read-only nor a read tool a writer", () => {
    const [write, read] = withAnnotations([mk("flag_create", true), mk("flag_list", false)]);
    expect(write!.annotations?.readOnlyHint).toBe(false);
    expect(read!.annotations?.readOnlyHint).toBe(true);
  });

  it("an unclassified tool cannot claim read-only either", () => {
    const [t] = withAnnotations([mk("not_in_the_table", true)]);
    expect(t!.annotations?.readOnlyHint).toBe(false);
  });
});
