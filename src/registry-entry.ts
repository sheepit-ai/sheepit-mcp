/**
 * Public `@sheepit-ai/mcp/registry` entry: the tool registry without the stdio server.
 *
 * Importing the package main (`dist/index.js`) starts a stdio server as a side effect; this entry
 * has none, so another transport (the hosted HTTP one) can share the same tools unchanged.
 * Internal and unstable: it exists for Sheepit's own server, not as a customer-facing API.
 */

export { buildAllTools } from "./tools/registry.js";
export { buildDiscoveryTools } from "./tools/discovery.js";
export { createEnvironmentResolver } from "./lib/environments.js";
export { SERVER_INSTRUCTIONS } from "./instructions.js";
export { wrapUntrusted } from "./lib/untrust.js";
export { invokeTool, listedTool, type ToolInvocation } from "./lib/call-tool.js";
export { ApiError, interpretApiResponse, joinApiUrl } from "./lib/api-client.js";
export type { Tool, ToolAnnotations, ToolHandlerResult } from "./tools/define.js";
export type { ApiClient } from "./lib/api-client.js";
export type { EnvironmentResolver } from "./lib/environments.js";
