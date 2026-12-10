/**
 * Environment selection for every tool that takes `environment_id` (0.6-B): resolves an
 * `environment` slug, checks an id against the key's project, and names the environment a
 * result was read from. `environment_list` (`tools/environments.ts`) shows the same directory.
 *
 * Reads two existing routes, so it works against any install since 2026-09-21:
 * `GET /v1/runtime/binding-scope` (the key's project + environment) and
 * `GET /v1/projects/:id/environments`. Both take a project member's secret key, which is
 * what `sheepit login` mints. A `dev` key can read neither. Only a slug needs the directory:
 * when it cannot be read, an id goes to the API unchecked and a default goes unnamed, so a
 * directory outage never fails a query the API would have answered.
 *
 * The directory is cached for the life of the process. Environments have no rename or delete
 * route, so a cached slug never goes stale; a miss refetches to pick up an environment created
 * since. Every fetch, good or failed, is throttled to one per MISS_REFRESH_MS (a failure is
 * remembered for that long), and a failed refetch keeps the directory it already had.
 *
 * Which environment a call acts on, first match wins (`select`):
 *   1. the call's own `environment` / `environment_id`   (`environment_id: null` = every one)
 *   2. the global sticky environment, a slug saved in the profile by `environment_use` or
 *      `sheepit env use` (`lib/credentials.ts`), read fresh on every call that reaches it
 *   3. nothing: the request carries no environment and the API applies the key's own
 *      (Production for a login key). Nothing set means a request byte-identical to before.
 * A login key holds no scope of its own; its environment is only the last-resort default.
 */

import { z } from "zod";
import { ApiError, type ApiClient } from "./api-client.js";
import { type StickyEnvironment } from "./credentials.js";
import { truncateUntrusted, wrapUntrusted } from "./untrust.js";
import type { ToolHandlerResult } from "../tools/define.js";

/** The API's own slug rule (`environmentSlugSchema` in @goatech/shared). */
const ENVIRONMENT_SLUG_RE = /^[a-z][a-z0-9-]{1,31}$/;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MISS_REFRESH_MS = 30_000;

/** The `environment` input every environment-taking tool accepts next to `environment_id`. */
export const environmentSlugField = z
  .string()
  .regex(ENVIRONMENT_SLUG_RE, "must be an environment slug such as `prd`")
  .describe(
    "Environment slug from `environment_list`. Each project names its own: new projects get `dev`, `stg`, `prd`; older ones may use e.g. `production`. Use this OR `environment_id`, not both.",
  );

export interface EnvironmentRef {
  id: string;
  name: string;
  slug: string;
  is_production: boolean;
}

export interface EnvironmentDirectory {
  project_id: string;
  /** The API key's own (default) environment: Production for a login key. It is only the
   *  last-resort default, what the API applies when nothing else names an environment. */
  default_environment_id: string;
  environments: EnvironmentRef[];
}

/**
 * Where a call reads or writes. `one.environment` is null only when the directory could not
 * be read: the id (or the key's default, when `send` is undefined) goes to the API unchecked.
 */
export type EnvironmentScope =
  | { kind: "one"; send: string | undefined; environment: EnvironmentRef | null }
  | { kind: "all" };

export type EnvironmentSelection =
  | { ok: true; scope: EnvironmentScope }
  | { ok: false; result: ToolHandlerResult };

/** What a tool does when the caller names no environment. */
export type EnvironmentDefault = "key" | "all" | "required";

export interface EnvironmentSelectionInput {
  environment_id?: string | null;
  environment?: string;
}

/** Per-call options for `select`. */
export interface EnvironmentSelectOptions {
  /** `false`: ignore the global sticky environment for this call; only the call's own value is
   *  sent. For `release_health`, whose API compares the query's environment with the release's. */
  sticky?: boolean;
}

