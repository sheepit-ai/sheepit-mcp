#!/usr/bin/env tsx
/**
 * Generate `src/generated/build-meta.ts` at prebuild time.
 *
 * Pre-PR #345 the tool count was a hand-maintained "29 tools" / "33 tools"
 * literal sprinkled across README + help-content-en/es. Same with the
 * package version stamped into the User-Agent. Both drifted silently
 * (M3 + M9 in the MCP audit). The fix is to derive both at build time.
 *
 *   - `TOOL_COUNT` — counts `defineTool({` occurrences across
 *     `src/tools/*.ts` (excluding tests).
 *   - `VERSION` — package.json `.version` literal.
 *   - `BYOC_REQUIRED_ENV` — the variables `deploy/byoc/compose.byoc.yml`
 *     interpolates with `${VAR:?}`, i.e. the ones whose absence (or empty
 *     value) halts `docker compose up` before any container starts. The
 *     self-host help topics quote this list, so it cannot drift from the
 *     compose file the customer actually runs. It grew from 8 to 9 when
 *     `MONITORING_SCRAPE_TOKEN` became required, and an older hand-written
 *     list would have sent operators into a boot failure it did not explain.
 *   - `BYOC_SERVICES` — the top-level `services:` keys in the same compose
 *     file, in file order. The self-host help topics used to say "six
 *     containers" as a literal that fell out of date the moment `backup`
 *     was added (PR making it seven — postgres/redis/migrate/api/web/
 *     backup/proxy) — derived the same way as the env list, for the same
 *     reason.
 *
 * Consumers:
 *   - `src/lib/api-client.ts` stamps `VERSION` into User-Agent.
 *   - `src/tools/help-content-*.ts` use `TOOL_COUNT` so README / help
 *     text never drift from reality.
 */

import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, "..");
const toolsDir = join(pkgRoot, "src", "tools");
const outDir = join(pkgRoot, "src", "generated");
const outFile = join(outDir, "build-meta.ts");
const composePath = resolve(pkgRoot, "..", "..", "deploy", "byoc", "compose.byoc.yml");

/**
 * The public mirror (`sheepit-ai/sheepit-mcp`, written by
 * `scripts/sync-mcp-public.sh`) has no `deploy/` tree. The sync script derives
 * the BYOC contract HERE, from the real compose file, and writes it next to the
 * mirror's package.json; the mirror's build reads that snapshot. In the
 * monorepo the compose file always exists and the snapshot never does, so the
 * monorepo build cannot fall back to a stale copy.
 */
const snapshotPath = join(pkgRoot, "byoc-contract.snapshot.json");
const ByocSnapshot = z
  .object({
    BYOC_REQUIRED_ENV: z.array(z.string().regex(/^[A-Z_][A-Z0-9_]*$/)).min(1),
    BYOC_SERVICES: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/)).min(1),
  })
  .strict();
type ByocContract = z.infer<typeof ByocSnapshot>;

