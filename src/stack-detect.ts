/**
 * Best-effort stack detection. Reads the project root's `package.json`
 * to figure out which SDK + integration snippet the dogfooder needs.
 *
 * Conservative — never falsely claims a stack we can't see signal for.
 * "unknown" is the default; only known-good shapes get a specific
 * recommendation.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SWIFT_SDK_VERSION } from "./lib/sdk-versions.js";

export type StackKind = "nextjs" | "react" | "node-server" | "swift" | "unknown";

export interface DetectedStack {
  kind: StackKind;
  evidence: string;
  /** Path to the package.json we read (or null when not found). */
  manifestPath: string | null;
}

export function detectStack(cwd: string): DetectedStack {
  // Walk up at most 3 levels — enough to find the project root from a
  // nested sub-directory without hitting random unrelated trees.
  let dir = cwd;
  for (let i = 0; i < 4; i++) {
    const pkg = join(dir, "package.json");
    if (existsSync(pkg)) {
      return readManifest(pkg);
    }
    const parent = join(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }
  return { kind: "unknown", evidence: "no package.json found", manifestPath: null };
}

function readManifest(path: string): DetectedStack {
  let parsed: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as never;
  } catch {
    return { kind: "unknown", evidence: `${path} is not parseable JSON`, manifestPath: path };
  }
  const all: Record<string, string> = {
    ...(parsed.dependencies ?? {}),
    ...(parsed.devDependencies ?? {}),
  };

  // Detection priority — most specific signal first.
  if (all["next"]) {
    return { kind: "nextjs", evidence: `next ${all["next"]}`, manifestPath: path };
  }
  if (all["react"] && !all["next"]) {
    return { kind: "react", evidence: `react ${all["react"]}`, manifestPath: path };
  }
  if (all["fastify"] || all["express"] || all["koa"] || all["hono"]) {
    const evidence = ["fastify", "express", "koa", "hono"]
      .filter((dep) => all[dep])
      .map((dep) => `${dep} ${all[dep]}`)
      .join(", ");
    return { kind: "node-server", evidence, manifestPath: path };
  }
  return {
    kind: "unknown",
    evidence: "no Next.js / React / known Node-server dependency",
    manifestPath: path,
  };
}

export interface StackSnippet {
  title: string;
  install_command: string;
  integration_steps: string[];
  env_vars: Array<{ name: string; description: string }>;
}