/** The environment a call with no `environment` of its own acts on. */
export interface ActiveEnvironment {
  /** `global`: the saved sticky environment. `default`: the key's own. */
  source: "global" | "default";
  environment: EnvironmentRef | null;
  /** Set when the saved environment cannot be used; the text a tool call would fail with. */
  error?: string;
}

export interface EnvironmentResolver {
  directory(): Promise<EnvironmentDirectory>;
  /** The directory, refetched first if the last fetch is older than the throttle window. */
  current(): Promise<EnvironmentDirectory>;
  /** The scope for an environment id the API returned; never fails (unknown → unnamed). */
  scopeOf(id: string): Promise<EnvironmentScope>;
  select(
    input: EnvironmentSelectionInput,
    fallback: EnvironmentDefault,
    options?: EnvironmentSelectOptions,
  ): Promise<EnvironmentSelection>;
  /** What a call that names no environment resolves to right now (for `environment_list`). */
  active(): Promise<ActiveEnvironment>;
  /** The global sticky environment as it is on disk now; "none" when there is no source. */
  sticky(): Promise<StickyEnvironment>;
}

export interface EnvironmentResolverOptions {
  /** Where the global sticky environment is read from, called afresh by every `select` that
   *  reaches it (never cached here). Absent: there is no global, and only per-call values count. */
  sticky?: () => Promise<StickyEnvironment>;
}

const bindingScopeSchema = z.object({
  data: z.object({ project_id: z.string().uuid(), environment_id: z.string().uuid() }),
});

const environmentsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string().uuid(),
      name: z.string(),
      slug: z.string(),
      is_production: z.boolean().optional(),
    }),
  ),
});

/** A key that may not read the directory (a `dev` key), or an install without the route. A 401
 *  is not one: the key itself is dead, and the API error's re-login hint is the answer. */
function isUnreadable(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 403 || err.status === 404);
}

const SAVED_INVALID =
  "The default environment saved in this profile is not a valid environment slug (hand-edited?). " +
  "Set it again with `environment_use`, or drop it with `environment_use` and `clear: true` (or `sheepit env clear`).";

function failure(text: string): EnvironmentSelection {
  return { ok: false, result: { content: [{ type: "text", text }], isError: true } };
}

/** One environment as text. Name and slug are both chosen by people (a slug is merely
 *  slug-shaped), so they share one wrap: `<<<Production (prd)>>>`. */
export function environmentText(e: { name: string; slug: string }): string {
  return wrapUntrusted(`${truncateUntrusted(e.name, 64)} (${truncateUntrusted(e.slug, 40)})`, 120);
}

/** An environment id as text. Ids the API returned unvalidated are wrapped unless UUID-shaped. */
function idText(id: string): string {
  return UUID_RE.test(id) ? id : wrapUntrusted(id, 40);
}

function validList(dir: EnvironmentDirectory): string {
  return dir.environments.length === 0 ? "none" : dir.environments.map(environmentText).join(", ");
}

