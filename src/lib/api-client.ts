/**
 * Thin HTTP client for the Sheepit API. Every MCP tool funnels through
 * here so error shaping + auth header injection lives in one place.
 *
 * On 4xx / 5xx the server responds with `{ error: { code, message } }`;
 * we normalise that into an `ApiError` so tool handlers can re-raise a
 * crisp message that the LLM can read and explain to the user.
 */

import type { ResolvedCredential } from "./credentials.js";
import { describeCredentialOrigin } from "./credential-origin.js";
import { VERSION } from "../generated/build-meta.js";
import { assertApiUrl } from "./api-url-guard.js";

/**
 * Join a request path onto the configured API base URL, PRESERVING any base
 * path the base carries.
 *
 * 🔴 Deliberately not `new URL(path, base)`. A root-relative path resolves
 * against the ORIGIN and silently DISCARDS the base path:
 *
 *     new URL("/v1/flags", "https://h/api")  ->  "https://h/v1/flags"
 *
 * Hosted (`https://api.sheepit.ai`) has no base path, so that bug is invisible
 * there — and 100% fatal on a self-hosted install, which is served at
 * `<origin>/api` because Caddy routes `/api/*` to Fastify and strips the
 * prefix. Every MCP tool call landed on the Next.js dashboard and came back an
 * HTML 404, which reads as "bad key" or "API down", never as "wrong path".
 *
 * The CLI shipped and fixed the same defect; MCP reads the same
 * `~/.sheepit/credentials.json`, so an operator whose `sheepit login --host`
 * succeeded would still have had every MCP tool fail against that install.
 *
 * Exported ONLY so the test pins this implementation rather than a copy of it.
 */
