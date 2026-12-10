import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  emitHandoff,
  emitPrelogin,
  PRELOGIN_AGENT_NOTICE,
  PRELOGIN_NOTICE,
  PRELOGIN_PROPERTY_ALLOW_LIST,
  PRIVACY_NOTICE_URL,
  preloginActive,
  readTelemetryConsent,
  recordTelemetryConsent,
  telemetryOptedOut,
} from "./prelogin-telemetry.js";
import { PRELOGIN_TARGET } from "../generated/telemetry-target.js";

const target = { key: "lp_pub_dog_" + "a".repeat(64), url: "https://ingest.example/", armed: true };
let dir: string;
let cwd: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "sheepit-prelogin-"));
  cwd = await mkdtemp(join(tmpdir(), "sheepit-prelogin-cwd-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  await rm(cwd, { recursive: true, force: true });
});

function harness(env: NodeJS.ProcessEnv = {}) {
  const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
  const err: string[] = [];
  return {
    fetchImpl,
    err,
    deps: {
      env,
      target,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      configDir: dir,
      writeStderr: (s: string) => void err.push(s),
      stdoutIsTTY: true,
      stderrIsTTY: true,
      cwd,
    },
  };
}

describe("emitPrelogin", () => {
  it("sends only allow-listed property keys, and a fixed body shape", async () => {
    const h = harness({ CLAUDECODE: "1", HOME: "/Users/someone", PWD: "/secret/repo" });
    await emitPrelogin(
      { namespace: "cli", version: "9.9.9", agentHost: "claude_code", source: "mcp" },
      "login",
      "started",
      h.deps,
    );
    expect(h.fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = h.fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://ingest.example/v1/ingest");
    expect((init.headers as Record<string, string>)["authorization"]).toBe(`Bearer ${target.key}`);
    const body = JSON.parse(init.body as string);
    expect(Object.keys(body).sort()).toEqual(["batch", "context", "sent_at"]);
    expect(body.context).toEqual({ app: { namespace: "cli", version: "9.9.9" } });
    expect(Object.keys(body.batch[0]).sort()).toEqual(["event", "properties", "timestamp", "type"]);
    const keys = Object.keys(body.batch[0].properties);
    for (const k of keys) expect(PRELOGIN_PROPERTY_ALLOW_LIST as readonly string[]).toContain(k);
    expect(body.batch[0].properties).toMatchObject({
      agent_env: "claude_code",
      agent_host: "claude_code",
      cli_version: "9.9.9",
      source: "mcp",
      step: "login",
      outcome: "started",
    });
    // Nothing from the environment leaks into the payload.
    expect(init.body as string).not.toContain("/secret/repo");
    expect(init.body as string).not.toContain("someone");
  });

  it.each(["/etc/passwd", "acme_corp_ci", "agent_skill"])(
    "never sends a source outside cli | mcp (%s), even a slug-shaped one",
    async (source) => {
      const h = harness();
      await emitPrelogin(
        { namespace: "mcp", version: "1", source: source as never },
        "connect",
        "ok",
        h.deps,
      );
      const body = JSON.parse(
        (h.fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
      );
      expect(body.batch[0].properties).not.toHaveProperty("source");
    },
  );

  it("drops a source that is not slug-shaped and a step/outcome outside the enums", async () => {
    const h = harness();
    await emitPrelogin(
      { namespace: "mcp", version: "1", source: "/etc/passwd" as never },
      "connect",
      "ok",
      h.deps,
    );
    const body = JSON.parse(
      (h.fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(body.batch[0].properties).not.toHaveProperty("source");
    expect(body.batch[0].properties).not.toHaveProperty("cli_version");
    await emitPrelogin({ namespace: "mcp", version: "1" }, "whatever" as never, "ok", h.deps);
    await emitPrelogin({ namespace: "mcp", version: "1" }, "login", "/tmp/x" as never, h.deps);
    expect(h.fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["DO_NOT_TRACK=1", { DO_NOT_TRACK: "1" }],
    ["SHEEPIT_TELEMETRY=0", { SHEEPIT_TELEMETRY: "0" }],
    ["SHEEPIT_TELEMETRY=false", { SHEEPIT_TELEMETRY: "false" }],
    ["DO_NOT_TRACK=true", { DO_NOT_TRACK: "true" }],
    ["DO_NOT_TRACK=yes", { DO_NOT_TRACK: "yes" }],
    ["SHEEPIT_TELEMETRY=off", { SHEEPIT_TELEMETRY: "off" }],
    ["SHEEPIT_TELEMETRY=no", { SHEEPIT_TELEMETRY: "no" }],
    ["a padded, upper-cased value", { SHEEPIT_TELEMETRY: " FALSE " }],
  ])("%s suppresses the post and the notice", async (_n, env) => {
    const h = harness(env);
    await emitPrelogin({ namespace: "cli", version: "1" }, "login", "started", h.deps);
    expect(h.fetchImpl).not.toHaveBeenCalled();
    expect(h.err).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
  });

  it("sends nothing and prints nothing when no target is baked in", async () => {
    const h = harness();
    await emitPrelogin({ namespace: "cli", version: "1" }, "login", "started", {
      ...h.deps,
      target: { key: "", url: "" },
    });
    expect(h.fetchImpl).not.toHaveBeenCalled();
    expect(h.err).toEqual([]);
  });

  it("stays silent when SHEEPIT_API_URL points at another install", async () => {
    const h = harness({ SHEEPIT_API_URL: "https://sheepit.acme.internal/api" });
    await emitPrelogin({ namespace: "cli", version: "1" }, "login", "started", h.deps);
    expect(h.fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [
      "sheepit.config.json",
      "sheepit.config.json",
      '{"projectSlug":"p","apiUrl":"https://sheepit.acme.internal/api"}',
    ],
    ["a legacy .goatechrc", ".goatechrc", '{"apiUrl":"https://x.example/api"}'],
    ["an unparseable config (fails closed)", "sheepit.config.json", "{not json"],
  ])("stays silent when the cwd's %s names an apiUrl", async (_n, file, text) => {
    await writeFile(join(cwd, file), text);
    const h = harness();
    await emitPrelogin({ namespace: "mcp", version: "1" }, "session", "started", h.deps);
    expect(h.fetchImpl).not.toHaveBeenCalled();
    expect(h.err).toEqual([]);
  });

  it("first config file wins; an array root and an unreadable file fail closed", async () => {
    // sheepit.config.json has no apiUrl and is first, so the later .goatechrc's apiUrl is never read.
    await writeFile(join(cwd, "sheepit.config.json"), '{"projectSlug":"p"}');
    await writeFile(join(cwd, ".goatechrc"), '{"apiUrl":"https://x.example/api"}');
    const first = harness();
    await emitPrelogin({ namespace: "mcp", version: "1" }, "session", "started", first.deps);
    expect(first.fetchImpl).toHaveBeenCalledTimes(1);
    await writeFile(join(cwd, "sheepit.config.json"), "[]");
    const arr = harness();
    await emitPrelogin({ namespace: "mcp", version: "1" }, "session", "started", arr.deps);
    expect(arr.fetchImpl).not.toHaveBeenCalled();
    await rm(join(cwd, "sheepit.config.json"));
    await mkdir(join(cwd, "sheepit.config.json"));
    const dirAsFile = harness();
    await emitPrelogin({ namespace: "mcp", version: "1" }, "session", "started", dirAsFile.deps);
    expect(dirAsFile.fetchImpl).not.toHaveBeenCalled();
  });

  it("still sends when the cwd's config has no apiUrl", async () => {
    await writeFile(join(cwd, "sheepit.config.json"), '{"projectSlug":"p"}');
    const h = harness();
    await emitPrelogin({ namespace: "mcp", version: "1" }, "session", "started", h.deps);
    expect(h.fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("shows a notice that only reached a pipe once more on a terminal, then never again", async () => {
    const mcp = harness();
    await emitPrelogin({ namespace: "mcp", version: "1" }, "session", "started", {
      ...mcp.deps,
      stderrIsTTY: false,
    });
    expect(mcp.err).toEqual([PRELOGIN_NOTICE]);
    expect(await readFile(join(dir, "telemetry-notice"), "utf8")).toMatch(/ pipe\n$/);
    // Same machine, later: the CLI in a terminal. The marker is shared (same configDir).
    const cli = harness();
    await emitPrelogin({ namespace: "cli", version: "1" }, "login", "started", cli.deps);
    expect(cli.err).toEqual([PRELOGIN_NOTICE]);
    expect(await readFile(join(dir, "telemetry-notice"), "utf8")).toMatch(/ tty\n$/);
  });

  it("does not repeat once a terminal has seen it, in the same or a later process", async () => {
    const h = harness();
    await emitPrelogin({ namespace: "cli", version: "1" }, "login", "started", h.deps);
    expect(h.err).toEqual([PRELOGIN_NOTICE]);
    const later = harness();
    await emitPrelogin({ namespace: "mcp", version: "1" }, "session", "started", {
      ...later.deps,
      stderrIsTTY: false,
    });
    expect(later.err).toEqual([]);
  });

  it("states the country derivation in the notice", () => {
    expect(PRELOGIN_NOTICE).toMatch(/country from your IP address/);
  });

  it("shows the notice once, before the first post, and remembers it", async () => {
    const h = harness();
    await emitPrelogin({ namespace: "cli", version: "1" }, "login", "started", h.deps);
    await emitPrelogin({ namespace: "cli", version: "1" }, "login", "ok", h.deps);
    expect(h.err).toEqual([PRELOGIN_NOTICE]);
    expect(PRELOGIN_NOTICE).toContain("SHEEPIT_TELEMETRY=0");
    expect(PRELOGIN_NOTICE).toContain("DO_NOT_TRACK=1");
    expect(await readdir(dir)).toEqual(["telemetry-notice"]);
    expect(h.fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("never rejects when the network fails, and still resolves on a hang", async () => {
    const h = harness();
    const boom = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    await expect(
      emitPrelogin({ namespace: "cli", version: "1" }, "login", "error", {
        ...h.deps,
        fetchImpl: boom as unknown as typeof fetch,
      }),
    ).resolves.toBeUndefined();
    vi.useFakeTimers();
    try {
      const hang = vi.fn(
        (_u: unknown, init: RequestInit) =>
          new Promise((_r, rej) => {
            init.signal?.addEventListener("abort", () => rej(new Error("aborted")));
          }),
      );
      const p = emitPrelogin({ namespace: "cli", version: "1" }, "login", "error", {
        ...h.deps,
        fetchImpl: hang as unknown as typeof fetch,
      });
      await vi.advanceTimersByTimeAsync(1_600);
      await expect(p).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never throws on an unwritable config dir", async () => {
    const h = harness();
    await expect(
      emitPrelogin({ namespace: "cli", version: "1" }, "login", "ok", {
        ...h.deps,
        configDir: "/dev/null/nope",
      }),
    ).resolves.toBeUndefined();
    expect(h.fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("telemetryOptedOut", () => {
  it("is off by default and honors both switches", () => {
    expect(telemetryOptedOut({}, dir)).toBe(false);
    expect(telemetryOptedOut({ DO_NOT_TRACK: "1" }, dir)).toBe(true);
    expect(telemetryOptedOut({ SHEEPIT_TELEMETRY: "0" }, dir)).toBe(true);
    expect(telemetryOptedOut({ DO_NOT_TRACK: "0" }, dir)).toBe(false);
    expect(telemetryOptedOut({ SHEEPIT_TELEMETRY: "1" }, dir)).toBe(false);
    expect(telemetryOptedOut({ SHEEPIT_TELEMETRY: "" }, dir)).toBe(false);
  });

  it("a recorded `no` is an opt-out; a `yes` or no answer is not", () => {
    expect(readTelemetryConsent(dir)).toBeNull();
    recordTelemetryConsent("yes", dir);
    expect(readTelemetryConsent(dir)).toBe("yes");
    expect(telemetryOptedOut({}, dir)).toBe(false);
    recordTelemetryConsent("no", dir);
    expect(telemetryOptedOut({}, dir)).toBe(true);
  });
});

describe("arming gate (LIA § 5.1): nothing leaves an unarmed build", () => {
  it("a key and URL without `armed: true` send nothing and print nothing", async () => {
    for (const unarmed of [
      { key: target.key, url: target.url },
      { key: target.key, url: target.url, armed: false },
    ]) {
      const h = harness();
      const deps = { ...h.deps, target: unarmed };
      await emitPrelogin({ namespace: "cli", version: "1" }, "login", "started", deps);
      await emitHandoff({ namespace: "cli", version: "1" }, "url_printed", "ok", deps);
      expect(preloginActive(deps)).toBe(false);
      expect(h.fetchImpl).not.toHaveBeenCalled();
      expect(h.err).toEqual([]);
    }
    expect(await readdir(dir)).toEqual([]);
  });

  it("the default (baked) target sends nothing unless a marker-checked bake armed it", async () => {
    const h = harness();
    const { target: _t, ...deps } = h.deps;
    await emitPrelogin({ namespace: "cli", version: "1" }, "login", "started", deps);
    if (PRELOGIN_TARGET.armed !== true) expect(h.fetchImpl).not.toHaveBeenCalled();
  });

  it("a recorded `no` stops the post and the notice", async () => {
    recordTelemetryConsent("no", dir);
    const h = harness();
    await emitPrelogin({ namespace: "cli", version: "1" }, "login", "started", h.deps);
    expect(h.fetchImpl).not.toHaveBeenCalled();
    expect(h.err).toEqual([]);
  });
});

describe("the notice (Art 13 first layer)", () => {
  it("carries the full-notice URL, the controller, basis, retention and the objection route", () => {
    expect(PRIVACY_NOTICE_URL).toBe("https://www.sheepit.ai/privacy#developer-tools");
    expect(PRELOGIN_NOTICE).toContain(PRIVACY_NOTICE_URL);
    expect(PRELOGIN_NOTICE).toContain("GoaTech AI LLC");
    expect(PRELOGIN_NOTICE).toMatch(/Legitimate interest/);
    expect(PRELOGIN_NOTICE).toMatch(/90 days/);
    expect(PRELOGIN_NOTICE).toMatch(/Object or opt out/);
  });

  it("names a description for every allow-listed property (SF-1)", () => {
    const described: Record<(typeof PRELOGIN_PROPERTY_ALLOW_LIST)[number], RegExp> = {
      agent_env: /agent environment/,
      agent_host: /MCP client name/,
      cli_version: /tool and Node\.js versions/,
      node_version: /Node\.js versions/,
      platform: /OS/,
      source: /sign-in source/,
      flow: /flow/,
      step: /step/,
      outcome: /outcome/,
    };
    for (const p of PRELOGIN_PROPERTY_ALLOW_LIST) expect(PRELOGIN_NOTICE).toMatch(described[p]);
  });

  it("the agent-facing copy carries the same notice and the URL", () => {
    expect(PRELOGIN_AGENT_NOTICE).toContain(PRIVACY_NOTICE_URL);
    expect(PRELOGIN_AGENT_NOTICE).toContain("tell the user");
    expect(PRELOGIN_AGENT_NOTICE).not.toContain("[sheepit]");
  });
});

describe("emitHandoff ($agent_handoff)", () => {
  it("posts the event with allow-listed props only, and the same suppression as $prelogin_step", async () => {
    const h = harness({ CLAUDECODE: "1", PWD: "/secret/repo" });
    await emitHandoff(
      { namespace: "cli", version: "9.9.9", source: "mcp" },
      "callback",
      "orphaned_callback",
      h.deps,
    );
    const body = JSON.parse(
      (h.fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(body.batch[0].event).toBe("$agent_handoff");
    expect(body.batch[0].properties).toMatchObject({
      agent_env: "claude_code",
      source: "mcp",
      step: "callback",
      outcome: "orphaned_callback",
    });
    for (const k of Object.keys(body.batch[0].properties))
      expect(PRELOGIN_PROPERTY_ALLOW_LIST as readonly string[]).toContain(k);
    expect(JSON.stringify(body)).not.toContain("/secret/repo");

    for (const env of [
      { DO_NOT_TRACK: "1" },
      { SHEEPIT_TELEMETRY: "0" },
      { SHEEPIT_API_URL: "https://h.example" },
    ]) {
      const o = harness(env);
      await emitHandoff({ namespace: "cli", version: "1" }, "url_printed", "ok", o.deps);
      expect(o.fetchImpl).not.toHaveBeenCalled();
    }
  });

  it("carries the login flow and the device steps, and drops a flow outside device|pkce", async () => {
    const h = harness();
    await emitHandoff(
      { namespace: "cli", version: "1", flow: "device" },
      "device_result",
      "approved",
      h.deps,
    );
    await emitHandoff(
      { namespace: "cli", version: "1", flow: "other" as never },
      "device_code",
      "unavailable",
      h.deps,
    );
    const props = h.fetchImpl.mock.calls.map(
      (c) =>
        JSON.parse((c as unknown as [string, RequestInit])[1].body as string).batch[0].properties,
    );
    expect(props[0]).toMatchObject({ flow: "device", step: "device_result", outcome: "approved" });
    expect(props[1]).toMatchObject({ step: "device_code", outcome: "unavailable" });
    expect(props[1]).not.toHaveProperty("flow");
  });

  it("drops a step or outcome outside the vocabulary, and a $prelogin_step pair is not a handoff pair", async () => {
    const h = harness();
    await emitHandoff({ namespace: "cli", version: "1" }, "login" as never, "ok", h.deps);
    await emitHandoff(
      { namespace: "cli", version: "1" },
      "url_printed",
      "started" as never,
      h.deps,
    );
    expect(h.fetchImpl).not.toHaveBeenCalled();
  });
});
