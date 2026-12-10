/** Data only: the canonical event catalog consumed by the `event_catalog_canonical` tool handler (`event-catalog.ts`) and `event-catalog-sdk-parity.test.ts`. */

export interface CanonicalEvent {
  name: string;
  category: "system" | "auth" | "funnel" | "commerce" | "engagement";
  description: string;
  /** Properties GoaTech's default dashboards / archetypes / templates
   *  read. Listing them so the LLM emits the right keys; missing them
   *  doesn't break anything but makes the customer's data thinner in
   *  pre-built views. */
  recommended_properties: Array<{
    name: string;
    type: "string" | "number" | "boolean" | "object" | "array";
    description: string;
    optional?: boolean;
  }>;
  /** When (in customer code) this fires. */
  when_to_emit: string;
  /** True for events the SDK auto-fires; the customer should NOT call
   *  `track()` for these manually. */
  emitted_by_sdk?: boolean;
  /** Which SDK(s) actually emit this event. Omitted means "checked against every
   *  emitter root" (the historical, pre-iOS behavior) — set this for an event that is
   *  emitted by only SOME SDKs, so `event-catalog-sdk-parity.test.ts` searches only
   *  those platforms' sources rather than accepting a match anywhere in the monorepo.
   *  `$app_install` / `$app_update` are iOS-only today; forced into existence by that,
   *  not optional (DEVICE_CONTEXT_AND_AUDIENCE_ANALYTICS.md § 8, decision 10). */
  platforms?: Array<"web" | "react" | "server" | "ios">;
}