export function joinApiUrl(base: string, path: string): string {
  // 🔴 Reject a fully-qualified URL passed as `path`. The old `new URL(path,
  // base)` silently accepted one and returned it with the base ignored;
  // concatenation cannot — it would build `https://h/api/https:/evil/x`, a
  // garbage path, with no error. No caller does this today, so this guards
  // against reintroducing it rather than fixing a live bug.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
    throw new Error(
      `API paths must be relative, got an absolute URL: ${path}. ` +
        `Set SHEEPIT_API_URL (or the profile's apiUrl) instead of passing a full URL.`,
    );
  }
  // Strip query / fragment / userinfo off the BASE before joining, matching
  // `url()` in packages/cli/src/lib/api.ts. Both clients read the same
  // `~/.sheepit/credentials.json`, so they must resolve a base identically or
  // the CLI works against an install while every MCP tool mis-routes.
  //
  // The CLI normalises these away at WRITE time (`normalizeOrigin` in
  // commands/auth.ts, which also warns the operator), but `SHEEPIT_API_URL`
  // bypasses that path entirely (credentials.ts) — and naive concatenation
  // does not ignore them the way `new URL(path, base)` did. A base of
  // `https://h/api?x` would otherwise fold the whole path into the query
  // string and every tool call would hit `/api` with a bogus query.
  // 🔴 APIURL-NONASCII: every MCP request is built here, so the guard runs here, before parsing:
  // non-ASCII (IDN-maps the host), a `%` in the authority (percent-decoded into another host), a
  // backslash, and userinfo (which used to be stripped, sending the key to the host after the `@`)
  // are refused. The message never echoes the base. The TRIMMED value is what is parsed.
  const trimmed = base.trim();
  assertApiUrl(trimmed, "Invalid API base URL: SHEEPIT_API_URL (or the profile's apiUrl)");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // `new URL` throws a bare "Invalid URL" that names nothing. The single most
    // likely operator typo — `localhost:18080` — does NOT land here at all: it
    // PARSES, reading `localhost:` as the scheme, and is caught by the protocol
    // check below. Same trap the CLI documents at commands/auth.ts:50-57.
    throw new Error(
      "Invalid API base URL: it is not an absolute URL. Set SHEEPIT_API_URL to an absolute origin, " +
        `e.g. https://sheepit.acme.internal/api`,
    );
  }
  // 🔴 Allowlist the scheme. `parsed.origin` is the literal string "null" for a
  // non-special scheme, so `file:///tmp/x` composed to "null/tmp/x/v1/flags" and
  // `blob:https://evil/x` composed to a string that PARSES, because blob's
  // pathname carries its own scheme. Neither is exploitable, but both falsify
  // "origin + pathname is always a safe recomposition". `ws://h/api` was worse:
  // a perfectly valid URL that only failed later inside fetch as an opaque
  // network error. The CLI rejects non-http(s) for the same reason.
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(
      "API base URL must be http:// or https://. " +
        `A value like "localhost:18080" parses as the scheme "localhost:" — write ` +
        `https://localhost:18080 instead.`,
    );
  }
  const b = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  const rel = path.startsWith("/") ? path : `/${path}`;
  // 🔴 Reject dot-segment traversal. The absolute-URL guard above rejects the
  // LOUD way of leaving the base; this rejects the quiet one. Driven end-to-end
  // against a real listener during review: with a base of `http://h/api`, a path
  // of `/../v1/flags` reached `GET /v1/flags` and `/%2e%2e/dashboard` reached
  // `GET /dashboard` — both still carrying `Authorization: Bearer lp_sec_…`.
  //
  // On a BYOC install that is exactly the defect this function exists to close,
  // entered from the other side: Caddy routes `/api/*` to Fastify and everything
  // else to the Next.js dashboard, so a traversing path hands the operator's
  // secret key to the dashboard. Same origin, so not third-party disclosure —
  // but the wrong service, silently. `%2e` is checked because `new URL()`
  // normalises percent-encoded dot segments during resolution downstream.
  // 🔴 Blacklisting `..` alone was FALSIFIED in adversarial review. A backslash
  // slips straight past a `/`-split — `new URL()` converts `\` to `/` for
  // special schemes and THEN collapses the dots, so the escape happens one frame
  // later, downstream of the guard:
  //
  //     joinApiUrl("http://h/api", "/a/..\..\dashboard")
  //       -> "http://h/api/a/..\..\dashboard"      (guard saw no ".." segment)
  //     new URL(that).pathname  ->  "/dashboard"     (escaped, token attached)
  //
  // So reject the traversal PRIMITIVES, then assert the actual property rather
  // than trusting the blacklist. Percent-encoded forms are rejected unencoded
  // because a proxy may decode before routing: Caddy's `handle_path /api/*`
  // decides the service, so `%2f` reaching it as `/` re-opens the same hole.
  // No caller is affected — every interpolated path segment is a validated UUID
  // (verified across flags/campaigns/dashboards/experiments/
  // groups/releases), and query strings go through `searchParams`, never `path`.
  if (rel.includes("\\") || /%2e/i.test(rel) || /%2f/i.test(rel) || /%5c/i.test(rel)) {
    throw new Error(`API path must not contain encoded or escaped path separators, got: ${path}`);
  }
  const joined = `${b}${rel}`;
  // Positive containment: whatever the blacklist missed, the resolved path must
  // still live under the base path. This is the property; the checks above are
  // defence in depth for the encoded forms `new URL` leaves literal.
  const basePath = parsed.pathname.replace(/\/+$/, "");
  const resolvedPath = new URL(joined).pathname;
  if (
    rel.split("/").includes("..") ||
    (basePath !== "" && resolvedPath !== basePath && !resolvedPath.startsWith(`${basePath}/`))
  ) {
    throw new Error(`API path must not traverse outside the base path, got: ${path}`);
  }
  return joined;
}