const SNIPPETS: Record<Exclude<StackKind, "unknown">, StackSnippet> = {
  nextjs: {
    title: "Next.js detected",
    install_command: "npm install @sheepit-ai/react @sheepit-ai/sdk-js @sheepit-ai/server",
    integration_steps: [
      "1. Create app/providers.tsx with the SheepitProvider:",
      '   "use client";',
      '   import { SheepitProvider } from "@sheepit-ai/react";',
      "   export function Providers({ children }: { children: React.ReactNode }) {",
      "     return (",
      "       <SheepitProvider",
      "         config={{",
      "           apiKey: process.env.NEXT_PUBLIC_SHEEPIT_KEY!,",
      "           appVersion: process.env.NEXT_PUBLIC_APP_VERSION,",
      "         }}",
      "       >",
      "         {children}",
      "       </SheepitProvider>",
      "     );",
      "   }",
      "",
      "2. Wrap <body> in app/layout.tsx with <Providers>.",
      "",
      "3. Bake the build sha into NEXT_PUBLIC_APP_VERSION in next.config.ts:",
      "   env: { NEXT_PUBLIC_APP_VERSION: process.env.VERCEL_GIT_COMMIT_SHA }",
      "",
      "4. For server-side track / flag reads, call getSheepit() from",
      '   "@sheepit-ai/server/nextjs" (reads SHEEPIT_SECRET_KEY + SHEEPIT_API_URL).',
    ],
    env_vars: [
      {
        name: "NEXT_PUBLIC_SHEEPIT_KEY",
        description: "publishable key (lp_pub_*) — safe to ship in client bundle",
      },
      {
        name: "SHEEPIT_SECRET_KEY",
        description: "secret key (lp_sec_*) — server only, never NEXT_PUBLIC_",
      },
      {
        name: "SHEEPIT_API_URL",
        description:
          "API base URL. Sheepit Cloud: https://api.sheepit.ai. Self-hosted: https://<your-install>/api — set it or your key goes to Sheepit Cloud",
      },
      {
        name: "NEXT_PUBLIC_APP_VERSION",
        description: "build sha (next.config.ts injects from VERCEL_GIT_COMMIT_SHA)",
      },
    ],
  },
  react: {
    title: "React (non-Next.js) detected",
    install_command: "npm install @sheepit-ai/react @sheepit-ai/sdk-js",
    integration_steps: [
      "1. Wrap your app root with <SheepitProvider>:",
      '   import { SheepitProvider } from "@sheepit-ai/react";',
      "   <SheepitProvider",
      "     config={{",
      "       apiKey: import.meta.env.VITE_SHEEPIT_KEY,",
      "       appVersion: import.meta.env.VITE_APP_VERSION,",
      "     }}",
      "   >",
      "     <App />",
      "   </SheepitProvider>",
      "",
      "2. For Vite, set VITE_SHEEPIT_KEY + VITE_APP_VERSION in .env.local",
      "   (use VITE_APP_VERSION to inject the build sha at build time).",
    ],
    env_vars: [
      {
        name: "VITE_SHEEPIT_KEY",
        description: "publishable key — Vite-prefixed so it ships to the browser",
      },
      {
        name: "VITE_APP_VERSION",
        description: "build identifier (use git rev-parse HEAD or pkg version)",
      },
    ],
  },
  "node-server": {
    title: "Node server (Fastify / Express / Koa / Hono) detected",
    install_command: "npm install @sheepit-ai/server",
    integration_steps: [
      "1. At the top of your server bootstrap, BEFORE registering routes:",
      '   import { SheepitServer } from "@sheepit-ai/server";',
      "   export const sheepit = new SheepitServer({",
      "     apiKey: process.env.SHEEPIT_SECRET_KEY!,",
      "     apiUrl: process.env.SHEEPIT_API_URL,",
      '     appVersion: process.env["npm_package_version"] ?? "dev",',
      "   });",
      "",
      "2. Track auth / payment / enrollment events AFTER the DB write:",
      '   sheepit.track("signup_completed", { method: "email" }, user.id);',
      "",
      "3. Server-side flag reads:",
      '   const showNew = await sheepit.flag("show_new_pricing", { userId }, false);',
    ],
    env_vars: [
      {
        name: "SHEEPIT_SECRET_KEY",
        description: "secret key (lp_sec_*) — full project access; server only",
      },
      {
        name: "SHEEPIT_API_URL",
        description:
          "API base URL. Sheepit Cloud: https://api.sheepit.ai. Self-hosted: https://<your-install>/api. NOTE: the programmatic client reads `apiUrl` from its init options, NOT this variable — pass it explicitly or a self-hosted key goes to Sheepit Cloud",
      },
    ],
  },
  swift: {
    title: "Swift / iOS detected",
    install_command: "Add `SheepitKit` via Swift Package Manager",
    integration_steps: [
      "1. SPM: File → Add Package Dependencies → https://github.com/goatech-ai/sheepit-swift.git",
      `   → Exact Version "${SWIFT_SDK_VERSION}" (pin exactly while on 0.x), product SheepitKit.`,
      "2. Once, on app launch:",
      "   import SheepitKit",
      "   let sheepit = SheepitClient.create(config: .init(",
      '     apiKey: "lp_pub_...",',
      '     appVersion: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String',
      "   ))",
    ],
    env_vars: [],
  },
};

export function snippetFor(kind: StackKind): StackSnippet | null {
  if (kind === "unknown") return null;
  return SNIPPETS[kind];
}

export function renderStackBlock(detected: DetectedStack): string {
  if (detected.kind === "unknown") {
    return [
      "Stack detection: unknown (" + detected.evidence + ").",
      "",
      "If you're integrating into a Next.js / React / Node server, run:",
      "  npx @sheepit-ai/mcp install --yes  # from inside your project root",
      "and we'll surface stack-specific setup steps.",
      "",
    ].join("\n");
  }
  const snippet = snippetFor(detected.kind)!;
  const out: string[] = [];
  out.push(`Stack detection: ${snippet.title} (${detected.evidence}).`);
  out.push(``);
  out.push(`Install:`);
  out.push(`  ${snippet.install_command}`);
  out.push(``);
  out.push(`Integration:`);
  for (const step of snippet.integration_steps) out.push(`  ${step}`);
  if (snippet.env_vars.length > 0) {
    out.push(``);
    out.push(`Environment variables:`);
    for (const v of snippet.env_vars) {
      out.push(`  ${v.name}  — ${v.description}`);
    }
  }
  out.push(``);
  return out.join("\n");
}
