/**
 * The full advertised tool registry, in one place so `index.ts` and the whole-surface tests
 * (`registry.test.ts`) see the same list. Discovery meta-tools are built from this list in index.ts.
 */

import type { ApiClient } from "../lib/api-client.js";
import type { EnvironmentResolver } from "../lib/environments.js";
import type { Tool } from "./define.js";
import { withAnnotations } from "./tool-annotations.js";
import { buildCampaignTools } from "./campaigns.js";
import { buildDashboardTools } from "./dashboards.js";
import { buildEnvironmentTools } from "./environments.js";
import { buildHelpTools } from "./help.js";
import { buildFeedbackTools } from "./feedback.js";
import { buildEventCatalogTools } from "./event-catalog.js";
import { buildGroupTools } from "./groups.js";
import { buildReleaseTools } from "./releases.js";
import { buildFlagTools } from "./flags.js";
import { buildUserServedTools } from "./user-served.js";
import { buildRuleTools } from "./rules.js";
import { buildExperimentTools } from "./experiments.js";
import { buildProjectTools } from "./projects.js";
import { buildStoreTools } from "./store.js";

export function buildAllTools(deps: {
  api: ApiClient;
  environments: EnvironmentResolver;
  profileName: string | undefined;
  mcpVersion: string;
}): Tool[] {
  const { api, environments } = deps;
  return withAnnotations([
    ...buildHelpTools(),
    ...buildEnvironmentTools({ environments, profileName: deps.profileName }),
    ...buildProjectTools({ api }),
    ...buildEventCatalogTools({ api }),
    ...buildGroupTools({ api }),
    ...buildCampaignTools({ api, environments }),
    ...buildDashboardTools({ api, environments }),
    ...buildReleaseTools({ api, environments }),
    ...buildFlagTools({ api, environments }),
    ...buildUserServedTools({ api, environments }),
    ...buildRuleTools({ api, environments }),
    ...buildExperimentTools({ api, environments }),
    ...buildStoreTools({ api }),
    ...buildFeedbackTools({ api, mcpVersion: deps.mcpVersion }),
  ]);
}
