# Quickstart: install the Sheepit MCP server

Let your AI assistant drive Sheepit: create and change feature flags, query events, build dashboards and check release health, in plain language. Works with Claude Code, Claude Desktop, Cursor, Codex and any MCP client that runs a stdio server.

- Package: [`@sheepit-ai/mcp`](https://www.npmjs.com/package/@sheepit-ai/mcp) (MIT)
- Runs on: Node 20 or later (`engines` in `package.json`)
- Web version of this page: https://www.sheepit.ai/docs/mcp

## 1. Install

Register the server with every AI client it finds. Without `--yes` it is a dry run that prints what it would change.

```bash
npx @sheepit-ai/mcp install          # dry run
npx @sheepit-ai/mcp install --yes    # apply
```

Name one client to configure it even when it is not detected yet:

```bash
npx @sheepit-ai/mcp install --yes --client=claude-code      # Claude Code (CLI / IDE extension)
npx @sheepit-ai/mcp install --yes --client=claude-desktop   # Claude Desktop
npx @sheepit-ai/mcp install --yes --client=cursor           # Cursor
npx @sheepit-ai/mcp install --yes --client=codex            # Codex
```

Claude Code also accepts its own command:

```bash
claude mcp add -s user sheepit -- npx -y @sheepit-ai/mcp
```

`install` is idempotent, backs up the existing config before writing, writes atomically and refuses to follow symlinks. An existing `sheepit` entry is kept unless you add `--force`. Codex gets a `[mcp_servers.sheepit]` table in `~/.codex/config.toml`; only that table's `command` and `args` are set.

### Or add it to your client by hand

```json
{
  "mcpServers": {
    "sheepit": {
      "command": "npx",
      "args": ["-y", "@sheepit-ai/mcp", "serve"]
    }
  }
}
```

## 2. Connect Sheepit

Restart your AI client and ask it to "connect Sheepit". The server works before you have an account: it starts in unconfigured mode, answers `sheepit_help` and `sheepit_quickstart`, and offers `sheepit_connect`, which returns the sign-up link and the login command for this machine. Every other tool answers `NOT_CONFIGURED` until you sign in.

To sign in from a terminal yourself:

```bash
npx @sheepit-ai/cli login --source mcp
```

In a sandboxed or remote environment (a cloud workspace, SSH, CI or a container), use the device login. It needs no browser on that machine: it prints a URL and a code, and a person approves the code at `/cli/device` on the Sheepit dashboard.

```bash
npx @sheepit-ai/cli login --device --no-input --source mcp
```

Credentials are read when the server starts: restart the MCP server once the login finishes. The same `~/.sheepit/credentials.json` powers both the CLI and the MCP server.

## 3. Check that it worked

Restart your AI client, then ask: "What Sheepit tools do you have?" The assistant should call `sheepit_help`:

```json
{ "name": "sheepit_help", "arguments": {} }
```

For a goal, ask for a recipe; each one names the exact tool calls to chain ([all recipes](reference/recipes/README.md)):

```json
{ "name": "sheepit_quickstart", "arguments": { "recipe": "add_first_flag" } }
```

Spanish is first-class: pass `"language": "es"` to either tool.

## 4. First calls

Things you can say once it is installed (from https://www.sheepit.ai/docs/concepts/mcp), and the tools that answer them:

| Say                                                | Tool                                                            |
| -------------------------------------------------- | --------------------------------------------------------------- |
| "What flags are on right now?"                     | `flag_list`                                                     |
| "How is release health for iOS 1.4.2?"             | `release_list`, `release_health`                                |
| "What was conversion yesterday vs the day before?" | `insights_query`                                                |
| "Did last night's deploy break anything?"          | `release_regressions`                                           |
| "Build me a dashboard of the signup funnel."       | `dashboard_materialize` or `dashboard_create` + `widget_create` |

Every write the assistant makes goes through the same audit log as a human change.

## CLI reference

```bash
sheepit-mcp serve                              # default: stdio MCP server
sheepit-mcp install                            # dry run: show what would change
sheepit-mcp install --yes                      # apply
sheepit-mcp install --force                    # overwrite an existing entry
sheepit-mcp install --client=claude-code       # (or claude-desktop | cursor | codex)
sheepit-mcp version
sheepit-mcp help
```

## On-demand tool loading (opt-in)

By default every tool is advertised. Set `SHEEPIT_MCP_LAZY_TOOLS=1` in the server's environment to advertise a small core set plus `search_tools` and `load_tool`; the rest stay callable and load their schemas on demand.

```bash
SHEEPIT_MCP_LAZY_TOOLS=1
```

## Telemetry

Before login, the unconfigured server (and `sheepit login`) can send Sheepit coarse `$prelogin_step` and `$agent_handoff` events with only these properties: `agent_env`, `agent_host`, `cli_version` (CLI only), `node_version`, `platform`, `source`, `flow`, `step` and `outcome`. Never a path, hostname, repository or package name, argument, or identifier. Sheepit derives a coarse country from your IP address. Full notice: https://www.sheepit.ai/privacy#developer-tools.

After login, coarse usage events (`$mcp_session_started`, `$mcp_tools_listed`, `$mcp_tool_invoked`, `$mcp_session_ended`) go to your own project; tool arguments, query bodies and customer data are never included. Turn both off in the environment the server runs in:

```bash
export SHEEPIT_TELEMETRY=0   # or: export DO_NOT_TRACK=1
```

Next: [tool reference](reference/index.md) · [troubleshooting](troubleshooting.md) · [self-hosted installs](self-hosted.md)