export function createEnvironmentResolver(
  api: ApiClient,
  options: EnvironmentResolverOptions = {},
): EnvironmentResolver {
  let good: { dir: EnvironmentDirectory; at: number } | null = null;
  let failed: { err: unknown; at: number } | null = null;
  let inflight: Promise<EnvironmentDirectory> | null = null;

  async function load(): Promise<EnvironmentDirectory> {
    const scope = bindingScopeSchema.safeParse(await api.get<unknown>("/v1/runtime/binding-scope"));
    if (!scope.success) throw new Error("Unexpected response from /v1/runtime/binding-scope.");
    const { project_id, environment_id } = scope.data.data;
    const list = environmentsSchema.safeParse(
      await api.get<unknown>(`/v1/projects/${encodeURIComponent(project_id)}/environments`),
    );
    if (!list.success) throw new Error("Unexpected response from the project's environment list.");
    return {
      project_id,
      default_environment_id: environment_id,
      environments: list.data.data.map((e) => ({
        id: e.id,
        name: e.name,
        slug: e.slug,
        is_production: e.is_production ?? false,
      })),
    };
  }

  /** One fetch at a time; each outcome is stamped when it completes, not when it starts. */
  function fetchNow(): Promise<EnvironmentDirectory> {
    inflight ??= load()
      .then(
        (dir) => {
          good = { dir, at: Date.now() };
          failed = null;
          return dir;
        },
        (err: unknown) => {
          failed = { err, at: Date.now() };
          throw err;
        },
      )
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  const within = (at: number) => Date.now() - at < MISS_REFRESH_MS;

  function directory(): Promise<EnvironmentDirectory> {
    if (good) return Promise.resolve(good.dir);
    if (failed && within(failed.at)) return Promise.reject(failed.err);
    return fetchNow();
  }

  async function current(): Promise<EnvironmentDirectory> {
    if (!good) return directory();
    if (within(good.at) || (failed && within(failed.at))) return good.dir;
    try {
      return await fetchNow();
    } catch {
      return good.dir;
    }
  }

  /** Look up, refetching once (throttled) when the directory has no match. */
  async function find(
    match: (e: EnvironmentRef) => boolean,
  ): Promise<{ dir: EnvironmentDirectory; env: EnvironmentRef | undefined }> {
    let dir = await directory();
    let env = dir.environments.find(match);
    if (!env) {
      dir = await current();
      env = dir.environments.find(match);
    }
    return { dir, env };
  }

  /** Never throws: a source that fails is "no global" (a missing or broken credentials file
   *  must not turn into a failed tool call). */
  async function readSticky(): Promise<StickyEnvironment> {
    if (!options.sticky) return { kind: "none" };
    try {
      return await options.sticky();
    } catch {
      return { kind: "none" };
    }
  }

  /** Resolve a slug against the directory. `saved`: the slug came from the global sticky
   *  environment rather than from the call, so the recovery text names `environment_use`. */
  async function bySlug(slug: string, saved: boolean): Promise<EnvironmentSelection> {
    const what = saved ? `your saved default environment \`${slug}\`` : `environment \`${slug}\``;
    const recover = saved
      ? " Change it with `environment_use`, or drop it with `environment_use` and `clear: true` (or `sheepit env clear`)."
      : "";
    let found: { dir: EnvironmentDirectory; env: EnvironmentRef | undefined };
    try {
      found = await find((e) => e.slug === slug);
    } catch (err) {
      // A dead key: the API error carries the `sheepit login` hint.
      if (err instanceof ApiError && err.status === 401) throw err;
      if (isUnreadable(err)) {
        return failure(
          `Cannot resolve ${what}: this API key cannot list the project's environments ` +
            `(${(err as ApiError).status}). Pass \`environment_id\` instead, or use a key from \`sheepit login\`.${recover}`,
        );
      }
      const why = err instanceof ApiError ? `HTTP ${err.status}` : "an unexpected response";
      return failure(
        `Could not read this project's environments to resolve ${what} (${why}). ` +
          `Retry shortly, or pass \`environment_id\` instead.${recover}`,
      );
    }
    if (!found.env) {
      return failure(
        `${saved ? `Your saved default environment \`${slug}\` is not` : `No environment \`${slug}\` in`} this project. Valid environments: ${validList(found.dir)}. ` +
          `Call \`environment_list\` for their ids.${recover}`,
      );
    }
    return { ok: true, scope: { kind: "one", send: found.env.id, environment: found.env } };
  }

  async function select(
    input: EnvironmentSelectionInput,
    fallback: EnvironmentDefault,
    opts: EnvironmentSelectOptions = {},
  ): Promise<EnvironmentSelection> {
    const { environment_id: id, environment: slug } = input;
    if (slug !== undefined && id !== undefined) {
      return failure(
        "Pass either `environment` (a slug) or `environment_id`, not both. `environment_list` shows both for each environment.",
      );
    }

    if (slug !== undefined) return bySlug(slug, false);

    if (id === null) return { ok: true, scope: { kind: "all" } };

    if (id !== undefined) {
      let found: { dir: EnvironmentDirectory; env: EnvironmentRef | undefined };
      try {
        found = await find((e) => e.id === id);
      } catch {
        return { ok: true, scope: { kind: "one", send: id, environment: null } };
      }
      if (!found.env) {
        return failure(
          `Environment ${id} is not in this project (the project this API key belongs to). ` +
            `Valid environments: ${validList(found.dir)}. Call \`environment_list\` for their ids, ` +
            "or pass `environment` with a slug.",
        );
      }
      return { ok: true, scope: { kind: "one", send: found.env.id, environment: found.env } };
    }

    if (opts.sticky !== false) {
      const saved = await readSticky();
      if (saved.kind === "invalid") return failure(SAVED_INVALID);
      if (saved.kind === "set") return bySlug(saved.slug, true);
    }

    if (fallback === "all") return { ok: true, scope: { kind: "all" } };
    if (fallback === "required") {
      return failure(
        "Name an environment: pass `environment` (a slug such as `prd`) or `environment_id`, or save a default with `environment_use`. Call `environment_list` to see them.",
      );
    }
    try {
      const dir = await directory();
      const env = dir.environments.find((e) => e.id === dir.default_environment_id) ?? null;
      return { ok: true, scope: { kind: "one", send: undefined, environment: env } };
    } catch {
      return { ok: true, scope: { kind: "one", send: undefined, environment: null } };
    }
  }

  async function scopeOf(id: string): Promise<EnvironmentScope> {
    if (!UUID_RE.test(id)) return { kind: "one", send: id, environment: null };
    try {
      const { env } = await find((e) => e.id === id);
      return { kind: "one", send: id, environment: env ?? null };
    } catch {
      return { kind: "one", send: id, environment: null };
    }
  }

  async function active(): Promise<ActiveEnvironment> {
    const saved = await readSticky();
    const picked = await select({}, "key");
    const source = saved.kind === "none" ? "default" : "global";
    if (!picked.ok) {
      const first = picked.result.content[0];
      return { source, environment: null, error: first && "text" in first ? first.text : "" };
    }
    return {
      source,
      environment: picked.scope.kind === "one" ? picked.scope.environment : null,
    };
  }

  return { directory, current, select, scopeOf, active, sticky: readSticky };
}

