/**
 * Single source inside the MCP package for the SDK pins and public docs URLs that
 * `sheepit_help` and the stack snippets hand to agents. `sdk-versions.guard.test.ts`
 * holds the two versions equal to the web docs constants (apps/web/src/components/docs/).
 */
export const SWIFT_SDK_VERSION = "0.16.0";
export const DOTNET_SDK_VERSION = "0.3.0";

export const DOCS_SITE_URL = "https://www.sheepit.ai";
export const LLMS_TXT_URL = `${DOCS_SITE_URL}/llms.txt`;
export const SDK_DOC_PLATFORMS = ["js", "react", "node", "swift", "dotnet"] as const;

export function sdkDocUrl(platform: (typeof SDK_DOC_PLATFORMS)[number], markdown = true): string {
  return `${DOCS_SITE_URL}/docs/sdks/${platform}${markdown ? ".md" : ""}`;
}