/** The origin of `raw` for use in an error message, never its userinfo. */
function safeOrigin(raw: string): string {
  try {
    return new URL(raw).origin;
  } catch {
    return "the configured API URL";
  }
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra: Record<string, unknown>;
  /** True for a 400 VALIDATION_ERROR on a POST/PATCH under /v1/experiments whose body has a share_above metric. */
  readonly shareAboveRejected: boolean;
  /** Facts this client knows about its own configuration (never server text, never a secret);
   *  shown after the message, outside the untrusted-content markers. */
  readonly context: string;
  constructor(
    status: number,
    code: string,
    message: string,
    extra: Record<string, unknown> = {},
    shareAboveRejected = false,
    context = "",
  ) {
    super(message);
    this.context = context;
    this.shareAboveRejected = shareAboveRejected;
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/**
 * Given an API error's HTTP status + code, return a one-line recovery
 * hint naming the next action the LLM (or its user) should take.
 * Returns "" when no hint applies — caller renders the bare status+code
 * in that case.
 *
 * Hint hierarchy: status-code first (the easy 401/403/503/5xx cases),
 * then specific `code` enums (`feature_removed` tells an older client the
 * tool is gone; VALIDATION_ERROR shouldn't surface here because
 * Zod runs first at the boundary, but defended).
 */
export function recoveryHint(
  status: number,
  code: string,
  message = "",
  shareAboveRejected = false,
): string {
  if (shareAboveRejected) {
    return "Hint: This Sheepit API may not support metric_type share_above yet.";
  }
  // An environment id from another project. Insights answer it with a bare 403 FORBIDDEN, so
  // the status-only hint below sent the reader after a bigger key instead of the right id (0.6-B).
  if (
    code === "INVALID_ENVIRONMENT" ||
    (status === 403 && /does not belong to this project/i.test(message))
  ) {
    return "Hint: that environment is not in this API key's project. Call `environment_list` for the valid ones, then pass `environment` with a slug (e.g. `prd`) or one of their ids.";
  }
  if (status === 401) {
    return "Hint: run `sheepit login --device --no-input` to re-authenticate, or set SHEEPIT_API_KEY.";
  }
  if (status === 403) {
    return "Hint: the current key lacks the role / scope this call needs — try a key with `admin` scope, or contact a project admin.";
  }
  if (status === 503) {
    return "Hint: the platform is degraded — retry shortly. If this persists, check `/health` on the API this server points at (SHEEPIT_API_URL); on a self-hosted install, tell its operator.";
  }
  if (status === 410 && code === "feature_removed") {
    return "Hint: Sheepit no longer sends (email / push / SMS / webhooks / ads). Send from your own tool tagged with utm_campaign=<campaign key>, then measure with `insights_query`. Update @sheepit-ai/mcp to drop the removed tools.";
  }
  if (status === 404 && code === "UNKNOWN") {
    // Fastify's unmatched-route 404 carries no `{ error: { code } }`: the route itself is
    // missing, not the row. Typical: a newer MCP against an older self-hosted install.
    return "Hint: the API has no such route — it may predate this tool. Check the version of the install SHEEPIT_API_URL points at.";
  }
  if (status === 429) {
    return "Hint: rate limit hit — back off and retry; respect `Retry-After` if present.";
  }
  if (status >= 500) {
    return "Hint: server-side failure — safe to retry once. If it persists, check `/health` on the API this server points at (SHEEPIT_API_URL); on a self-hosted install, tell its operator.";
  }
  return "";
}

export interface ApiClient {
  get<T>(path: string, query?: Record<string, string | number | boolean | undefined>): Promise<T>;
  /** `opts.headers` adds request headers (e.g. `idempotency-key`); it cannot replace auth. */
  post<T>(path: string, body?: unknown, opts?: { headers?: Record<string, string> }): Promise<T>;
  patch<T>(path: string, body?: unknown): Promise<T>;
  put<T>(path: string, body?: unknown): Promise<T>;
  delete(path: string): Promise<void>;
}

/** True for a POST/PATCH under /v1/experiments whose body carries a metric with metric_type share_above. */
function sendsShareAbove(method: string, path: string, body: unknown): boolean {
  if ((method !== "POST" && method !== "PATCH") || !path.startsWith("/v1/experiments"))
    return false;
  const metrics = (body as { metrics?: unknown } | null | undefined)?.metrics;
  return (
    Array.isArray(metrics) &&
    metrics.some((m) => (m as { metric_type?: unknown } | null)?.metric_type === "share_above")
  );
}

const UNSAFE_KEYS: readonly string[] = ["__proto__", "constructor", "prototype"];

/**
 * Turn an API reply (status + body text) into the tool-facing result: the parsed JSON on 2xx, an
 * `ApiError` otherwise. Shared by the stdio client and the hosted transport's in-process adapter so
 * a tool sees one error shape whichever way it reached the API. 204 is handled by the caller.
 */
export function interpretApiResponse<T>(
  method: string,
  path: string,
  body: unknown,
  status: number,
  text: string,
): T {
  let parsed: unknown;
  try {
    parsed = text.length > 0 ? JSON.parse(text) : {};
  } catch {
    throw new ApiError(status, "INVALID_JSON", `API returned non-JSON: ${text.slice(0, 200)}`);
  }

  if (!(status >= 200 && status < 300)) {
    const errBody = parsed as { error?: { code?: string; message?: string } } & Record<
      string,
      unknown
    >;
    const code = errBody.error?.code ?? "UNKNOWN";
    const baseMsg = errBody.error?.message ?? `HTTP ${status}`;
    const msg = baseMsg;
    const shareAboveRejected =
      sendsShareAbove(method, path, body) && status === 400 && code === "VALIDATION_ERROR";
    // Null prototype + own keys only: a `__proto__` / `constructor` key in a hostile body must not reach the
    // prototype chain. Domain errors keep their detail INSIDE `error` (`error.existing`, `error.flag_key`).
    const extra: Record<string, unknown> = Object.create(null);
    const copy = (from: object, skip: readonly string[]): void => {
      for (const [k, v] of Object.entries(from)) {
        if (!skip.includes(k) && !UNSAFE_KEYS.includes(k)) extra[k] = v;
      }
    };
    copy(errBody, ["error"]);
    if (errBody.error !== null && typeof errBody.error === "object") {
      copy(errBody.error, ["code", "message"]);
    }
    throw new ApiError(status, code, msg, extra as Record<string, unknown>, shareAboveRejected);
  }

  return parsed as T;
}

export function createApiClient(creds: ResolvedCredential): ApiClient {
  // VERSION comes from `src/generated/build-meta.ts` (written by the
  // `prebuild` script before any other compile step). Pre-PR #345 we
  // read `process.env.npm_package_version`, which is undefined under
  // `node dist/index.js` (the standard bin entry-point) — so every
  // production invocation reported `sheepit-mcp/0.1.0` regardless of
  // actual version. MCP audit M9.
  const baseHeaders: Record<string, string> = {
    authorization: `Bearer ${creds.apiKey}`,
    "user-agent": `sheepit-mcp/${VERSION} node/${process.version} ${process.platform}`,
  };

  function buildUrl(path: string, query?: Record<string, string | number | boolean | undefined>) {
    const u = new URL(joinApiUrl(creds.apiUrl, path));
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined) continue;
        u.searchParams.set(k, String(v));
      }
    }
    return u.toString();
  }

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    query?: Record<string, string | number | boolean | undefined>,
    extraHeaders?: Record<string, string>,
  ): Promise<T> {
    const url = buildUrl(path, query);
    // Only send content-type when there's a body — Fastify rejects
    // empty-body requests with `content-type: application/json` set
    // (FST_ERR_CTP_EMPTY_JSON_BODY → 400). Bit us on dashboard_delete /
    // campaign_archive in prod even though every
    // unit test passed against a mocked api-client.
    const headers = {
      // Extra headers first: the credential and client identity below always win.
      ...extraHeaders,
      ...baseHeaders,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    };
    let resp: Response;
    try {
      resp = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      throw new ApiError(
        0,
        "NETWORK_ERROR",
        // 🔴 `creds.apiUrl`, not sanitised, put a proxy password into this string —
        // and index.ts surfaces `err.message` verbatim to the model as tool
        // output, so on a hosted model it leaves the machine. Log the origin.
        `Network error reaching ${safeOrigin(creds.apiUrl)}: ${(err as Error).message}`,
        {},
        false,
        // The profile, its file and the re-login command: a server started before a
        // `sheepit login` keeps the profile it loaded, and the reader needs to see which.
        describeCredentialOrigin(creds),
      );
    }

    if (resp.status === 204) {
      return undefined as T;
    }

    // A body cut off mid-read (connection reset after the status line) makes `text()` reject with
    // undici's bare `TypeError: terminated`. Report it as status 0, like NETWORK_ERROR: the reply
    // never arrived whole, so a write may have committed (every tool's "outcome unknown" path keys
    // on status 0), and a cut-off 401/403 must not earn a login or role hint it cannot back.
    let text: string;
    try {
      text = await resp.text();
    } catch {
      throw new ApiError(
        0,
        "RESPONSE_INCOMPLETE",
        `The API's reply (HTTP ${resp.status}) was cut off before it was fully read.`,
      );
    }
    return interpretApiResponse<T>(method, path, body, resp.status, text);
  }

  return {
    get: (path, query) => request("GET", path, undefined, query),
    post: (path, body, opts) => request("POST", path, body, undefined, opts?.headers),
    patch: (path, body) => request("PATCH", path, body),
    put: (path, body) => request("PUT", path, body),
    delete: (path) => request("DELETE", path).then(() => undefined),
  };
}
