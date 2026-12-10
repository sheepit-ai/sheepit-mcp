<!-- Logo: drop a centered wordmark/logo image here once the public mirror has an assets/ dir. -->
<div align="center">

# @sheepit-ai/mcp

_Let Claude Code, Claude Desktop, Cursor, and Codex drive your Sheepit project from the IDE._

[![npm version](https://img.shields.io/npm/v/@sheepit-ai/mcp)](https://www.npmjs.com/package/@sheepit-ai/mcp)
[![CI](https://github.com/sheepit-ai/sheepit-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/sheepit-ai/sheepit-mcp/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/@sheepit-ai/mcp)](./LICENSE)

</div>

A [Model Context Protocol](https://modelcontextprotocol.io) server that gives
your AI coding assistant direct control of your Sheepit project — campaign
measurement, flags, experiments, dashboards, releases, and insights queries — without
leaving the editor.

## Why it exists

Sheepit holds your flags, experiments, campaign measurement, and product
analytics (it measures campaigns you send from your own tools; it never sends). Acting on any of it normally means switching to the dashboard,
clicking through forms, and copying values back to your code. This server
removes that round-trip: the assistant already in your IDE reads and writes
Sheepit for you. One `sheepit login` authenticates both the CLI and this MCP
server, so there is no second key to manage and every action the assistant
takes is auditable.

## Example

After installing (below), restart your IDE and ask your assistant in plain
language:

> **You:** Register the "Fall Promo" campaign and show me how many signups arrived tagged with it.

The assistant calls `campaign_create` to register the key, tells you to tag
your own email links with `utm_campaign=fall_promo`, then calls
`insights_query` filtered on that UTM. The number is observational (what
arrived tagged with the key), not lift. Sheepit never sends email, push, SMS,
webhooks or ads.

> **You:** Did signups dip yesterday?

The assistant calls `insights_query` against your event stream and answers
with the number, no dashboard needed.

> **You:** Roll out the `new-checkout` flag to 10% of users.

The assistant calls `flag_get` to read the current state, then `flag_update`
to set the rollout.

## How it works

1. `sheepit login` runs a PKCE OAuth flow in your browser and writes
   `~/.sheepit/credentials.json`.
2. `sheepit-mcp install` writes an MCP server entry into your IDE's config
   file (backing up the existing file first).
3. You restart your IDE. It launches `sheepit-mcp serve` over stdio.
4. The server reads `~/.sheepit/credentials.json` (or `SHEEPIT_API_KEY` **and**
   `SHEEPIT_API_URL` from the environment — the URL has no default, so a
   self-hosted key cannot reach Sheepit Cloud by omission) and authenticates to
   the Sheepit API.
   **Before you have logged in** the server still starts, in unconfigured mode: it
   advertises `sheepit_help`, `sheepit_quickstart` (static content, no
   credentials needed) and `sheepit_connect`, which returns the sign-up URL and
   the login command (in an SSH, CI, container or sandboxed environment it recommends `sheepit login --device --no-input --source mcp`, which opens nothing there). Every other tool answers a `NOT_CONFIGURED` result
   (`error.code`, `message`, `remedy`). Credentials are read at start: after
   `sheepit login`, restart the server. Credentials that exist but are
   malformed (for example `SHEEPIT_API_KEY` without `SHEEPIT_API_URL`) still stop
   the server with exit code 2. Unconfigured sessions send only the coarse pre-login event described
   under Telemetry and opt-out.
5. The assistant calls `tools/list` and discovers every available tool. New
   sessions should call `sheepit_help` first for an overview.
6. When you ask for something, the assistant calls the matching tool. Every
   input is validated with Zod at request time, so an out-of-date client gets
   a structured error instead of silent drift.

## Install

Three commands. The first two are real, published packages
(`@sheepit-ai/cli`, `@sheepit-ai/mcp`).

```bash
# 1. One-time OAuth login (opens your browser); --source mcp marks the key as MCP-originated
npx @sheepit-ai/cli login --source mcp

# 2. Write the MCP entry into your IDE config.
#    The first command is a dry run; the second applies it.
npx @sheepit-ai/mcp install
npx @sheepit-ai/mcp install --yes

# 3. Restart your IDE, then ask: "what can I do with Sheepit?"
```

`install` configures every supported client it detects on your machine — a
client counts as detected when its config directory exists (`~/.claude.json`
or `~/.claude/`, Claude Desktop's app-support folder, `~/.cursor/`,
`~/.codex/`). Clients it does not detect are listed as `not detected` and left
alone. To target one explicitly (this installs even if it is not detected yet):

```bash
npx @sheepit-ai/mcp install --yes --client=claude-code      # Claude Code (CLI / IDE extension)
npx @sheepit-ai/mcp install --yes --client=claude-desktop   # Claude Desktop
npx @sheepit-ai/mcp install --yes --client=cursor           # Cursor
npx @sheepit-ai/mcp install --yes --client=codex            # Codex
```

Claude Code is installed at user scope (`~/.claude.json` — the same place
`claude mcp add -s user` writes), so Sheepit is available in all your
projects. Start a new Claude Code session to pick it up. (Note: `~/.claude.json`
also holds Claude Code's own state, so the safety backup written before any
change can be large; quit Claude Code before `--yes` for the cleanest result.)

Codex reads MCP servers from `~/.codex/config.toml`, so `install` adds a
`[mcp_servers.sheepit]` table there. It only ever sets that table's `command`
and `args` (with `--force` if they differ); your own keys in it — an
`[mcp_servers.sheepit.env]` table, `startup_timeout_sec` — and every other line
of the file are left exactly as they were. Before writing, `install` parses the
file and the result as TOML and refuses (changing nothing) if the file is not
valid TOML, or if the edit would change anything else — e.g. when `sheepit` is
declared inline or `mcp_servers` is an inline table; edit it by hand then.
Versions up to 0.5.0 wrote a `~/.codex/config.json` that Codex never reads; you
can delete it.

`install` is idempotent (re-running with the entry already present is a
no-op), backs up the existing config to `<path>.bak.<unix-ms>.<pid>.<rand>`
(mode 0600) before writing, writes atomically via tmp+rename, and refuses to
follow symlinks. Upgrading from a legacy `@goatech/mcp` install replaces the
old `mcpServers.goatech` entry with `mcpServers.sheepit` in place.

### CLI reference

```bash
sheepit-mcp serve                              # default — stdio MCP server
sheepit-mcp install                            # dry run: show what would change
sheepit-mcp install --yes                      # apply
sheepit-mcp install --force                    # overwrite an existing entry
sheepit-mcp install --client=claude-code       # (or claude-desktop | cursor | codex)
sheepit-mcp version
sheepit-mcp help
```

## Tools

Tools across 12 surfaces. The live count is generated from the source at build
time (`TOOL_COUNT` in `src/generated/build-meta.ts`) and shown by `sheepit_help`; it is
not hand-typed here. The per-surface Count column below is hand-maintained.

| Surface       | Count | Tools                                                                                                                                                                                                                           |
| ------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discovery     | 2     | `sheepit_help`, `sheepit_quickstart`                                                                                                                                                                                            |
| Projects/envs | 3     | `project_create`: new project, publishable keys returned once (hosted); `environment_list` — environments, the default and the resolved one; `environment_use` — set or clear the default                                       |
| Event catalog | 1     | `event_catalog_canonical`                                                                                                                                                                                                       |
| Groups        | 4     | `group_list`, `group_create`, `group_add_member`, `group_remove_member`                                                                                                                                                         |
| Campaigns     | 6     | `campaign_list` / `get` / `create` / `update` / `archive` / `results`                                                                                                                                                           |
| Dashboards    | 12    | `dashboard_list` / `get` / `create` / `update` / `delete` / `template_list` / `template_get` / `materialize`, `widget_create` / `update` / `delete`, `insights_query`                                                           |
| Experiments   | 9     | `experiment_list`, `experiment_get`, `experiment_create`, `experiment_update`, `experiment_results` (read-only readout), `experiment_flag_list` / `bind` / `update` / `unbind` (variant values per flag; unbind is destructive) |
| Flags         | 6     | `flag_list`, `flag_get`, `flag_create`, `flag_update`, `flag_kill` / `flag_revive` (kill switch per environment or `"all"`; admin role)                                                                                         |
| User served   | 1     | `user_flags_explain` — what an app user's devices are served per flag, and why (read-only; needs a secret key, a dev key gets 403)                                                                                              |
| Rules         | 3     | `rule_list`, `rule_create`, `rule_update` — one Rule sets many flags for the users it matches                                                                                                                                   |
| Releases      | 3     | `release_list`, `release_health`, `release_regressions`                                                                                                                                                                         |
| Feedback      | 3     | `feedback_submit`, `feedback_list`, `feedback_get` (list/get: project admins, or a dashboard-minted secret key)                                                                                                                 |

Start with `sheepit_help` for a guided overview, or `sheepit_quickstart` with
one of `measure_a_campaign`, `create_dashboard`, `analyze_signups`,
`ship_feedback` for a concrete step-by-step recipe.

### Choosing an environment

A `sheepit login` key belongs to one project, and its own environment is
**Production**: the default when nothing else names one. Nothing is chosen at
login, and the key is never limited to Production. Which environment a call
acts on, first match wins:

1. the call's own `environment` (a slug) or `environment_id`;
2. the global default saved with `environment_use` (or `sheepit env use` in a
   terminal: the same setting in `~/.sheepit/credentials.json`, so the CLI and
   this server share it);
3. the key's own environment (Production), when the call sends nothing.

With nothing saved and nothing passed, requests are the same as before. The
saved default is read on every call, so `sheepit env use dev` in a terminal
reaches an MCP server that is already running. `environment_use` with
`clear: true` (or `sheepit env clear`) drops it. The saved default is honoured by
`insights_query`, `release_list`, `release_regressions`, `rule_list`, `user_flags_explain` and
`experiment_create` (where it satisfies the required environment).
`release_health`, `rule_create`, `rule_update` and `campaign_create` ignore it:
they use an environment only when the call names one, and without one
`release_health` covers every environment and the writes apply to every
environment. To see the options, call `environment_list` and pass a slug as
`environment` to any tool that takes `environment_id`. Slugs differ per
project (new projects get `dev` / `stg` / `prd`; older ones may use
`production` / `staging`), so read them from the list. Passing both
`environment` and `environment_id` is an error, and an unknown slug fails with
the valid ones. Every result names the environment it read, e.g.
`0 events in Production (prd), <from> → <to>`.

Two extra meta-tools (`search_tools`, `load_tool`) appear only in on-demand
loading mode (below) and are excluded from the count.

## On-demand tool loading (experimental, opt-in)

By default the server advertises all tools, so their schemas load into your
assistant's context every session. Set `SHEEPIT_MCP_LAZY_TOOLS=1` to advertise
only a small core set plus two discovery tools (`search_tools`, `load_tool`);
the rest stay callable but load their schemas on demand, which cuts upfront
tool-schema context substantially. When the assistant needs a tool that is not
listed, it calls `search_tools` to find it and `load_tool` to fetch its
schema, then calls it by name.

```bash
SHEEPIT_MCP_LAZY_TOOLS=1   # advertise core + discovery tools only (default: off)
```

This is off by default while both modes are measured (the
`$mcp_tools_listed` event carries `lazy`, `advertised_count`, and
`schema_bytes`).

## Telemetry and opt-out

**Turn it all off** with either of these in the environment the server runs in (your IDE's
`mcpServers.sheepit.env`, or your shell). Every emit below then short-circuits to a no-op:

```bash
DO_NOT_TRACK=1          # the cross-vendor consoledonottrack.com convention (also true, yes, on)
SHEEPIT_TELEMETRY=0     # Sheepit-specific switch (also false, off, no)
```

Values are trimmed and case-insensitive.

**Before you log in** there is no project of yours, so the unconfigured server (and
`sheepit login`) can send Sheepit coarse `$prelogin_step` and `$agent_handoff` events with a
publishable key built into the package, only in a release armed with a signed arming record
(unarmed builds send nothing). Properties, and nothing else: `agent_env`, `agent_host` (the MCP
client, a fixed list or `other`), `cli_version` (CLI only), `node_version`, `platform`, `source`,
`flow`, `step` and `outcome`. Never a path, hostname, repository or package name, argument, or
identifier; a test fails on any other property. Sheepit derives a coarse country from your IP
address. Full notice: https://www.sheepit.ai/privacy#developer-tools.

stdout is the protocol and stderr usually lands in a log, so when the session can send these
events the notice also goes to your agent to relay: in the server `instructions` (the `initialize`
result, before any event) and once on the first tool result. It also goes to stderr once, recorded
in `~/.sheepit/telemetry-notice` (shared with the CLI). A `no` to the CLI's first-run question
(`~/.sheepit/telemetry-consent`) silences the server too. Nothing is sent when `SHEEPIT_API_URL`
is set, or when `sheepit.config.json` (or `.sheepitrc*`, `.goatechrc*`) in the server's working
directory has an `apiUrl`.

**After you log in**, the server emits coarse, non-PII usage events (`$mcp_session_started`,
`$mcp_tools_listed`, `$mcp_tool_invoked`, `$mcp_session_ended`) to your own project so you can see
how the MCP is used and where it fails. Events carry the tool name, success or failure, duration, a
coarse error code and the MCP client (`mcp_client_name`, a fixed list or `other`, and
`mcp_client_version`). They never carry your tool arguments, query bodies, or any customer data.
`$mcp_session_started` is sent when the host's `initialize` request arrives, since that is when the
client is known.

Telemetry never throws and never blocks your tool calls.

## FAQ

**Is this published?** Yes. `@sheepit-ai/mcp` is on npm (MIT-licensed; see
Versioning for the current line, and note that the `1.x` line is retired and deprecated). The `npx` commands above resolve against the real package.

**Where are the SDK setup docs?** Public, one page per SDK, for agents and
humans: <https://www.sheepit.ai/llms.txt> indexes them, and each SDK has a markdown
page such as <https://www.sheepit.ai/docs/sdks/swift.md>.

- SheepitKit `0.15.0`: pin it with `exact:` in Swift Package Manager.
- Sheepit.Sdk `0.3.0` (NuGet): server-side flag evaluation and analytics events
  (`Track`, `Identify`). See <https://www.sheepit.ai/docs/sdks/dotnet.md>.

`sheepit_help` carries the short install snippet and links the same pages.

**Which clients are supported?** Claude Code, Claude Desktop, Cursor, and Codex
out of the
box. The server speaks standard MCP over stdio, so any MCP-compatible client
can run `sheepit-mcp serve` with a manual config entry.

**Do I need a Sheepit account?** Yes. `sheepit login` authenticates against
your Sheepit project. The same credentials file powers both the CLI and this
server.

**Does it send my data anywhere?** Only coarse, non-PII usage events to your
own project, and you can turn those off (see Telemetry and opt-out). Tool
arguments and query results are never included.

**I'm on `@goatech/mcp`. How do I upgrade?** See
[Upgrading from `@goatech/mcp`](#upgrading-from-goatechmcp) below.

**Where's the source?** [github.com/sheepit-ai/sheepit-mcp](https://github.com/sheepit-ai/sheepit-mcp).

## Upgrading from `@goatech/mcp`

`1.0.0` (now on the retired `1.x` line — install `0.5.0` or later) renamed the
package from `@goatech/mcp` to `@sheepit-ai/mcp` as part of
the Sheepit product rebrand. The legal entity (GoaTech AI LLC) is unchanged;
the npm scope is the customer-facing brand. This is a hard cutover with no
legacy fallback:

| Was                                                           | Now                                                       |
| ------------------------------------------------------------- | --------------------------------------------------------- |
| Package `@goatech/mcp`                                        | `@sheepit-ai/mcp`                                         |
| Binary `goatech-mcp`                                          | `sheepit-mcp`                                             |
| Credentials `~/.goatech/credentials.json`                     | `~/.sheepit/credentials.json`                             |
| Env `GOATECH_API_KEY` / `GOATECH_PROFILE` / `GOATECH_API_URL` | `SHEEPIT_API_KEY` / `SHEEPIT_PROFILE` / `SHEEPIT_API_URL` |
| Tools `goatech_help` / `goatech_quickstart`                   | `sheepit_help` / `sheepit_quickstart`                     |
| Config key `mcpServers.goatech`                               | `mcpServers.sheepit`                                      |

To migrate:

1. Update your IDE config + any `npx` invocations to `@sheepit-ai/mcp`. Running
   `sheepit-mcp install --yes` detects and migrates the old `mcpServers.goatech`
   key automatically.
2. Move your credentials: `mv ~/.goatech/credentials.json
~/.sheepit/credentials.json`, or just re-run `sheepit login`.
3. Rename any `GOATECH_*` env vars to `SHEEPIT_*`. The old names are not honored
   as fallbacks.

Restarting your IDE re-discovers the new tool names from `tools/list`, so no
further client change is needed.

The API URL **did** change, on 2026-09-04: the default is now
`https://api.sheepit.ai`. You do not have to do anything — `api.goatech.ai`
is a second custom domain on the same service and stays live indefinitely,
so an existing `~/.sheepit/credentials.json` that stores the old host keeps
working unchanged.

What the rebrand did **not** change: your API keys and the legal entity name
(`GoaTech AI LLC`, used on invoices and contracts). Keys are still issued as
`lp_pub_*` / `lp_sec_*` and the rename left them untouched, so nothing in your
`.env` needs editing.

Should a later release start issuing keys under a different prefix as the
rebrand finishes, existing `lp_*` keys stay valid — they are accepted
indefinitely, with no sunset and no key rotation to plan for.

## Troubleshooting

**The server shows as disconnected / failed to start.** The server exits before
serving any tool, so `sheepit_help` cannot diagnose this — read the IDE's MCP
log and look for lines tagged `[sheepit-mcp]`. The most common cause is
credentials: `SHEEPIT_API_KEY` set without `SHEEPIT_API_URL` is refused at
startup (see Versioning below). Either set both, or run `sheepit login` and let
the server read `~/.sheepit/credentials.json` instead.

## Versioning

🔴 **This package is on `0.x`, and the version went DOWN.** As of `0.5.0`
(2026-09-09) every published Sheepit SDK is back below `1.0` until its API is
stable. `1.0.0`–`1.2.0` claimed a stability this surface did not have; that line
is **retired and receives no further releases**, and every `1.x` version is
deprecated on npm. **`2.0.0` is reserved for the first genuinely stable release.**

Two things that follow, and neither produces an error message:

- **A `^1.x` range can never resolve to `0.5.0`.** npm ranges do not cross a
  major boundary downward, so if you are pinned to `1.x` you are frozen — no
  updates, no warning. Re-pin to `^0.13.0`.
- **On `0.x`, every minor may break you.** `^0.13.0` is already locked to `0.13.x`,
  so a caret is safe; `0.14.0` is where the next breaking change is allowed to land.
  Breaking changes are called out in this README and the release notes — read
  them before upgrading a minor.

The most recent breaking change was `1.2.0` (on the retired line): `SHEEPIT_API_URL` became **required** whenever
`SHEEPIT_API_KEY` is used. It previously defaulted to `https://api.sheepit.ai`,
which meant a self-hosted operator who set only the key sent it to Sheepit
Cloud. If you use the env-var path, set both; the `~/.sheepit/credentials.json`
path is unaffected.

Tool inputs are validated with Zod at request time, so an out-of-date client
gets a structured error rather than silent drift.

## License

MIT. Copyright (c) 2026 GoaTech AI LLC. See [LICENSE](./LICENSE).
