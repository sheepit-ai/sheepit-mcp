/**
 * `docs/reference/**` is generated from the tool registry and the help content by
 * `scripts/gen-docs.ts`. This re-renders it in memory and fails when the files on disk differ, so a
 * tool or help change that skips `pnpm docs:gen` cannot ship stale public docs.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  REFERENCE_DIR,
  allTools,
  capFor,
  listReferenceFiles,
  renderReference,
  withPlaceholderIds,
} from "../../scripts/gen-docs.js";

/** A fenced block shaped like a `tools/call` params object; other JSON blocks are not calls. */
const ToolCall = z
  .object({ name: z.string(), arguments: z.record(z.string(), z.unknown()) })
  .strict();

const FIX = "run `pnpm --filter @sheepit-ai/mcp docs:gen` and commit docs/reference";

describe("docs/reference is generated from source", () => {
  it("has exactly the generated files, each with the generated content", async () => {
    const rendered = await renderReference();
    expect(listReferenceFiles(), FIX).toEqual([...rendered.keys()].sort());
    for (const [rel, content] of rendered) {
      expect(readFileSync(join(REFERENCE_DIR, rel), "utf8"), `${rel}: ${FIX}`).toBe(content);
    }
  });

  it("every tool page carries at least one fenced JSON block, and the fences balance", async () => {
    const rendered = await renderReference();
    for (const [rel, content] of rendered) {
      const fences = content.split("\n").filter((l) => /^(`{3,}|~{3,})/.test(l)).length;
      expect(fences % 2, `${rel}: unbalanced code fences`).toBe(0);
    }
    // A tool's page and its continuation parts together carry the schema block.
    const toolPages = new Map<string, string>();
    for (const [rel, content] of rendered) {
      if (!/^tools\/[^/]+\/[^/]+\.md$/.test(rel) || rel.endsWith("/README.md")) continue;
      const page = rel.replace(/-\d+\.md$/, ".md");
      toolPages.set(page, (toolPages.get(page) ?? "") + content);
    }
    expect(toolPages.size).toBe(allTools().length);
    for (const [page, content] of toolPages) expect(content, page).toContain("```json");
  });

  it("every file is within the lint-doc-size caps (index 4096 B, page 12288 B)", async () => {
    const rendered = await renderReference();
    for (const [rel, content] of rendered) {
      expect(Buffer.byteLength(content, "utf8"), rel).toBeLessThanOrEqual(capFor(rel));
    }
  });

  it("every relative link in the generated files points at a generated file", async () => {
    const rendered = await renderReference();
    for (const [rel, content] of rendered) {
      const dir = rel.split("/").slice(0, -1);
      for (const m of content.matchAll(/\]\(([^)#:]+\.md)(#[^)]*)?\)/g)) {
        const parts = [...dir];
        for (const seg of m[1]!.split("/")) {
          if (seg === "..") parts.pop();
          else if (seg !== ".") parts.push(seg);
        }
        expect(rendered.has(parts.join("/")), `${rel}: broken link ${m[1]}`).toBe(true);
      }
    }
  });

  it("every tool call in the hand-written pages names a real tool and parses against its schema", async () => {
    const tools = new Map(allTools().map((t) => [t.name, t]));
    const docsDir = join(REFERENCE_DIR, "..");
    let calls = 0;
    for (const file of readdirSync(docsDir).filter((f) => f.endsWith(".md"))) {
      const md = readFileSync(join(docsDir, file), "utf8");
      for (const m of md.matchAll(/```json\n([\s\S]*?)\n```/g)) {
        const raw = JSON.parse(m[1]!) as unknown;
        // A block carrying a "name" key is meant as a call: a typo or an extra key fails, not skips.
        if (!(raw && typeof raw === "object" && "name" in raw)) continue;
        const parsedBlock = ToolCall.safeParse(raw);
        expect(parsedBlock.success, `${file}: malformed tool call ${m[1]}`).toBe(true);
        const block = parsedBlock.data!;
        calls++;
        const tool = tools.get(block.name);
        expect(tool, `${file}: unknown tool ${block.name}`).toBeDefined();
        const parsed = tool!.inputSchema.safeParse(withPlaceholderIds(block.arguments));
        expect(parsed.success, `${file}: ${block.name} arguments`).toBe(true);
      }
    }
    expect(calls).toBeGreaterThan(5);
  });

  it("keeps only example calls that parse against the tool's schema", async () => {
    const rendered = await renderReference();
    const flags = rendered.get("tools/flags/flag_create.md") ?? "";
    expect(flags).toContain('"name": "flag_create"');
  });
});
