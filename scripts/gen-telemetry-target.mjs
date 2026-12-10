#!/usr/bin/env node
/**
 * Bake the pre-login telemetry target into `src/generated/telemetry-target.ts` at build time from
 * SHEEPIT_PUBLIC_TELEMETRY_KEY (a PUBLISHABLE key of Sheepit's own project) and
 * SHEEPIT_PUBLIC_TELEMETRY_URL (its API origin). Both unset = both empty = the emitter is off.
 * Published versions are immutable, so a bad value is refused here (exit 1) instead of shipping:
 * exactly one of the two set, a non-publishable or malformed key, or a URL that is not a bare
 * https origin on `telemetry-hosts.json`. IDENTICAL COPY in packages/cli/scripts and
 * packages/mcp/scripts (with telemetry-hosts.json).
 *
 * Arming gate (Docs/Legal/PRELOGIN_TELEMETRY_LIA.md § 5.1): a valid pair is not enough. The bake
 * also needs the repo-tracked arming marker `Docs/Legal/PRELOGIN_TELEMETRY_ARMED.md`, carrying the
 * founder's sign-off bound to THIS key. Without it, set variables fail the build (exit 1) instead of
 * shipping telemetry nobody authorised, and only a marker-checked bake writes `armed: true`, which
 * the emitter requires before it sends anything. Marker lines (all required):
 *   Armed-by: <name>
 *   Date: <YYYY-MM-DD>
 *   LIA-commit: <40-hex commit SHA of the signed LIA>
 *   Key-sha256: <sha256 hex of SHEEPIT_PUBLIC_TELEMETRY_KEY>
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
/** `lp_` today, `si_` once the rename lands; the 3-char slug and 64 hex are unchanged. */
const PUBLISHABLE_KEY = /^(lp|si)_pub_[a-z0-9]{3}_[a-f0-9]{64}$/;
/** Repo root from packages/<pkg>/scripts. */
export const ARMING_MARKER = resolve(
  here,
  "..",
  "..",
  "..",
  "Docs",
  "Legal",
  "PRELOGIN_TELEMETRY_ARMED.md",
);

/**
 * Throws unless `markerText` is a complete sign-off for `key`. `null` = the marker file is absent.
 * Returns normally only when arming is authorised.
 */
export function validateArming(key, markerText) {
  if (markerText === null) {
    throw new Error(
      "pre-login telemetry variables are set but Docs/Legal/PRELOGIN_TELEMETRY_ARMED.md does not " +
        "exist. Arming needs the founder's marker (PRELOGIN_TELEMETRY_LIA.md § 5.1).",
    );
  }
  const field = (name) => {
    const m = markerText.match(new RegExp(`^${name}:[ \\t]*(\\S.*?)[ \\t]*$`, "m"));
    return m ? m[1] : "";
  };
  const problems = [];
  if (!field("Armed-by")) problems.push("Armed-by");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(field("Date"))) problems.push("Date (YYYY-MM-DD)");
  if (!/^[a-f0-9]{40}$/.test(field("LIA-commit"))) problems.push("LIA-commit (40-hex SHA)");
  const digest = createHash("sha256").update(key).digest("hex");
  if (field("Key-sha256").toLowerCase() !== digest)
    problems.push("Key-sha256 (sha256 of this key)");
  if (problems.length > 0) {
    throw new Error(
      `PRELOGIN_TELEMETRY_ARMED.md is missing or has invalid: ${problems.join(", ")}. ` +
        "A marker signed for another key does not arm this one.",
    );
  }
}

function readMarker(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
}

/** Throws on any invalid or half-armed input; returns `{ key, url }` (both "" = disarmed). */
export function validateTarget(env, allowedHosts) {
  const key = (env.SHEEPIT_PUBLIC_TELEMETRY_KEY ?? "").trim();
  const rawUrl = (env.SHEEPIT_PUBLIC_TELEMETRY_URL ?? "").trim();
  if (!key && !rawUrl) return { key: "", url: "" };
  if (!key || !rawUrl) {
    throw new Error(
      "SHEEPIT_PUBLIC_TELEMETRY_KEY and SHEEPIT_PUBLIC_TELEMETRY_URL must be set together " +
        "(both, or neither).",
    );
  }
  if (!PUBLISHABLE_KEY.test(key)) {
    throw new Error(
      "SHEEPIT_PUBLIC_TELEMETRY_KEY must be a publishable key (lp_pub_/si_pub_ + 3-char slug + " +
        "64 hex); secret and dev keys are refused.",
    );
  }
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error("SHEEPIT_PUBLIC_TELEMETRY_URL is not a valid URL.");
  }
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port ||
    u.search ||
    u.hash ||
    u.pathname !== "/"
  ) {
    throw new Error(
      "SHEEPIT_PUBLIC_TELEMETRY_URL must be a bare https origin (no userinfo, port, path, query).",
    );
  }
  if (!allowedHosts.includes(u.hostname)) {
    throw new Error(
      `SHEEPIT_PUBLIC_TELEMETRY_URL host ${u.hostname} is not in telemetry-hosts.json ` +
        `(${allowedHosts.join(", ")}).`,
    );
  }
  return { key, url: u.origin };
}

export function bake(env, outPath, markerPath = ARMING_MARKER) {
  const { allowedHosts } = JSON.parse(readFileSync(join(here, "telemetry-hosts.json"), "utf8"));
  const target = validateTarget(env, allowedHosts);
  const armed = target.key !== "";
  if (armed) validateArming(target.key, readMarker(markerPath));
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(
    outPath,
    "// AUTOGENERATED by scripts/gen-telemetry-target.mjs — do not edit.\n" +
      `export const PRELOGIN_TARGET = { key: ${JSON.stringify(target.key)}, url: ${JSON.stringify(target.url)}, armed: ${armed} };\n`,
  );
  return { ...target, armed };
}

// Inlined (not scripts/lib/is-entry-point.mjs): a package-local script cannot import from root scripts/.
const isEntry = (() => {
  try {
    // A `file://` argv[1] (node --entry-url) is converted, not treated as a path that cannot exist.
    const argv1 = process.argv[1] ?? "";
    const script = argv1.startsWith("file:") ? fileURLToPath(argv1) : argv1;
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(script);
  } catch {
    return false;
  }
})();
if (isEntry) {
  try {
    bake(process.env, join(resolve(here, ".."), "src", "generated", "telemetry-target.ts"));
  } catch (err) {
    console.error(`gen-telemetry-target: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
