/**
 * Read Sheepit credentials from `~/.sheepit/credentials.json` — the
 * same file populated by `sheepit login` (the Sheepit CLI). Sharing
 * the file means both surfaces (CLI + MCP) authenticate via a single
 * PKCE round-trip and stay in sync.
 *
 * Resolution order (highest → lowest):
 *   1. SHEEPIT_API_KEY env var (one-shot, no profile required)
 *   2. SHEEPIT_PROFILE env var (named profile from credentials.json)
 *   3. credentials.json `current` profile
 *
 * Throws a typed error with installation guidance when no credential
 * source is available — the MCP server's startup banner echoes this
 * message so Claude / Cursor users see "run sheepit login first."
 *
 * Note (rename wave): hard cutover from `~/.goatech/` + `GOATECH_*`.
 * No legacy fallback — configure `~/.sheepit/credentials.json` or
 * the `SHEEPIT_*` env vars instead.
 */

import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { assertApiUrl } from "./api-url-guard.js";

export interface ResolvedCredential {
  apiKey: string;
  apiUrl: string;
  profileName: string;
  /** `env`: the key came from SHEEPIT_API_KEY (no saved profile, so nowhere to keep a global
   *  environment). `file`: a saved profile. Decided here, never by the profile's NAME: a profile
   *  may legitimately be called `env` (`sheepit login --name env`). */
  source: "env" | "file";
  projectSlug?: string;
  /**
   * The profile's global sticky environment slug AS OF STARTUP, when the file held a valid one.
   * Informational only: tool calls read it live through `readStickyEnvironment`, so an
   * `environment_use` (here or `sheepit env use` in a terminal) after startup is seen.
   */
  environment?: string;
}

/**
 * Shape of one profile in credentials.json. Mirrors `Profile` in packages/cli/src/lib/profiles.ts;
 * this package cannot import it (no workspace dependencies), so a field added there is added
 * here by hand, in the same PR. `environment` is `unknown` on purpose: a bad stored value must
 * stay a NAMED problem (see `readStickyEnvironment`), not make the whole profile unreadable.
 */
export const profileSchema = z.object({
  apiKey: z.string(),
  apiUrl: z.string(),
  projectSlug: z.string().optional().catch(undefined),
  environment: z.unknown().optional(),
});

export const credentialsFileSchema = z.object({
  current: z.string().optional(),
  profiles: z.record(z.unknown()),
});

/** The API's slug rule (`environmentSlugSchema` in @goatech/shared); same copy as lib/environments.ts. */
const ENVIRONMENT_SLUG_RE = /^[a-z][a-z0-9-]{1,31}$/;

export function credentialsPath(): string {
  return join(homedir(), ".sheepit", "credentials.json");
}

export class MissingCredentialsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MissingCredentialsError";
  }
}

/**
 * Nothing is configured yet (no credentials file, or no profile selected in it). The server
 * starts anyway in unconfigured mode. Every OTHER `MissingCredentialsError` is a malformed
 * configuration and stays fatal (exit 2).
 */
export class NoCredentialsError extends MissingCredentialsError {
  constructor(message: string) {
    super(message);
    this.name = "NoCredentialsError";
  }
}

/**
 * Raised when SHEEPIT_API_KEY is set without SHEEPIT_API_URL.
 *
 * Kept verbatim in `packages/cli/src/lib/profiles.ts` rather than shared: this
 * package deliberately has NO workspace dependencies (see tsup.config.ts), so a
 * shared helper would have to be bundled or published. Change both together.
 */
const MISSING_API_URL_MESSAGE =
  "SHEEPIT_API_KEY is set but SHEEPIT_API_URL is not.\n\n" +
  "Set SHEEPIT_API_URL explicitly so the key cannot be sent to the wrong host:\n" +
  "  • Sheepit Cloud:  export SHEEPIT_API_URL=https://api.sheepit.ai\n" +
  "  • Self-hosted:    export SHEEPIT_API_URL=https://<your-install>/api\n" +
  "\nThis used to default to https://api.sheepit.ai, which silently sent a " +
  "self-hosted install's secret key to Sheepit's servers.";

