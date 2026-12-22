# Sheepit MCP documentation

The Sheepit MCP server lets Claude, Cursor, Codex or any MCP client drive a Sheepit project: feature flags, experiments, dashboards, insights queries, campaign measurement and release health. Sheepit measures; it never sends.

## Start here

- [Quickstart](quickstart.md): install per client, connect, first calls.
- [Troubleshooting](troubleshooting.md): startup failures, `NOT_CONFIGURED`, 401 / 403, picking the environment.
- [Self-hosted installs](self-hosted.md): point the server at your own install with `SHEEPIT_API_URL`.

## Reference (generated from the source)

- [Reference index](reference/index.md)
- Tools: every tool's arguments, input schema and example calls, one page per tool, grouped by area, under [reference/tools](reference/tools/README.md).
- Recipes: the `sheepit_quickstart` recipes, each naming the exact tool calls to chain, under [reference/recipes](reference/recipes/README.md).
- Guides: the `sheepit_help` topics (insights queries, SDK integration, event conventions, flag patterns, debugging, credentials, self-hosting) under [reference/guides](reference/guides/README.md).

`reference/` is written by `pnpm docs:gen` (`scripts/gen-docs.ts`) and checked by `src/tools/docs-generated.test.ts`; do not edit it by hand.

More: https://www.sheepit.ai/docs/mcp · https://www.sheepit.ai/llms.txt
