/**
 * Feedback status/type vocabulary — vendored from `packages/shared/src/schemas/feedback.ts`
 * (`feedback_list` filters). Drift is caught by `feedback-schemas.contract.test.ts`. The MCP surface is
 * read-only for feedback by design (triage is human-only; founder D3), so no patch schema lives here.
 */
import { z } from "zod";

export const FEEDBACK_STATUSES = ["open", "triaged", "resolved", "wontfix"] as const;
export const FEEDBACK_TYPES = ["bug", "feature", "general", "nps"] as const;

export const feedbackStatusSchema = z.enum(FEEDBACK_STATUSES);
export const feedbackTypeSchema = z.enum(FEEDBACK_TYPES);