/**
 * Validate an operator-supplied API URL before an `lp_` key is sent to it.
 * Mirrors `requireValidApiUrl` in packages/cli/src/lib/profiles.ts — see the
 * note there on why this package cannot share it. Userinfo is refused by
 * `assertApiUrl`: `https://sheepit.acme.internal@evil.example/api` parses with
 * host `evil.example`, and nothing is watching this path to read a warning.
 */
function requireValidApiUrl(raw: string | undefined): string {
  const value = raw?.trim();
  // Whitespace-only or zero-width is UNSET. `.trim()` misses U+200B, so the URL
  // parse is what closes it — and it must name the variable, not `Invalid URL`.
  if (!value) throw new MissingCredentialsError(MISSING_API_URL_MESSAGE);
  assertApiUrl(value, "SHEEPIT_API_URL", { make: (m) => new MissingCredentialsError(m) });
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new MissingCredentialsError(
      "SHEEPIT_API_URL is not a valid absolute URL.\n" +
        "Expected https://api.sheepit.ai (Sheepit Cloud) or https://<your-install>/api.",
    );
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new MissingCredentialsError("SHEEPIT_API_URL must start with http:// or https://.");
  }
  // An `lp_sec_` key is a bearer token replayed on every request; over http://
  // it is cleartext on the wire. `resolveLoginTargets` warns about exactly this
  // for --host/--url; the env path had no equivalent. Silent for loopback,
  // where setting up on the box itself is normal and safe.
  if (parsed.protocol === "http:") {
    const loopback = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(parsed.hostname);
    if (!loopback) {
      process.stderr.write(
        `⚠ SHEEPIT_API_URL uses http://, so your API key is sent in cleartext on every request to ${parsed.host}.\n`,
      );
    }
  }
  return value;
}

/**
 * "Nothing configured yet". A blank/whitespace `SHEEPIT_API_KEY` counts as unset (F4): MCP
 * registry clients render the optional variable as an empty field, and refusing to start there
 * hid the `sheepit_connect` path behind exit 2. `SHEEPIT_API_URL` without a key is still an
 * attempted-but-broken setup, so it stays fatal (exit 2).
 */
function noCredentials(message: string): MissingCredentialsError {
  if (process.env["SHEEPIT_API_URL"]?.trim()) {
    return new MissingCredentialsError(
      "SHEEPIT_API_URL is set but SHEEPIT_API_KEY is not. Set both, or unset SHEEPIT_API_URL " +
        "and run `sheepit login --device --no-input`.",
    );
  }
  return new NoCredentialsError(message);
}