/** The environment as text: `<<<Production (prd)>>>`, or what is known of it. */
export function describeScope(scope: EnvironmentScope): string {
  if (scope.kind === "all") return "all environments";
  if (scope.environment) return environmentText(scope.environment);
  return scope.send ? `environment ${idText(scope.send)}` : "this API key's environment";
}

/** Names environment ids in a listing. Never fails: ids it cannot name stay ids. */
export async function environmentLabels(
  resolver: EnvironmentResolver,
): Promise<(id: string) => string | undefined> {
  try {
    const dir = await resolver.directory();
    const byId = new Map(dir.environments.map((e) => [e.id, e]));
    return (id) => {
      const environment = byId.get(id);
      return environment ? describeScope({ kind: "one", send: id, environment }) : undefined;
    };
  } catch {
    return () => undefined;
  }
}

/** `structuredContent.environment`: `{id, name, slug}`; null for every environment; name and
 *  slug null when the directory could not be read (id null too when the key's default was used
 *  or the id was not UUID-shaped). */
export function scopeStructured(
  scope: EnvironmentScope,
): { id: string | null; name: string | null; slug: string | null } | null {
  if (scope.kind === "all") return null;
  if (scope.environment) {
    return {
      id: scope.environment.id,
      name: truncateUntrusted(scope.environment.name, 64),
      slug: truncateUntrusted(scope.environment.slug, 40),
    };
  }
  return { id: scope.send && UUID_RE.test(scope.send) ? scope.send : null, name: null, slug: null };
}
