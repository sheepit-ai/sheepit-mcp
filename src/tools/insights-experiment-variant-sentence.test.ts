/** `experimentVariantSentence`: facts only, silent for any other breakdown, every diagnostic named, all four labels listed. */
import { describe, expect, it } from "vitest";
import { experimentVariantSentence } from "./insights-numeric-summary.js";

describe("experimentVariantSentence", () => {
  it("is empty when the result carries no experiment-variant diagnostics", () => {
    expect(experimentVariantSentence({})).toBe("");
  });

  it("states assigned subjects, pre-assignment events and stale records, and lists every label", () => {
    const s = experimentVariantSentence({
      assignedSubjectCount: 12,
      preAssignmentEventCount: 3,
      staleAssignmentSetCount: 2,
    });
    expect(s).toContain("assignedSubjectCount=12");
    expect(s).toContain("preAssignmentEventCount=3");
    expect(s).toContain("staleAssignmentSetCount=2");
    expect(s).not.toContain("assignmentCoverage");
    for (const label of ["(unassigned)", "(ambiguous)", "(override)", "(other)"]) {
      expect(s).toContain(label);
    }
  });

  it("reports coverage 0 without an assigned count, and never interprets an arm", () => {
    const s = experimentVariantSentence({ assignmentCoverage: 0, preAssignmentEventCount: 0 });
    expect(s).toContain("assignmentCoverage=0");
    expect(s).not.toContain("assignedSubjectCount");
    expect(s).not.toMatch(/winner|better|worse|lift|significant/i);
  });
});