export async function resolveCredentials(): Promise<ResolvedCredential> {
  // Env var fast path.
  // `.trim()` — see the identical note in `@sheepit-ai/cli` `lib/profiles.ts`. An untrimmed
  // key reaches `Authorization: Bearer ${...}` and 401s on every call with no diagnostic.
  const envKey = process.env["SHEEPIT_API_KEY"]?.trim();
  if (envKey) {
    const envUrl = process.env["SHEEPIT_API_URL"]?.trim();
    // 🔴 No default here, deliberately. This used to be
    // `process.env["SHEEPIT_API_URL"] ?? DEFAULT_API_URL`, which meant a
    // self-hosted operator who exported SHEEPIT_API_KEY in a script and left
    // SHEEPIT_API_URL unset sent their install's `lp_sec_` key to
    // api.sheepit.ai — our servers — with no error and no warning. An API key
    // is a bearer credential: the first request discloses it, so a warning
    // after the fact is not a control. There is no topology marker in the key
    // (`lp_{pub|sec}_{slug}_{hex}`), so we cannot infer the right host; the
    // operator must state it. `.trim()` is load-bearing: a whitespace-only
    // value is an unset value, and letting it through would hand `new URL()`
    // a string it rejects with an error naming neither variable. The credentials-FILE path below is unaffected —
    // it returns `profile.apiUrl` with no fallback and throws when absent.
    return {
      apiKey: envKey,
      apiUrl: requireValidApiUrl(envUrl),
      profileName: "env",
      source: "env",
    };
  }

  const path = credentialsPath();
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      const wanted = process.env["SHEEPIT_PROFILE"]?.trim();
      // An explicitly requested profile that cannot exist is misconfiguration, not "not logged in".
      if (wanted) {
        throw new MissingCredentialsError(
          `Profile "${wanted}" requested via SHEEPIT_PROFILE, but there is no credentials file at ${path}. Run \`sheepit login --device --no-input\`.`,
        );
      }
      throw noCredentials(
        `No Sheepit credentials at ${path}. Run \`npx @sheepit-ai/cli login --device --no-input --source mcp\` (\`sheepit login --device --no-input --source mcp\` if the CLI is installed): it prints a URL and a code for a person to approve, opens nothing on this machine, and saves the profile here.`,
      );
    }
    throw err;
  }

  const unparseable = () =>
    new MissingCredentialsError(
      `Couldn't parse ${path}. Re-run \`sheepit login --device --no-input\` to recreate it.`,
    );
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw unparseable();
  }
  const file = credentialsFileSchema.safeParse(json);
  if (!file.success) throw unparseable();
  const creds = file.data;

  const requested = process.env["SHEEPIT_PROFILE"]?.trim() || creds.current || "";
  if (!Object.hasOwn(creds.profiles, requested)) {
    if (requested === "" && Object.keys(creds.profiles).length === 0) {
      throw noCredentials(
        `No profile is selected in ${path}. Run \`sheepit login --device --no-input\` to add one.`,
      );
    }
    const available = Object.keys(creds.profiles).join(", ") || "(none)";
    throw new MissingCredentialsError(
      `Profile "${requested}" not found in ${path}. Available: ${available}. Run \`sheepit login --device --no-input\` to add a profile.`,
    );
  }
  const parsed = profileSchema.safeParse(creds.profiles[requested]);
  if (!parsed.success) {
    throw new MissingCredentialsError(
      `Profile "${requested}" in ${path} is incomplete (it needs apiKey and apiUrl). Run \`sheepit login --device --no-input\` to recreate it.`,
    );
  }
  const profile = parsed.data;
  const sticky = parseStickyValue(profile.environment);

  return {
    // Trimmed for the same reason as the CLI's file path — see `lib/profiles.ts`. Older
    // credentials.json files can carry whitespace around the key.
    apiKey: profile.apiKey.trim(),
    apiUrl: profile.apiUrl,
    profileName: requested,
    source: "file",
    projectSlug: profile.projectSlug,
    ...(sticky.kind === "set" ? { environment: sticky.slug } : {}),
  };
}

/** The global sticky environment of a profile, as it is on disk right now. */
export type StickyEnvironment =
  | { kind: "none" }
  | { kind: "set"; slug: string }
  /** Something is stored but is not a slug (a hand edit). Never read as "none": the user
   *  believes an environment is chosen, and silently reading Production is the one outcome
   *  this feature must not have. The CLI makes the same call (`readDefaultEnvironment`). */
  | { kind: "invalid" };

function parseStickyValue(raw: unknown): StickyEnvironment {
  if (raw === undefined) return { kind: "none" };
  const slug = z.string().regex(ENVIRONMENT_SLUG_RE).safeParse(raw);
  return slug.success ? { kind: "set", slug: slug.data } : { kind: "invalid" };
}

/**
 * The profile's global sticky environment, read fresh from disk (no cache): a tiny file, and a
 * `sheepit env use` in a terminal must reach an MCP server that is already running. NEVER
 * throws: a missing, unreadable or unparseable file is "no global", because a credentials
 * problem must not turn into a failed tool call (the API key itself was resolved at startup).
 * A key from `SHEEPIT_API_KEY` has no profile to hold one.
 */
