import { defineConfig } from "tsup";

/**
 * tsup's treeshake pass leaves `//# sourceMappingURL=<name>.map` right before the inline map it
 * appends, naming a file that is never generated. Strip it so the published bundle names no map
 * that does not ship (`scripts/verify-sdk-tarball.mjs` refuses a dangling reference). Matches only
 * that exact shape — a `.map` directive immediately followed by the inline one — so text inside
 * bundled dependencies is untouched. Never ship the `.map` instead: embedded source leaked that way.
 */
async function stripDanglingMapFooter(): Promise<void> {
  const { readdir, readFile, writeFile } = await import("node:fs/promises");
  const footer = /\/\/# sourceMappingURL=[\w.-]+\.map(?=\r?\n\/\/# sourceMappingURL=data:)/g;
  for (const name of await readdir("dist")) {
    if (!/\.[cm]?js$/.test(name)) continue;
    const file = `dist/${name}`;
    const text = await readFile(file, "utf8");
    const stripped = text.replace(footer, "");
    if (stripped !== text) await writeFile(file, stripped);
  }
}

/**
 * Bundle config for `@sheepit-ai/mcp` (the binary published to npm).
 *
 * The package has no workspace dependencies — every import is either a Node
 * builtin or a real npm dependency listed in package.json, which stays
 * external and resolves at install time. The API-contract schemas the tools
 * use are vendored under `src/vendor/` and bundled as ordinary source.
 *
 * Two ESM entries: `index` (the bin; shebang preserved, directly executable after `chmod +x`)
 * and `registry` (the tool registry with no server, exposed as `@sheepit-ai/mcp/registry`).
 */
export default defineConfig({
  entry: { index: "src/index.ts", registry: "src/registry-entry.ts" },
  format: ["esm"],
  // `index.js` runs the stdio server on import, so the two entries must not share a chunk.
  splitting: false,
  dts: { entry: { registry: "src/registry-entry.ts" } },
  clean: true,
  treeshake: true,
  // Audit E-009 mandated `sourcemap: "inline"` to stop shipping external
  // `.js.map` files that leak the build host's absolute paths. That half
  // works — but MEASURED 2026-09-07, inline maps still embed `sourcesContent`:
  // all 33 modules, ~373 KB of original TypeScript, `resolveCredentials` and
  // all. Inline only hides it from `verify-sdk-tarball.mjs`, whose denial is
  // `/\.map$/`. So inline satisfies the gate while disclosing MORE source than
  // the external map it replaced.
  //
  // Keep the line mappings (customers get debuggable stack traces, which is
  // what E-009 wanted) and drop the embedded source.
  sourcemap: "inline",
  esbuildOptions(options) {
    options.sourcesContent = false;
  },
  onSuccess: stripDanglingMapFooter,
  minify: false,
  target: "node18",
  platform: "node",
  // tsup keeps `#!/usr/bin/env node` from src/index.ts in the output.
  banner: { js: "" },
});
