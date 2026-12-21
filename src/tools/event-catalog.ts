/**
 * `event_catalog_canonical` — returns the events GoaTech "understands"
 * out of the box (so they show up in pre-built dashboards and templates
 * without manual rework) merged with the project's own registered
 * EventSchema rows (the customer's custom events).
 *
 * The point: when the LLM is about to write `track("UserSignedUp")`, it
 * should call this tool first, see that the canonical name is
 * `signup_completed`, and use that instead. New name → goes into the
 * pre-built funnel template automatically. Wrong name → invisible to
 * every default dashboard.
 *
 * Catalog grain:
 *   - `system`     events emitted automatically by the SDK
 *                  (`$session_start`, `$page_view`, `$error`,
 *                  `$rage_click`, `$dead_click`, `$page_leave`,
 *                  `$app_install`, `$app_update` — the last two iOS-only today).
 *                  Customers do NOT emit these; the SDK does.
 *   - `auth`       customer-emit lifecycle events GoaTech's signup
 *                  template watches.
 *   - `funnel`     conversion events (course_viewed, course_enrolled,
 *                  module_completed, etc.) — these power the Funnel
 *                  archetype + retention widgets.
 *   - `commerce`   payment / checkout / subscription events.
 *   - `engagement` content / feature interaction events.
 *
 * Customer events: when called against a project that has registered
 * `EventSchema` rows, those merge in under `customer_events` so the
 * LLM sees what's already in use and avoids creating accidental
 * duplicates.
 *
 * The catalog is hand-curated in `canonical-events.ts` (moved out of this
 * file 2026-10-03, REFACTOR_PLAN F-99). Drift between that list and
 * what the dashboard templates actually query is a real problem — keep
 * them in lockstep. When you add a new template that watches a new event
 * name, add it there too.
 *
 * That warning was here and the drift happened anyway: the catalog advertised
 * `$pageview` while every SDK emits `$page_view`, so any widget an LLM built
 * from `event_catalog_canonical` silently queried an event that does not exist
 * (REPO_AUDIT_2026-08.md P0-5). `event-catalog-sdk-parity.test.ts` now checks
 * the `emitted_by_sdk: true` entries against the SDK sources mechanically —
 * a comment could not, and did not, hold this invariant.
 */

import { z } from "zod";
import type { ApiClient } from "../lib/api-client.js";
import { sanitizeUntrustedFields } from "../lib/untrust.js";
import { CANONICAL_EVENTS } from "./canonical-events.js";
import { type Tool, defineTool } from "./define.js";

// Customer-controlled string fields on EventSchema that round-trip via
// the structuredContent channel. `properties` is opaque JSON — see
// runtime walk below.
const CUSTOMER_EVENT_FIELDS = ["*.event_name", "*.description", "*.category"];

interface EventCatalogToolDeps {
  api: ApiClient;
}

interface CustomerSchemaEnvelope {
  data: Array<{
    event_name: string;
    description?: string | null;
    category?: string | null;
    status?: string | null;
    /** EventSchema.properties is JSON in Prisma — server returns whatever
     *  the customer registered. Treat as opaque from our side. */
    properties?: Record<string, unknown>;
  }>;
  pagination?: { cursor: string | null; has_more: boolean };
}

export function buildEventCatalogTools({ api }: EventCatalogToolDeps): Tool[] {
  return [
    defineTool({
      name: "event_catalog_canonical",
      title: "Sheepit canonical event catalog",
      description: [
        "Returns the events Sheepit understands out of the box (so they",
        "appear in pre-built dashboards / templates without manual rework)",
        "merged with the project's own registered custom events.",
        "",
        "Call this BEFORE writing any new `track()` / `client.track()` /",
        "`useTrack()` callsite — if a canonical event covers what you're",
        "about to emit, use the canonical name (e.g. `signup_completed`,",
        "not `UserSignedUp` or `signup_done`). Customers also benefit:",
        "their custom events show up under `customer_events` so you can",
        "match the convention they've already established.",
        "",
        "Filter to one category with `category` to avoid context bloat.",
      ].join(" "),
      inputSchema: z.object({
        category: z
          .enum(["system", "auth", "funnel", "commerce", "engagement"])
          .optional()
          .describe(
            "Optional filter. system events are SDK-auto-emitted (don't call track for these); auth/funnel/commerce/engagement are customer-emit.",
          ),
        include_customer_events: z
          .boolean()
          .optional()
          .default(true)
          .describe(
            "Include the project's registered EventSchema rows (set false if you only want the GoaTech canonical list).",
          ),
      }),
      async handler(input) {
        const filtered = input.category
          ? CANONICAL_EVENTS.filter((e) => e.category === input.category)
          : CANONICAL_EVENTS;

        let customerEvents: CustomerSchemaEnvelope["data"] = [];
        if (input.include_customer_events) {
          // Best-effort. If the project has no schemas yet, the endpoint
          // returns an empty list. If the call fails (network, role
          // gate), we still return the canonical list — the LLM gets
          // partial info rather than nothing.
          try {
            const res = await api.get<CustomerSchemaEnvelope>("/v1/events/schemas", {
              limit: 100,
            });
            customerEvents = res.data ?? [];
          } catch {
            customerEvents = [];
          }
        }

        const summary = [
          `${filtered.length} canonical events${input.category ? ` (category=${input.category})` : ""}.`,
          input.include_customer_events
            ? `${customerEvents.length} customer events registered in this project.`
            : "Customer events not requested.",
          "",
          "Naming rules: snake_case, past tense (course_viewed not view_course),",
          "no PascalCase (UserSignedUp), no spaces, no leading number. Property",
          "names follow the same convention.",
          "",
          "System events ($-prefixed) are SDK-auto-emitted — never call track()",
          "for these manually.",
        ].join("\n");

        // EventSchema rows are customer-controlled and reach the host
        // LLM via structuredContent. Strip dangerous code points from
        // every string field on every entry; the `properties` JSON blob
        // remains opaque (server validates the keys' regex, but values
        // could be anything — handled by the LLM as data).
        sanitizeUntrustedFields(customerEvents, CUSTOMER_EVENT_FIELDS);
        return {
          content: [{ type: "text", text: summary }],
          structuredContent: {
            canonical_events: filtered,
            customer_events: customerEvents,
            naming_rules: {
              regex: "^[a-z][a-z0-9_]{0,255}$",
              tense: "past",
              case: "snake_case",
              system_event_prefix: "$",
            },
          },
        };
      },
    }),
  ];
}
