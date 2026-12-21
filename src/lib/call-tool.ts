/**
 * Run one tool call and shape its outcome, shared by the stdio server and the hosted HTTP
 * transport (`@sheepit-ai/mcp/registry`) so both format arguments errors, API errors and thrown
 * failures identically. Telemetry stays with the caller: `errorCode` is what it records.
 */

import { zodToJsonSchema } from "zod-to-json-schema";
import { ApiError, recoveryHint } from "./api-client.js";
import { conflictExisting, safeErrorCode } from "./conflict-existing.js";
import { classifyError, toolResultErrorCode } from "./track.js";
import { wrapUntrusted } from "./untrust.js";
import type { Tool, ToolHandlerResult } from "../tools/define.js";

export interface ToolInvocation {
  result: ToolHandlerResult;
  /** Undefined on success; a low-cardinality code otherwise. */
  errorCode?: string;
}

export async function invokeTool(tool: Tool, rawArguments: unknown): Promise<ToolInvocation> {
  const parsed = tool.inputSchema.safeParse(rawArguments ?? {});
  if (!parsed.success) {
    // Zod issue messages can echo received literal values verbatim (`Expected string, received
    // "..."`). Wrap with sentinel markers so a hostile input arg containing prompt-injection
    // text cannot escape into the host context.
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    return {
      result: {
        content: [{ type: "text", text: `Invalid arguments: ${wrapUntrusted(msg, 1000)}` }],
        isError: true,
      },
      errorCode: "invalid_arguments",
    };
  }
  try {
    const result = await tool.handler(parsed.data);
    return { result, errorCode: toolResultErrorCode(result) };
  } catch (err) {
    const errorCode = classifyError(err);
    // API + Zod error messages routinely echo customer-controlled input (duplicate-key
    // responses, validation failures). Treat them as untrusted at the boundary.
    if (err instanceof ApiError) {
      // A recovery hint per HTTP status + code gives the LLM a next action to suggest.
      const hint = recoveryHint(err.status, err.code, err.message, err.shareAboveRejected);
      const conflict = conflictExisting(err.status, err.extra);
      return {
        result: {
          content: [
            {
              type: "text",
              text:
                `Sheepit API error (${err.status} ${safeErrorCode(err.code)}): ` +
                wrapUntrusted(err.message, 1000) +
                (err.context ? `\n\n${err.context}` : "") +
                (conflict ? `\n\n${conflict.text}` : "") +
                (hint ? `\n\n${hint}` : ""),
            },
          ],
          ...(conflict
            ? {
                structuredContent: {
                  error: {
                    status: err.status,
                    code: safeErrorCode(err.code),
                    existing: conflict.existing,
                    truncated: conflict.truncated,
                  },
                },
              }
            : {}),
          isError: true,
        },
        errorCode,
      };
    }
    return {
      result: {
        content: [
          { type: "text", text: `Tool failure: ${wrapUntrusted((err as Error).message, 1000)}` },
        ],
        isError: true,
      },
      errorCode,
    };
  }
}

/** A tool as `tools/list` advertises it. */
export function listedTool(t: Tool): Record<string, unknown> {
  return {
    name: t.name,
    title: t.title,
    ...(t.annotations ? { annotations: t.annotations } : {}),
    description: t.description,
    inputSchema: zodToJsonSchema(t.inputSchema, { target: "openApi3" }) as Record<string, unknown>,
  };
}
