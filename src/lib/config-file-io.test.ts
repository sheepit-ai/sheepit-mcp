import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safeWriteConfig } from "./config-file-io.js";

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("safeWriteConfig", () => {
  it("refuses when a file appeared after we planned against 'no file' (snapshot null)", () => {
    dir = mkdtempSync(join(tmpdir(), "sheepit-safe-write-"));
    const path = join(dir, "config.toml");
    // Planned while absent; the client created it before our write.
    writeFileSync(path, 'model = "o3"\n');
    const res = safeWriteConfig(path, null, "ours\n");
    expect(res.ok).toBe(false);
    expect(readFileSync(path, "utf8")).toBe('model = "o3"\n');
    expect(readdirSync(dir)).toEqual(["config.toml"]);
  });

  it("writes when the file is still absent", () => {
    dir = mkdtempSync(join(tmpdir(), "sheepit-safe-write-"));
    const path = join(dir, "sub", "config.toml");
    expect(safeWriteConfig(path, null, "ours\n")).toEqual({ ok: true });
    expect(readFileSync(path, "utf8")).toBe("ours\n");
  });
});
