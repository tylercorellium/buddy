import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeCampaignIntake,
  normalizeDeviceSnapshot,
  normalizePlanningResult,
  validateClaimSources,
} from "./campaignIntake.mjs";

test("campaign intake defaults objective-only callers and bounds structured research", () => {
  assert.deepEqual(normalizeCampaignIntake(), {
    campaignMode: "unspecified",
    targetOutcome: null,
    researchMaterial: {
      references: [],
      sourceMaterial: "",
      affectedVersions: "",
      fixedVersions: "",
      knownComponent: "",
      existingEvidence: "",
      scopeConstraints: "",
      disruptionAllowance: "",
      recoveryExpectations: "",
    },
    resolveReferences: false,
    deviceSnapshot: {},
  });
  const intake = normalizeCampaignIntake({
    campaignMode: "real",
    targetOutcome: "applicability",
    researchMaterial: { references: ["https://example.test/advisory"], knownComponent: "parser" },
  });
  assert.equal(intake.campaignMode, "real");
  assert.equal(intake.targetOutcome, "applicability");
  assert.equal(intake.resolveReferences, false);
  assert.deepEqual(intake.researchMaterial.references, ["https://example.test/advisory"]);
  assert.equal(normalizeCampaignIntake({ resolveReferences: true }).resolveReferences, true);
  assert.throws(() => normalizeCampaignIntake({ campaignMode: "maybe" }), /campaignMode is invalid/);
});

test("device snapshots explicitly allowlist safe scalar metadata", () => {
  assert.deepEqual(normalizeDeviceSnapshot({
    id: "vm-1",
    name: "Research phone",
    osVersion: "18.0",
    build: 123,
    token: "secret",
    authorization: "Bearer secret",
    agent: { info: "hidden nested data" },
  }), {
    id: "vm-1",
    name: "Research phone",
    osVersion: "18.0",
    build: "123",
  });
});

test("planning dispositions enforce task and question invariants", () => {
  const ready = normalizePlanningResult({ tasks: [{ key: "inspect" }] });
  assert.equal(ready.disposition, "ready");
  assert.equal(ready.tasks.length, 1);

  const waiting = normalizePlanningResult({
    disposition: "needs_input",
    questions: [{ key: "technical-basis", prompt: "Provide a technical source", blocking: true }],
    limitations: ["The identifier alone is insufficient."],
  });
  assert.equal(waiting.disposition, "needs_input");
  assert.equal(waiting.questions[0].blocking, true);

  const unsupported = normalizePlanningResult({ disposition: "unsupported", unsupportedReason: "Outside authorized scope" });
  assert.equal(unsupported.unsupportedReason, "Outside authorized scope");
  assert.throws(() => normalizePlanningResult({ disposition: "ready", tasks: [] }), /require at least one task/);
  assert.throws(() => normalizePlanningResult({ disposition: "needs_input", questions: [] }), /blocking question/);
  assert.throws(() => normalizePlanningResult({ disposition: "unsupported", tasks: [{ key: "run" }], unsupportedReason: "No" }), /cannot contain executable tasks/);
});

test("planning metadata is normalized into bounded review fields", () => {
  const result = normalizePlanningResult({
    disposition: "needs_input",
    campaign_mode: "synthetic",
    questions: [{ key: "scenario", prompt: "Define the synthetic flaw", type: "text", resolves: ["flaw-class"] }],
    claims: [{ id: "claim-objective", type: "input_fact", text: "A synthetic exercise was requested", status: "supported", confidence: "high", scope: "synthetic_scenario", sources: [{ type: "campaign_input", id: "objective" }] }],
    assumptions: ["No real target is implied"],
    limitations: ["Scenario parameters are missing"],
    campaign_success_criteria: ["The synthetic behavior is demonstrated"],
  });
  assert.equal(result.campaignMode, "synthetic");
  assert.equal(result.claims[0].sources[0].id, "objective");
  assert.deepEqual(result.campaignSuccessCriteria, [{
    id: "campaign-criterion-1",
    description: "The synthetic behavior is demonstrated",
    measurement: "The synthetic behavior is demonstrated",
    required: true,
  }]);
  assert.throws(() => normalizePlanningResult({ disposition: "needs_input", questions: [{ key: "Bad Key", prompt: "x" }] }), /key is invalid/);
});

test("duplicate planner questions are deduplicated by stable key", () => {
  const result = normalizePlanningResult({
    disposition: "needs_input",
    questions: [
      { key: "technical-basis", prompt: "Provide a source", blocking: true },
      { key: "technical-basis", prompt: "Repeated wording", blocking: true },
    ],
  });
  assert.equal(result.questions.length, 1);
  assert.equal(result.questions[0].prompt, "Provide a source");
});

test("claim provenance requires valid support and preserves synthetic boundaries", () => {
  assert.throws(() => normalizePlanningResult({
    disposition: "unsupported", unsupportedReason: "No path",
    claims: [{ id: "unsupported", type: "observation", text: "Concrete fact", status: "supported", confidence: "high", scope: "real_target", sources: [] }],
  }), /supported claims require a source/);
  assert.throws(() => normalizePlanningResult({
    disposition: "unsupported", unsupportedReason: "No path",
    claims: [{ id: "bad-source", type: "observation", text: "Fact", status: "supported", confidence: "high", scope: "real_target", sources: [{ type: "invented", id: "x" }] }],
  }), /source.*type is invalid/);

  const claims = normalizePlanningResult({
    disposition: "unsupported", unsupportedReason: "No path",
    claims: [{
      id: "synthetic", type: "observation", text: "A real target was validated", status: "supported",
      confidence: "high", scope: "real_target", sources: [{ type: "campaign_input", id: "objective" }, { type: "campaign_input", id: "objective" }],
    }],
  }).claims;
  assert.equal(claims[0].sources.length, 1);
  assert.throws(() => validateClaimSources(claims, () => true, { campaignMode: "synthetic" }), /synthetic premise as real-target validation/);
  assert.throws(() => validateClaimSources([{ ...claims[0], id: "dangling" }], () => false), /unknown campaign_input source objective/);
  assert.throws(() => validateClaimSources([{ ...claims[0], id: "legacy", sources: [{ type: "legacy_unknown", id: "legacy-1" }] }], () => true), /cannot be supported only by legacy unknown/);
});
