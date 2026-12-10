/**
 * The file-safety half of `sheepit-mcp install`, shared by the JSON clients
 * (Claude Code / Claude Desktop / Cursor) and Codex's TOML: refuse symlinks,
 * detect a concurrent writer, back up with mode 0600, write atomically.
 * The reasoning for each guard lives with its callsite in `../install.ts`.
 */

import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  lstatSync,
  openSync,
  fsyncSync,
  closeSync,
  renameSync,
  unlinkSync,
  chmodSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";

/**
 * True when `path` is a symlink. `lstatSync` inspects the link itself;
 * `existsSync` / `copyFileSync` would follow it and could copy an arbitrary
 * target (e.g. `~/.ssh/id_rsa`) into our backup sidecar.
 */
export function isSymlink(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    // Race with the user deleting the file mid-call; the subsequent
    // read/write surfaces the real error.
    return false;
  }
}

export function readIfExists(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

export type SafeWriteOutcome = { ok: true } | { ok: false; detail: string };

/**
 * Write `payload` to `path` only if the file still holds `snapshot` (the
 * bytes the caller planned against; null = the file did not exist).
 * Backs the old file up to `<path>.bak.<unix-ms>.<pid>.<rand8>` (0600),
 * then writes via tmp + fsync + rename so a crash can never leave a
 * half-written config.
 */
export function safeWriteConfig(
  path: string,
  snapshot: string | null,
  payload: string,
): SafeWriteOutcome {
  mkdirSync(dirname(path), { recursive: true });

  // Optimistic concurrency: Claude Desktop / Cursor / Codex all touch
  // their config on quit / startup / settings-toggle.
  if (existsSync(path)) {
    let currentRaw: string;
    try {
      currentRaw = readFileSync(path, "utf8");
    } catch (err) {
      return { ok: false, detail: `couldn't re-read ${path}: ${(err as Error).message}` };
    }
    // `snapshot === null` means we planned against "no file": one that
    // appeared since is someone else's write, not ours to overwrite.
    if (currentRaw !== snapshot) {
      return {
        ok: false,
        detail: `${path} changed under us (likely your IDE wrote to it). Re-run install.`,
      };
    }
  }

  if (existsSync(path)) {
    const rand = randomBytes(4).toString("hex");
    const backup = `${path}.bak.${Date.now()}.${process.pid}.${rand}`;
    copyFileSync(path, backup);
    try {
      chmodSync(backup, 0o600);
    } catch {
      // Best-effort (Windows ACLs, exotic FS): a backup with default
      // perms is still strictly better than no backup.
    }
  }

  const tmp = `${path}.tmp.${Date.now()}.${process.pid}.${randomBytes(4).toString("hex")}`;
  const fd = openSync(tmp, "wx", 0o600);
  try {
    // `writeFileSync(fd, …)` loops until the whole payload is written.
    writeFileSync(fd, payload);
    fsyncSync(fd);
  } catch (err) {
    try {
      closeSync(fd);
    } catch {
      // ignore
    }
    try {
      unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw err;
  }
  closeSync(fd);
  renameSync(tmp, path);
  return { ok: true };
}
