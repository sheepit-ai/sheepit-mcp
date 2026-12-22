# Troubleshooting the Sheepit MCP server

## The server shows as disconnected or failed to start

The server exits before serving any tool, so `sheepit_help` cannot diagnose this. Read your client's MCP log and look for lines tagged `[sheepit-mcp]`. The most common cause is credentials: `SHEEPIT_API_KEY` set without `SHEEPIT_API_URL` is refused at startup (exit code 2). Either set both, or run `sheepit login` and let the server read `~/.sheepit/credentials.json` instead.

```bash
npx @sheepit-ai/cli login --device --no-input --source mcp
```

## Every tool answers `NOT_CONFIGURED`

The server started with no credentials, so it runs in unconfigured mode. The result looks like this:

```json
{
  "error": {
    "code": "NOT_CONFIGURED",
    "message": "flag_list needs Sheepit credentials, and none are loaded in this session.",
    "remedy": "Call sheepit_connect for the sign-up URL and the login command."
  }
}
```

Call `sheepit_connect`; it takes no arguments and changes nothing. It returns the sign-up URL and the login command (the device login in an SSH, CI, container or sandboxed environment).

```json
{ "name": "sheepit_connect", "arguments": {} }
```

Credentials are read when the server starts: after `sheepit login`, restart the MCP server. If `sheepit_connect` reports `credentials_found: true` with `restart_required: true`, the login worked and only the restart is missing.

## 401: the key is missing, expired or revoked

A 401 from the API comes back with the hint "run `sheepit login --device --no-input` to re-authenticate, or set SHEEPIT_API_KEY." Log in again; a saved default environment survives the new login.

If a key leaked, a project admin revokes it in the dashboard (Settings > API Keys; no API key can revoke keys). If it is the project's only secret key, create a replacement first: the last one cannot be revoked. Then log in again to mint a new one.

## 403: the key lacks the role this call needs

A `sheepit login` key acts with the role of the person who logged in. A viewer can read but not create: `flag_create` needs the editor role, and kill switches (`flag_kill`, `flag_revive`) need admin. The hint reads "the current key lacks the role / scope this call needs — try a key with `admin` scope, or contact a project admin."

## The call read the wrong environment

A `sheepit login` key belongs to one project, and its own environment is Production: the default when nothing else names one. Which environment a call acts on, first match wins:

1. the call's own `environment` (a slug) or `environment_id`;
2. the global default saved with `environment_use` (or `sheepit env use` in a terminal; the CLI and the MCP server share it);
3. the key's own environment (Production), when the call sends nothing.

List the environments, the key's default and the one calls resolve to now:

```json
{ "name": "environment_list", "arguments": {} }
```

Pass a slug on the call, or save a default:

```json
{ "name": "environment_use", "arguments": { "environment": "dev" } }
```

```json
{ "name": "environment_use", "arguments": { "clear": true } }
```

The saved default is honoured by `insights_query`, `release_list`, `release_regressions`, `rule_list`, `user_flags_explain` and `experiment_create`. `release_health`, `rule_create`, `rule_update` and `campaign_create` ignore it: they use an environment only when the call names one, and without one `release_health` covers every environment and the writes apply to every environment.

Slugs differ per project (new projects get `dev` / `stg` / `prd`; older ones may use `production` / `staging`), so read them from the list. Passing both `environment` and `environment_id` is an error, and an unknown slug fails with the valid ones. An environment id from another project answers "that environment is not in this API key's project. Call `environment_list` for the valid ones." Every result names the environment it read.

## Several accounts or projects on one machine

`credentials.json` can hold several named profiles. Set `SHEEPIT_PROFILE=<name>` in the server's environment to pick one; without it the server uses the file's saved current profile.

## Other API errors

| Status              | What the server tells the assistant                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 404, code `UNKNOWN` | The API has no such route; it may predate this tool. Check the version of the install `SHEEPIT_API_URL` points at. |
| 429                 | Rate limit hit: back off and retry, respecting `Retry-After` if present.                                           |
| 503                 | The platform is degraded: retry shortly. If it persists, check `/health` on the API `SHEEPIT_API_URL` points at.   |
| other 5xx           | Server-side failure: safe to retry once.                                                                           |

## Arguments rejected

Every input is validated with Zod at request time, so an out-of-date client gets a structured error instead of silent drift. The [tool reference](reference/index.md) has each tool's input schema.

## Something else is broken

Record it without leaving the conversation; project admins read it with `feedback_list`:

```json
{ "name": "feedback_submit", "arguments": { "type": "bug", "message": "<what you found>" } }
```

Self-hosted installs: see [self-hosted.md](self-hosted.md) and the `self_host_troubleshoot` guide.