const DEFINE_TOOL_REGEX = /defineTool\(\{/g;

/** `${VAR:?...}` — compose's "required, and empty counts as absent" form. */
const REQUIRED_ENV_REGEX = /\$\{([A-Z_][A-Z0-9_]*):\?/g;

/** A top-level `services:` entry — 2-space indent, nothing but the key + colon. */
// Matches the service-key shapes Docker accepts, not just the ones we happen
// to use today. The strict version silently DROPPED a service for a quoted
// key, a YAML anchor/alias, a digit-initial name, a flow value or a trailing
// comment — and a dropped service means the published help text tells a
// customer the wrong container count. Kept deliberately in lockstep with the
// independent parse in `help-self-host.test.ts`, which cross-checks it.
const SERVICE_NAME_REGEX =
  /^ {2}["']?([A-Za-z0-9][A-Za-z0-9_.-]*)["']?:[ \t]*(?:[&*][\w-]+|\{.*\})?[ \t]*(?:#.*)?$/gm;

/**
 * Derive the boot-blocking env contract from the compose file itself.
 *
 * 🔴 Throws rather than emitting an empty list. A silently-empty array would
 * put a WRONG env contract into customer-facing help text, which is worse
 * than a failed build — the operator would follow it into a boot failure.
 */
function readByocRequiredEnv(): string[] {
  let text: string;
  try {
    text = readFileSync(composePath, "utf8");
  } catch (err) {
    throw new Error(
      `gen-build-meta: cannot read ${composePath} to derive BYOC_REQUIRED_ENV. ` +
        `The self-host help topics quote this list; emitting an empty one would ship a ` +
        `wrong env contract. Fix the path or the compose file.`,
      { cause: err },
    );
  }
  const found = [...text.matchAll(REQUIRED_ENV_REGEX)].map((m) => m[1] as string);
  const unique = [...new Set(found)].sort();
  if (unique.length === 0) {
    throw new Error(
      "gen-build-meta: parsed 0 required env vars out of compose.byoc.yml — the regex has rotted.",
    );
  }
  return unique;
}

/**
 * Derive the container list from the same compose file's `services:` block —
 * everything between `services:` and the top-level `volumes:` that follows
 * it, so a nested key at the same 2-space indent (there isn't one today, but
 * nothing guarantees that) can't sneak into the list.
 */
function readByocServices(): string[] {
  let text: string;
  try {
    text = readFileSync(composePath, "utf8");
  } catch (err) {
    throw new Error(`gen-build-meta: cannot read ${composePath} to derive BYOC_SERVICES.`, {
      cause: err,
    });
  }
  const start = text.indexOf("\nservices:\n");
  const end = text.indexOf("\nvolumes:\n", start);
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      "gen-build-meta: could not locate a services:...volumes: block in compose.byoc.yml — the parser has rotted.",
    );
  }
  const servicesBlock = text.slice(start, end);
  const found = [...servicesBlock.matchAll(SERVICE_NAME_REGEX)].map((m) => m[1] as string);
  if (found.length === 0) {
    throw new Error(
      "gen-build-meta: parsed 0 services out of compose.byoc.yml's services: block — the regex has rotted.",
    );
  }
  return found;
}

function countTools(): number {
  let total = 0;
  for (const entry of readdirSync(toolsDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith(".ts")) continue;
    if (entry.name.endsWith(".test.ts")) continue;
    // discovery.ts holds the on-demand-loading meta-tools (search_tools /
    // load_tool), not product capabilities — exclude them so TOOL_COUNT (shown
    // in help text as "N tools registered") reflects what the customer can do.
    if (entry.name === "discovery.ts") continue;
    const text = readFileSync(join(toolsDir, entry.name), "utf8");
    const matches = text.match(DEFINE_TOOL_REGEX);
    if (matches) total += matches.length;
  }
  return total;
}

function readVersion(): string {
  const pkgPath = join(pkgRoot, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string };
  return pkg.version;
}

function readByocContract(): ByocContract {
  if (!existsSync(composePath) && existsSync(snapshotPath)) {
    return ByocSnapshot.parse(JSON.parse(readFileSync(snapshotPath, "utf8")));
  }
  return { BYOC_REQUIRED_ENV: readByocRequiredEnv(), BYOC_SERVICES: readByocServices() };
}

function main(): void {
  const snapshotFlag = process.argv.indexOf("--emit-byoc-snapshot");
  if (snapshotFlag !== -1) {
    const dest = process.argv[snapshotFlag + 1];
    if (!dest) throw new Error("gen-build-meta: --emit-byoc-snapshot needs a destination path");
    const contract = ByocSnapshot.parse({
      BYOC_REQUIRED_ENV: readByocRequiredEnv(),
      BYOC_SERVICES: readByocServices(),
    });
    writeFileSync(dest, `${JSON.stringify(contract, null, 2)}\n`);
    return;
  }
  const TOOL_COUNT = countTools();
  const VERSION = readVersion();
  const { BYOC_REQUIRED_ENV, BYOC_SERVICES } = readByocContract();

  mkdirSync(outDir, { recursive: true });

  const banner = "// AUTOGENERATED by scripts/gen-build-meta.ts — do not edit.\n";
  const body = [
    banner,
    `export const TOOL_COUNT = ${TOOL_COUNT};`,
    `export const VERSION = ${JSON.stringify(VERSION)};`,
    `export const BYOC_REQUIRED_ENV = ${JSON.stringify(BYOC_REQUIRED_ENV)} as const;`,
    `export const BYOC_SERVICES = ${JSON.stringify(BYOC_SERVICES)} as const;`,
    "",
  ].join("\n");
  writeFileSync(outFile, body);

  process.stdout.write(
    `gen-build-meta: TOOL_COUNT=${TOOL_COUNT} VERSION=${VERSION} ` +
      `BYOC_REQUIRED_ENV=${BYOC_REQUIRED_ENV.length} BYOC_SERVICES=${BYOC_SERVICES.length}\n`,
  );
}

main();
