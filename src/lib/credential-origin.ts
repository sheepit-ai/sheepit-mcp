/**
 * What a tool error says about this server's own credentials (MCP-STALE-PROFILE-ERR): the
 * profile and file it loaded, the `sheepit login` command that re-creates it, and whether
 * credentials.json still selects what was loaded at start. Facts only; never a key, a URL's
 * userinfo or its query.
 */

import { readFile, stat } from "node:fs/promises";
import {
  credentialsFileSchema,
  credentialsPath,
  profileSchema,
  type ResolvedCredential,
} from "./credentials.js";

/** `origin + path` of an API URL for a message: never userinfo, query or fragment. */
export function displayApiUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return "the configured API URL";
    return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "the configured API URL";
  }
}

/** A profile name as one shell word: bare when it is plainly safe, else single-quoted. */
function shellWord(value: string): string {
  return /^[A-Za-z0-9._-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * The `sheepit login` command that re-creates this profile against the same install, using the
 * CLI's own flags (packages/cli/src/commands/auth.ts): `--host <origin>` when the API is served
 * at `<origin>/api` (the CLI derives `<origin>/api` from it), else `--url <api url>`; `--name`
 * keeps the profile name. Null when the URL cannot be shown safely.
 */
export function reloginCommand(
  creds: Pick<ResolvedCredential, "apiUrl" | "profileName">,
): string | null {
  const base = displayApiUrl(creds.apiUrl);
  if (base === "the configured API URL") return null;
  const target = base.endsWith("/api")
    ? `--host ${base.slice(0, -"/api".length)}`
    : `--url ${base}`;
  return `sheepit login --device --no-input ${target} --name ${shellWord(creds.profileName)}`;
}

/** Facts naming where this server's credential came from, plus the re-login command if any. */
export function describeCredentialOrigin(
  creds: Pick<ResolvedCredential, "apiUrl" | "profileName" | "source">,
): string {
  if (creds.source === "env") {
    return "This server's credentials come from the SHEEPIT_API_KEY and SHEEPIT_API_URL environment variables.";
  }
  const command = reloginCommand(creds);
  return (
    `Active profile: "${creds.profileName}" in ${credentialsPath()}.` +
    (command ? `\nTo sign in again: \`${command}\`, then restart the MCP server.` : "")
  );
}

/**
 * Detects a credentials file that no longer matches what this server loaded at start: the
 * selected profile is another one, or its apiUrl / apiKey changed, or it is gone. Credentials
 * are read once at start (a reload would have to rebuild every tool, its API client and its
 * per-project environment cache together), so the answer to a change is a restart, never a
 * partial reload that could pair a new key with an old host. The returned message carries
 * facts only and never a key. Cheap: re-parses the file only when its mtime or size moved.
 * A file that exists but cannot be read or parsed gives no verdict (null): the CLI writes it
 * atomically, so that is not a login, and it must not fail a tool call.
 */
export function createCredentialsDriftCheck(
  loaded: ResolvedCredential,
): () => Promise<string | null> {
  let stamp: string | null = null;
  let verdict: string | null = null;
  return async () => {
    if (loaded.source !== "file") return null;
    const path = credentialsPath();
    const restart = "Restart the MCP server to use the current credentials.";
    let raw: string;
    try {
      const info = await stat(path);
      const next = `${info.mtimeMs}:${info.size}`;
      if (next === stamp) return verdict;
      raw = await readFile(path, "utf8");
      stamp = next;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") return null;
      stamp = "missing";
      verdict = `${path} no longer exists; this server loaded profile "${loaded.profileName}" from it at start. ${restart}`;
      return verdict;
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      stamp = null;
      return null;
    }
    const file = credentialsFileSchema.safeParse(json);
    if (!file.success) {
      stamp = null;
      return null;
    }
    const requested = process.env["SHEEPIT_PROFILE"]?.trim() || file.data.current || "";
    const was = `profile "${loaded.profileName}" (${displayApiUrl(loaded.apiUrl)})`;
    if (requested !== loaded.profileName) {
      const entry = Object.hasOwn(file.data.profiles, requested)
        ? profileSchema.safeParse(file.data.profiles[requested])
        : null;
      const now = entry?.success
        ? `profile "${requested}" (${displayApiUrl(entry.data.apiUrl)})`
        : requested
          ? `profile "${requested}"`
          : "no profile";
      verdict = `The active profile in ${path} is now ${now}; this server loaded ${was} at start. ${restart}`;
      return verdict;
    }
    const entry = Object.hasOwn(file.data.profiles, requested)
      ? profileSchema.safeParse(file.data.profiles[requested])
      : null;
    if (!entry?.success) {
      verdict = `Profile "${loaded.profileName}" is no longer in ${path}; this server loaded it at start. ${restart}`;
      return verdict;
    }
    if (entry.data.apiUrl !== loaded.apiUrl) {
      verdict = `Profile "${loaded.profileName}" in ${path} now points at ${displayApiUrl(entry.data.apiUrl)}; this server loaded ${displayApiUrl(loaded.apiUrl)} at start. ${restart}`;
      return verdict;
    }
    if (entry.data.apiKey.trim() !== loaded.apiKey) {
      verdict = `Profile "${loaded.profileName}" in ${path} holds a different API key than the one this server loaded at start. ${restart}`;
      return verdict;
    }
    verdict = null;
    return verdict;
  };
}
