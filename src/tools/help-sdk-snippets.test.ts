/**
 * Guards the SDK code that `sheepit_help` / `sheepit_quickstart` and the
 * install-time stack snippets hand to an agent, which pastes it verbatim into
 * a customer's app. Every pattern below is a name that does NOT exist in the
 * published SDKs (sdk-js / react / server / SheepitKit) and once shipped here.
 */
import { describe, it, expect } from "vitest";
import { HELP_BODY_EN, QUICKSTART_BODY_EN } from "./help-content-en.js";
import { HELP_BODY_ES, QUICKSTART_BODY_ES } from "./help-content-es.js";
import { snippetFor } from "../stack-detect.js";
import { SWIFT_SDK_VERSION } from "../lib/sdk-versions.js";

const STALE: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bGoaTech[A-Z]\w*/, "pre-rename GoaTech* SDK identifier (GoaTechProvider / GoaTechServer)"],
  [/\bpublishableKey\b/, "no SDK config field is named publishableKey — it is apiKey"],
  [/\bsecretKey\s*:/, "SheepitServer takes apiKey, not secretKey"],
  [/await\s+Sheepit\.(create|init)\b/, "Sheepit.create / Sheepit.init are synchronous"],
  [/\.init\(\s*\{\s*secretKey/, "no static init({ secretKey }) exists on the server SDK"],
  [/Bundle\.main\.(version|shortVersionString)\b/, "Bundle has no version property"],
  [/api\.goatech\.ai/, "the documented API host is api.sheepit.ai"],
  [/\bsi_(pub|sec|dev)_/, "the API only accepts lp_* keys today"],
  [/\.package\([^)]*\bfrom:/, "SheepitKit must be pinned with exact: while on 0.x"],
  [/\bSheepitSDK\b/, "the SPM product is SheepitKit"],
  [/@sheepit-ai\/[\w-]+@\^?1\./, "the 1.x npm line is retired"],
  [/codegen:flags/, "the CLI command is `sheepit codegen`"],
  [/\bFlags\.[A-Z]\w*/, "codegen keys Flags by the raw snake_case flag key"],
  [/track\(\s*\{/, "track takes (eventName, properties?, userId?), not an object"],
  [
    /flag\(\s*["'][\w-]+["']\s*,\s*\{[^}]*defaultValue/,
    "flag()'s default is positional, not in the context object",
  ],
  [/identify\(\s*\{/, "identify takes (userId, traits?), not an object"],
];

// Every field of a stack snippet ships to the agent, not only the steps.
function renderSnippet(s: NonNullable<ReturnType<typeof snippetFor>>): string {
  return [
    s.title,
    s.install_command,
    ...s.integration_steps,
    ...s.env_vars.map((v) => `${v.name} ${v.description}`),
  ].join("\n");
}

const bodies: Array<[string, string]> = [
  ...Object.entries(HELP_BODY_EN).map(([k, v]): [string, string] => [`help/en/${k}`, v]),
  ...Object.entries(HELP_BODY_ES).map(([k, v]): [string, string] => [`help/es/${k}`, v]),
  ...Object.entries(QUICKSTART_BODY_EN).map(([k, v]): [string, string] => [
    `quickstart/en/${k}`,
    v,
  ]),
  ...Object.entries(QUICKSTART_BODY_ES).map(([k, v]): [string, string] => [
    `quickstart/es/${k}`,
    v,
  ]),
  ...(["nextjs", "react", "node-server", "swift"] as const).map((kind): [string, string] => [
    `stack-detect/${kind}`,
    renderSnippet(snippetFor(kind)!),
  ]),
];

describe("SDK snippets served to agents use the real SDK API", () => {
  for (const [where, text] of bodies) {
    it(`${where} carries no stale SDK name`, () => {
      const hits = STALE.filter(([re]) => re.test(text)).map(
        ([re, why]) => `${re.source} — ${why}: ${text.match(re)![0]}`,
      );
      expect(hits, where).toEqual([]);
    });
  }

  for (const [lang, body] of [
    ["en", HELP_BODY_EN.sdk_integration],
    ["es", HELP_BODY_ES.sdk_integration],
  ] as const) {
    it(`${lang}: sdk_integration shows the current entry points`, () => {
      expect(body).toContain("<SheepitProvider");
      expect(body).toContain("config={{");
      expect(body).toContain("Sheepit.init({");
      expect(body).toContain("new SheepitServer({");
      expect(body).toContain("SheepitClient.create(config: .init(");
      expect(body).toContain(`exact: "${SWIFT_SDK_VERSION}"`);
      expect(body).toContain("lp_pub_");
      expect(body).toContain("lp_sec_");
    });
  }
});