export async function readStickyEnvironment(profileName: string): Promise<StickyEnvironment> {
  if (process.env["SHEEPIT_API_KEY"]?.trim()) return { kind: "none" };
  try {
    const file = credentialsFileSchema.safeParse(
      JSON.parse(await readFile(credentialsPath(), "utf8")),
    );
    if (!file.success || !Object.hasOwn(file.data.profiles, profileName)) return { kind: "none" };
    const profile = z
      .object({ environment: z.unknown().optional() })
      .safeParse(file.data.profiles[profileName]);
    return profile.success ? parseStickyValue(profile.data.environment) : { kind: "none" };
  } catch {
    return { kind: "none" };
  }
}

const looseFileSchema = z.object({ profiles: z.record(z.record(z.unknown())) }).passthrough();

/** The exact temp name both writers produce: `credentials.json.<pid>.<8 hex>.tmp`
 *  (packages/cli/src/lib/profiles.ts builds the same shape). */
const STALE_TEMP_RE = /^credentials\.json\.\d+\.[0-9a-f]{8}\.tmp$/;

/** Best-effort: remove temp files left by a crashed write, once a minute old. Only our exact
 *  temp shape, only regular files (never a directory or symlink), and one entry failing does
 *  not stop the rest. */
async function sweepStaleTemps(path: string): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(dirname(path));
  } catch {
    return; // Tidying is never worth failing a write.
  }
  for (const entry of entries) {
    if (!STALE_TEMP_RE.test(entry)) continue;
    try {
      const full = join(dirname(path), entry);
      const info = await lstat(full);
      if (info.isFile() && Date.now() - info.mtimeMs > 60_000) await rm(full, { force: true });
    } catch {
      // Next entry.
    }
  }
}

/** Test seam: runs after the merged file is staged and before the compare-and-rename. */
export interface StickyWriteHooks {
  beforeRename?: () => Promise<void>;
}

const WRITE_ATTEMPTS = 2;

/**
 * Set (slug) or remove (undefined) the profile's global sticky environment: the same field
 * `sheepit env use` writes. Changes only that one key, so other profiles and fields survive.
 * No lock (a shared CLI+MCP lock is queued): instead, immediately before the rename the file is
 * re-read and compared with the bytes the merge started from; if it changed (a concurrent
 * `sheepit logout` or `login`), the merge is redone from the fresh read, at most
 * WRITE_ATTEMPTS times, else refused, so a deleted profile's key is never written back.
 * Refuses, rather than overwrites, a file it cannot parse. Atomic, mode 0600, directory 0700,
 * stale temp files swept: the same hardening as `writeCredentials` in the CLI.
 */
export async function writeStickyEnvironment(
  profileName: string,
  slug: string | undefined,
  hooks: StickyWriteHooks = {},
): Promise<void> {
  if (process.env["SHEEPIT_API_KEY"]?.trim()) {
    throw new MissingCredentialsError(
      "This server was started with SHEEPIT_API_KEY, which has no saved profile to hold a default environment. Start it from a `sheepit login` profile instead.",
    );
  }
  const path = credentialsPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await sweepStaleTemps(path);
  for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt++) {
    let raw: string;
    let json: unknown;
    try {
      raw = await readFile(path, "utf8");
      json = JSON.parse(raw);
    } catch {
      throw new MissingCredentialsError(
        `Couldn't read ${path}. Re-run \`sheepit login --device --no-input\` to recreate it.`,
      );
    }
    const doc = looseFileSchema.safeParse(json);
    if (!doc.success || !Object.hasOwn(doc.data.profiles, profileName)) {
      throw new MissingCredentialsError(
        `Profile "${profileName}" not found in ${path}. Run \`sheepit login --device --no-input\`.`,
      );
    }
    const profile = doc.data.profiles[profileName] as Record<string, unknown>;
    if (slug === undefined) delete profile["environment"];
    else profile["environment"] = slug;

    const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify(doc.data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
      await hooks.beforeRename?.();
      if ((await readFile(path, "utf8").catch(() => null)) !== raw) {
        await rm(tmp, { force: true });
        continue;
      }
      await rename(tmp, path);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    await chmod(path, 0o600);
    await chmod(dirname(path), 0o700).catch(() => {});
    return;
  }
  throw new MissingCredentialsError(
    `${path} kept changing while saving (another \`sheepit\` command?). Nothing was saved; try again.`,
  );
}
