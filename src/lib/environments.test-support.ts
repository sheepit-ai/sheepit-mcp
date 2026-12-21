/**
 * Test support (excluded from the build by tsconfig). `offlineEnvironments`: a resolver whose
 * directory is unreadable, as for a `dev` key. Ids pass through unchecked, defaults go
 * unnamed, and a slug fails, so tool tests that predate 0.6-B keep their API call counts.
 * `directoryApi`: a project with dev / stg / prd, for a key bound to Production.
 */

import { vi } from "vitest";
import { ApiError, type ApiClient } from "./api-client.js";
import { createEnvironmentResolver } from "./environments.js";

const refusing: ApiClient = {
  get: () => Promise.reject(new ApiError(403, "FORBIDDEN", "Directory not readable in this test.")),
  post: () => Promise.reject(new Error("unused")),
  patch: () => Promise.reject(new Error("unused")),
  put: () => Promise.reject(new Error("unused")),
  delete: () => Promise.reject(new Error("unused")),
};

export const offlineEnvironments = createEnvironmentResolver(refusing);

export const PROJECT = "11111111-1111-4111-8111-111111111111";
export const DEV = "22222222-2222-4222-8222-222222222222";
export const STG = "33333333-3333-4333-8333-333333333333";
export const PRD = "44444444-4444-4444-8444-444444444444";

export const ENVIRONMENTS = [
  { id: DEV, name: "Development", slug: "dev", is_production: false },
  { id: STG, name: "Staging", slug: "stg", is_production: false },
  { id: PRD, name: "Production", slug: "prd", is_production: true },
];

/** An API that answers the two directory routes, for a key bound to Production. */
/** `routes` answers any other GET path the test exercises; an Error value is thrown. */
export function directoryApi(
  environments: unknown[] = ENVIRONMENTS,
  routes: Record<string, unknown> = {},
) {
  const get = vi.fn(async (path: string) => {
    if (path === "/v1/runtime/binding-scope") {
      return { data: { project_id: PROJECT, environment_id: PRD } };
    }
    if (path === `/v1/projects/${PROJECT}/environments`) return { data: environments };
    if (path in routes) {
      const answer = routes[path];
      if (answer instanceof Error) throw answer;
      return answer;
    }
    throw new ApiError(404, "NOT_FOUND", `unexpected ${path}`);
  });
  const api: ApiClient = {
    get: get as ApiClient["get"],
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  };
  return { api, get };
}
