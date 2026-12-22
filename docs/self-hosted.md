# Connect the MCP server to a self-hosted (BYOC) Sheepit install

Sheepit also runs in your own cloud (Docker Compose, or Amazon ECS with a Terraform / OpenTofu module in preview): see https://www.sheepit.ai/self-hosted. The MCP server is the same package either way; what changes is the API it talks to.

## Two hosts, two audiences

A self-hosted install has two hostnames. The **SDK host** serves the app SDKs only. The **dashboard host** serves people and every tool: `sheepit login`, the MCP server, `sheepit codegen` and the server SDKs. Point the MCP server at the dashboard host, under `/api`:

```bash
SHEEPIT_API_URL=https://<dashboard host>/api
```

The API is routed under `/api/*` and the prefix is stripped: `/api/health` is liveness, `/api/v1/...` is the product API. Probing `/health` without the prefix returns a 404 from the web app, which reads exactly like a dead API.

## Option A: log in against your install

A saved profile does not aim `sheepit login`: without `--host` it targets Sheepit Cloud. Log in against your install with the device flow, then restart the MCP server:

```bash
npx @sheepit-ai/cli login --host https://<dashboard host> --device --no-input
```

The login writes `~/.sheepit/credentials.json`, which the MCP server reads at start. Pick one of several saved profiles with `SHEEPIT_PROFILE=<name>`.

## Option B: an API key in the server's environment

On CI or a headless machine, set a key and the URL in the environment the MCP server runs in (your client's `env` block or your shell). Both are required: `SHEEPIT_API_URL` has no default, so a self-hosted key cannot reach Sheepit Cloud by omission, and `SHEEPIT_API_KEY` without `SHEEPIT_API_URL` stops the server at startup with exit code 2.

```json
{
  "mcpServers": {
    "sheepit": {
      "command": "npx",
      "args": ["-y", "@sheepit-ai/mcp", "serve"],
      "env": {
        "SHEEPIT_API_URL": "https://<dashboard host>/api",
        "SHEEPIT_API_KEY": "lp_sec_..."
      }
    }
  }
}
```

A server key (`lp_sec_...`) never goes in client code. A project admin creates and revokes keys in the dashboard under Settings > API Keys.

## Telemetry: none to Sheepit from a server pointed at your install

Pre-login telemetry is silent on a self-hosted install: nothing goes to sheepit.ai when `SHEEPIT_API_URL` is set or the working directory's `sheepit.config.json` names an `apiUrl`, and the MCP server also sends nothing once it has a key or saved profile. Usage events go to your install. An MCP server with no key or profile yet cannot know your install, and an IDE often starts it outside the project: set `SHEEPIT_API_URL` or `SHEEPIT_TELEMETRY=0` in the MCP host's environment.

```bash
export SHEEPIT_TELEMETRY=0
```

## Feedback stays on the install

`feedback_submit` posts to the API this MCP server points at. On your own install it lands in your database, in the key's project, and never leaves the install; your admins read it with `feedback_list`.

```json
{ "name": "feedback_list", "arguments": {} }
```

To reach the vendor, use a hosted account: `SHEEPIT_API_URL=https://api.sheepit.ai` with that account's key.

## Install and operate questions, answered by the server

The server carries static self-host guides that need no credentials and no reachable install, so it answers install questions before there is anything to connect to:

```json
{ "name": "sheepit_help", "arguments": { "topic": "self_host_install" } }
```

| Topic                    | Covers                                                                             | Page                                                |
| ------------------------ | ---------------------------------------------------------------------------------- | --------------------------------------------------- |
| `self_host_install`      | images, required variables, reaching the API, the SDK listener, verifying          | [guide](reference/guides/self_host_install.md)      |
| `self_host_operate`      | registration, Redis, rejected events, dead-letter queue, backups, retention        | [guide](reference/guides/self_host_operate.md)      |
| `self_host_aws`          | ECS, RDS, ElastiCache, ALB, WAF in your AWS account                                | [guide](reference/guides/self_host_aws.md)          |
| `self_host_troubleshoot` | failure signatures: missing variables, `exec format error`, `/health` 404, no data | [guide](reference/guides/self_host_troubleshoot.md) |

## Version skew

When a newer MCP server talks to an older install, a tool whose route the install does not have yet answers `404` with code `UNKNOWN`, and the server adds: "the API has no such route — it may predate this tool. Check the version of the install SHEEPIT_API_URL points at."