export const CANONICAL_EVENTS: CanonicalEvent[] = [
  // ── system (SDK auto-emits — customers do NOT call track() for these)
  {
    name: "$session_start",
    category: "system",
    description:
      "Fires once per session (30-min idle window) with this session's attribution snapshot as its properties; every event also carries the device's first-touch snapshot in `event_context.first_touch`. Powers DAU + acquisition templates.",
    recommended_properties: [
      { name: "utm_source", type: "string", description: "from URL", optional: true },
      { name: "utm_medium", type: "string", description: "from URL", optional: true },
      { name: "utm_campaign", type: "string", description: "from URL", optional: true },
      {
        name: "referrer",
        type: "string",
        description:
          "document.referrer as a path only: host in referrer_host, query and fragment dropped, id-like segments become `:id`",
        optional: true,
      },
      { name: "landing_page", type: "string", description: "first path of the session" },
    ],
    when_to_emit: "Auto: SDK fires on first event after session rollover.",
    emitted_by_sdk: true,
  },
  {
    name: "$page_view",
    category: "system",
    description: "SPA route change or initial load. Powers acquisition + funnel templates.",
    recommended_properties: [
      {
        name: "path",
        type: "string",
        description: "URL pathname; id-like segments become `:id`, never a query or fragment",
      },
      { name: "title", type: "string", description: "document.title", optional: true },
    ],
    when_to_emit: "Auto: SDK hooks into history events / Next.js router.",
    emitted_by_sdk: true,
  },
  {
    name: "$page_leave",
    category: "system",
    description:
      "Fires on tab close / navigation away. Carries time-on-page, max-scroll-depth, hidden-time, exit-kind. Powers Friction template.",
    recommended_properties: [
      {
        name: "path",
        type: "string",
        description:
          "pathname of the leaving page; id-like segments become `:id`, never a query or fragment",
      },
      { name: "time_on_page_ms", type: "number", description: "active time" },
      { name: "max_scroll_pct", type: "number", description: "0-100" },
      { name: "exit_kind", type: "string", description: "navigate | close | hidden" },
    ],
    when_to_emit: "Auto: SDK hooks into pagehide / visibilitychange.",
    emitted_by_sdk: true,
  },
  {
    name: "$rage_click",
    category: "system",
    description:
      "3+ clicks within 1s in a 50px radius — frustration signal. Powers Friction template.",
    recommended_properties: [
      { name: "target", type: "string", description: "tag#id.class — never inner text" },
      { name: "click_count", type: "number", description: "always >=3" },
    ],
    when_to_emit: "Auto: SDK installs document listener.",
    emitted_by_sdk: true,
  },
  {
    name: "$dead_click",
    category: "system",
    description:
      "Click on a non-interactive target with no preventDefault — likely missing handler.",
    recommended_properties: [{ name: "target", type: "string", description: "tag#id.class" }],
    when_to_emit: "Auto: SDK installs document listener.",
    emitted_by_sdk: true,
  },
  {
    name: "$error",
    category: "system",
    description:
      "An error, from one of three sources that share the name. (1) THE HOST APP CRASHED " +
      "OR THREW, captured automatically: uncaught error / unhandled rejection on web, " +
      "uncaught exception / unhandled rejection on server, a render error caught by the " +
      "ErrorBoundary on react. (2) THE HOST APP REPORTED A HANDLED ERROR on iOS, via " +
      "SheepitKit's captureError (0.7.0+): origin = app, type = handled. (3) THE SDK ITSELF " +
      "FAILED on iOS: SheepitKit's own performance-upload or crash-upload HTTP failures — " +
      "not device registration, not ingest — renamed from $sdk_error in SheepitKit 0.4.0: " +
      "origin = sdk, type = sdk_internal, plus source naming the subsystem. `type` is the " +
      "discriminator on every platform, but its VALUES differ per platform (see `type`); " +
      "iOS rows from SheepitKit before 0.7.0 have neither type nor origin, and are told " +
      "apart only by source (performance | crashes = SDK-internal). Handled (type = handled) " +
      "and SDK-internal errors do NOT count toward release health (error_rate, health_score, " +
      "alerts, auto-rollback) or error-free users, matching crash-free / stability metrics " +
      "elsewhere in the industry; release_health reports handled ones separately as " +
      "handled_errors. Powers the Errors & Health template, which charts every $error.",
    recommended_properties: [
      { name: "message", type: "string", description: "error message (truncated)" },
      { name: "stack", type: "string", description: "stack trace (truncated)", optional: true },
      { name: "component_stack", type: "string", description: "React errors only", optional: true },
      {
        name: "type",
        type: "string",
        description:
          "which failure shape fired: uncaught_error | unhandled_rejection (web), " +
          "uncaught_exception | unhandled_rejection (server), react_boundary (react), " +
          "handled | sdk_internal (iOS, SheepitKit 0.7.0+; absent on older iOS rows). " +
          "Filter on it before charting; the values are per platform.",
        optional: true,
      },
      {
        name: "origin",
        type: "string",
        description:
          "iOS only (SheepitKit 0.7.0+): app = reported by the host app via captureError, " +
          "sdk = SheepitKit's own internal failure. Filter origin = app for the app's " +
          "handled errors.",
        optional: true,
      },
      {
        name: "source",
        type: "string",
        description:
          "PLATFORM-DEPENDENT, do not chart across platforms: on iOS the SheepitKit " +
          "subsystem that failed (performance | crashes) — set ONLY on SDK-internal rows, " +
          "never on a captureError row, and the field the server's host-app error filter " +
          "excludes on; on web the script filename from the ErrorEvent.",
        optional: true,
      },
      {
        name: "error",
        type: "string",
        description: "iOS SDK-internal only: the Swift error's localizedDescription",
        optional: true,
      },
      {
        name: "platform",
        type: "string",
        description:
          'iOS SDK-internal rows only: always "ios". captureError (handled) rows carry no platform ' +
          "property — the platform and OS come from the event context; a platform key there is " +
          "the caller's own attribute",
        optional: true,
      },
      {
        name: "error_type",
        type: "string",
        description:
          "iOS handled only, when an error was passed: the module-qualified Swift type " +
          "(e.g. MyApp.CheckoutError, NSError)",
        optional: true,
      },
      {
        name: "error_description",
        type: "string",
        description:
          "iOS handled only, when an error was passed. NSError (and URLError, CocoaError, " +
          "POSIXError): '<domain> <code>: <text>'. NON-EMPTY userInfo: the userInfo description " +
          "(else failure-reason) value only when it is a string, else just '<domain> <code>'; " +
          "Foundation is never asked. EMPTY userInfo: POSIX via strerror_r ('NSPOSIXErrorDomain 2: " +
          "No such file or directory'); otherwise Foundation's localizedDescription (e.g. " +
          "'NSCocoaErrorDomain 4: The file doesn’t exist.') only when the class overrides neither " +
          "localizedDescription nor localizedFailureReason AND the domain is NSCocoaErrorDomain or " +
          "has no registered userInfoValueProvider, else '<domain> <code>' — so OSStatus and Mach " +
          "errors (Foundation registers its own provider there) carry no text. NSObject-rooted error " +
          "class: its type " +
          "name. Swift error with its own description: that description. Other Swift errors: " +
          "Swift's default shape " +
          "with associated values, e.g. declined(code: 51). Truncated to 500 chars",
        optional: true,
      },
      {
        name: "error_domain",
        type: "string",
        description: "iOS handled only, when an error was passed: the NSError domain",
        optional: true,
      },
      {
        name: "error_code",
        type: "number",
        description:
          "iOS handled only, when an error was passed: the NSError code (the case index " +
          "for a Swift enum)",
        optional: true,
      },
      {
        name: "suppressed_count",
        type: "number",
        description:
          "iOS handled only, when non-zero: repeats of this same error suppressed by the " +
          "SDK's 60-second dedup window before this one was sent",
        optional: true,
      },
      {
        name: "dropped_count",
        type: "number",
        description:
          "iOS handled only, when non-zero: errors of any kind dropped by the SDK's " +
          "30-per-60-seconds cap before this one was sent",
        optional: true,
      },
      {
        name: "attributes_truncated",
        type: "boolean",
        description:
          "iOS handled only, true when some caller attributes were dropped for a size limit " +
          "(50 attributes, 200 values, ~8 KB); absent otherwise",
        optional: true,
      },
      {
        name: "endpoint",
        type: "string",
        description: "iOS SDK-internal only: the SDK endpoint whose call failed, when it had one",
        optional: true,
      },
      {
        name: "status_code",
        type: "number",
        description:
          "iOS SDK-internal only: HTTP status of the failed SDK call (400 bad request, 429 " +
          "rate limited, …)",
        optional: true,
      },
      {
        name: "detail",
        type: "string",
        description:
          "iOS SDK-internal only: server-supplied detail on a 400, truncated to 500 chars",
        optional: true,
      },
    ],
    when_to_emit:
      "Auto: SDK BrowserErrorCapture (web) / uncaughtException (server) / ErrorBoundary " +
      "(React) / trackSDKError (iOS, SDK-internal). Manual on iOS: captureError(_:error:attributes:) " +
      "for an error the app caught and handled; any extra attributes ride as properties.",
    emitted_by_sdk: true,
    platforms: ["web", "react", "server", "ios"],
  },
  {
    name: "$http_error",
    category: "system",
    description:
      "A failed HTTP request: status >= 400, or no response at all (network failure). Web: " +
      "sdk-js's autoCaptureHttpErrors (off by default) wraps fetch. iOS (SheepitKit 0.7.0+): " +
      "the host app calls recordRequest for its own requests, recorded only for hosts in " +
      "SheepitConfig.requestTelemetryHosts; iOS rows carry origin = app, host and path, and " +
      "their url never has a query. Volumes are not comparable across platforms: web drops a " +
      "failure only when it immediately repeats the previous one (same method + url + status) " +
      "within 1 s — one slot, so alternating failures are never deduped; iOS suppresses method + " +
      "host + path + status " +
      "for 60 s and caps at 30 per 60 s. Powers the Errors & Health template's HTTP widgets " +
      "(breakdown by status).",
    recommended_properties: [
      // Every property either SDK sends, so a widget can be built on any of them. Unmarked =
      // both platforms; "web only" / "iOS only" say which rows carry it.
      {
        name: "url",
        type: "string",
        description:
          "web: the request path with query and fragment dropped and id-like segments as `:id` (non-http(s) schemes collapse to `scheme:`); iOS: scheme + host + port + path, no query",
      },
      { name: "method", type: "string", description: "uppercased HTTP method" },
      { name: "status", type: "number", description: "HTTP status; 0 for a network failure" },
      { name: "latency_ms", type: "number", description: "request duration, whole ms" },
      { name: "kind", type: "string", description: "http_error | network_failure" },
      {
        name: "error_name",
        type: "string",
        description: "network failures (iOS: any call given an error): the error's type name",
        optional: true,
      },
      {
        name: "error_message",
        type: "string",
        description:
          'web: the fixed text "Network request failed" (never the URL or the original message); iOS: with error_name',
        optional: true,
      },
      {
        name: "aborted",
        type: "boolean",
        description: "network failures: the request was cancelled",
        optional: true,
      },
      {
        name: "request_id",
        type: "string",
        description: "web only: x-request-id response header",
        optional: true,
      },
      {
        name: "response_headers",
        type: "object",
        description: "web only: CORS-exposed response headers",
        optional: true,
      },
      {
        name: "cookie_names",
        type: "array",
        description: "web only: non-HttpOnly cookie names on the page (never values)",
        optional: true,
      },
      { name: "origin", type: "string", description: 'iOS only: always "app"', optional: true },
      {
        name: "host",
        type: "string",
        description: "iOS only: the lowercased host",
        optional: true,
      },
      {
        name: "path",
        type: "string",
        description: "iOS only: the URL path, verbatim",
        optional: true,
      },
      {
        name: "response_bytes",
        type: "number",
        description: "iOS only: response body size, when the app passed it",
        optional: true,
      },
      {
        name: "error_domain",
        type: "string",
        description: "iOS only: (error as NSError).domain",
        optional: true,
      },
      {
        name: "error_code",
        type: "number",
        description: "iOS only: (error as NSError).code",
        optional: true,
      },
      {
        name: "suppressed_count",
        type: "number",
        description: "iOS only: repeats of this method+host+path+status suppressed in the last 60s",
        optional: true,
      },
      {
        name: "dropped_count",
        type: "number",
        description: "iOS only: failures of any kind dropped by the 30-per-60s cap",
        optional: true,
      },
    ],
    when_to_emit:
      "Auto on web when autoCaptureHttpErrors is on. Manual on iOS: recordRequest(method:url:" +
      "status:durationMs:responseBytes:error:) after each request; successes are a no-op.",
    emitted_by_sdk: true,
    platforms: ["web", "ios"],
  },
  {
    name: "$app_install",
    category: "system",
    description:
      "Fires exactly once, on a genuinely fresh install. Suppressed on an EXISTING " +
      "install merely upgrading to a version of the SDK that ships this feature — see " +
      "$app_update for that case. iOS only today.",
    recommended_properties: [],
    when_to_emit:
      "Auto: SheepitKit fires when no app-version marker exists AND this launch minted " +
      "a fresh device id (a genuinely new install, not an existing one backfilling the marker).",
    emitted_by_sdk: true,
    platforms: ["ios"],
  },
  {
    name: "$app_update",
    category: "system",
    description:
      "Fires when the app's recorded version differs from the version running now — the " +
      "adoption-curve signal for a release. iOS only today.",
    recommended_properties: [
      {
        name: "previous_version",
        type: "string",
        description: "app version at the previous launch",
      },
      { name: "current_version", type: "string", description: "app version running now" },
    ],
    when_to_emit: "Auto: SheepitKit fires when the stored app-version marker changed.",
    emitted_by_sdk: true,
    platforms: ["ios"],
  },

  // ── auth (customer emits)
  {
    name: "signup_completed",
    category: "auth",
    description:
      "User finished sign-up (form submitted, account created). Anchors the Acquisition + DAU templates.",
    recommended_properties: [
      { name: "method", type: "string", description: 'e.g. "email" | "google" | "github"' },
      { name: "plan", type: "string", description: "selected plan if applicable", optional: true },
    ],
    when_to_emit:
      "After the server confirms the user record was created and email is verified-or-pending.",
  },
  {
    name: "login_succeeded",
    category: "auth",
    description: "Existing user finished a login round-trip.",
    recommended_properties: [
      { name: "method", type: "string", description: 'e.g. "email" | "google"' },
    ],
    when_to_emit: "After the access token is set in memory; AFTER refresh-cookie set.",
  },
  {
    name: "login_failed",
    category: "auth",
    description: "Login attempt failed. Powers a security-canary widget for credential-stuffing.",
    recommended_properties: [
      {
        name: "reason",
        type: "string",
        description: "invalid_credentials | locked | rate_limited",
      },
    ],
    when_to_emit: "When the auth route returns 401 / 403 / 429.",
  },

  // ── funnel (customer emits)
  {
    name: "course_viewed",
    category: "funnel",
    description: "Student opened a course detail page. Top of the learning funnel.",
    recommended_properties: [
      { name: "course_slug", type: "string", description: "course slug" },
      { name: "course_title", type: "string", description: "for display" },
    ],
    when_to_emit: "On course detail page mount.",
  },
  {
    name: "course_enrolled",
    category: "funnel",
    description:
      "Student completed enrollment (free or paid). Anchors the success_metric for marketing campaigns.",
    recommended_properties: [
      { name: "course_slug", type: "string", description: "course slug" },
      { name: "source", type: "string", description: "checkout | gift | early_access | comp" },
      { name: "price_cents", type: "number", description: "0 for free", optional: true },
    ],
    when_to_emit: "After Enrollment row writes. Always include `source`.",
  },
  {
    name: "module_started",
    category: "funnel",
    description: "Student opened the first module after enrollment.",
    recommended_properties: [
      { name: "course_slug", type: "string", description: "course slug" },
      { name: "module_id", type: "string", description: "uuid" },
    ],
    when_to_emit: "First time the module reader mounts for a given module per session.",
  },
  {
    name: "module_completed",
    category: "funnel",
    description: "Student finished a module (scroll-to-bottom or explicit complete).",
    recommended_properties: [
      { name: "course_slug", type: "string", description: "course slug" },
      { name: "module_id", type: "string", description: "uuid" },
    ],
    when_to_emit: "When ModuleProgress.completed flips true.",
  },
  {
    name: "course_completed",
    category: "funnel",
    description: "All modules in the course are complete. Triggers Certificate generation.",
    recommended_properties: [{ name: "course_slug", type: "string", description: "course slug" }],
    when_to_emit: "After server confirms last module completed + Certificate generated.",
  },

  // ── commerce
  {
    name: "checkout_started",
    category: "commerce",
    description: "User entered a payment flow. Anchors the cart-to-purchase funnel.",
    recommended_properties: [
      { name: "course_slug", type: "string", description: "course slug" },
      { name: "price_cents", type: "number", description: "list price" },
      { name: "currency", type: "string", description: "ISO-4217" },
    ],
    when_to_emit: "User clicks 'Buy' / payment session created.",
  },
  {
    name: "payment_succeeded",
    category: "commerce",
    description: "Provider webhook confirms payment captured.",
    recommended_properties: [
      { name: "amount_cents", type: "number", description: "settled amount" },
      { name: "currency", type: "string", description: "ISO-4217" },
      { name: "provider", type: "string", description: "stripe | paddle | apple" },
    ],
    when_to_emit: "Server-side, on confirmed webhook (NOT client-side).",
  },
  {
    name: "payment_failed",
    category: "commerce",
    description:
      "Provider webhook reports a failed charge. Powers the failed-payment queue widget.",
    recommended_properties: [
      { name: "reason", type: "string", description: "card_declined | insufficient_funds | ..." },
      { name: "provider", type: "string", description: "stripe | paddle | apple" },
    ],
    when_to_emit: "Server-side, on confirmed webhook.",
  },
  {
    name: "subscription_created",
    category: "commerce",
    description: "Recurring subscription started.",
    recommended_properties: [
      { name: "plan", type: "string", description: "plan key" },
      { name: "interval", type: "string", description: "month | year" },
    ],
    when_to_emit: "Server-side, on subscription webhook.",
  },

  // ── engagement (catch-all customer events worth standardizing)
  {
    name: "feature_used",
    category: "engagement",
    description: "Generic 'user did the thing'. Use when no more-specific event applies.",
    recommended_properties: [
      { name: "feature", type: "string", description: "stable feature key, snake_case" },
      { name: "value", type: "string", description: "context", optional: true },
    ],
    when_to_emit: "After the action completes successfully.",
  },
  {
    name: "search_performed",
    category: "engagement",
    description: "User submitted a search query.",
    recommended_properties: [
      {
        name: "query_length",
        type: "number",
        description: "char count, NOT the query itself (PII)",
      },
      { name: "result_count", type: "number", description: "rows returned" },
    ],
    when_to_emit: "After the search response renders.",
  },
];
