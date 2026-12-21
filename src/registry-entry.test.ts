import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import * as entry from "./registry-entry.js";

describe("@sheepit-ai/mcp/registry", () => {
  it("exports the registry builders without starting a server", () => {
    expect(typeof entry.buildAllTools).toBe("function");
    expect(typeof entry.createEnvironmentResolver).toBe("function");
    expect(typeof entry.SERVER_INSTRUCTIONS).toBe("string");
    expect(typeof entry.invokeTool).toBe("function");
    expect(typeof entry.listedTool).toBe("function");
    expect(typeof entry.ApiError).toBe("function");
    expect(typeof entry.interpretApiResponse).toBe("function");
    expect(typeof entry.joinApiUrl).toBe("function");
  });

  it("package.json maps ./registry and keeps . on the bin entry", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      exports: Record<string, unknown>;
    };
    expect(pkg.exports["."]).toBe("./dist/index.js");
    expect(pkg.exports["./registry"]).toMatchObject({ default: "./dist/registry.js" });
  });
});
