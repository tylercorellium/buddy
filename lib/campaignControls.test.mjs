import test from "node:test";
import assert from "node:assert/strict";

import { evaluateCampaignControls, normalizeControlRequirements, normalizeRunEvidenceList } from "./campaignControls.mjs";

const inputHash = `sha256:${"a".repeat(64)}`;
const source = [{ type: "artifact", id: "artifact-1" }];

function run(runId, controlKeys, controlRole, overrides = {}) {
  return {
    runId,
    controlKeys,
    controlRole,
    environmentId: "ios-18-build-a",
    inputHash,
    timestamp: "2026-09-01T12:00:00.000Z",
    signature: "EXC_BAD_ACCESS pc=0x1000",
    controlOutcome: "passed",
    instrumentationEnabled: controlRole !== "instrumentation_off",
    evidence: source,
    ...overrides,
  };
}

const requiredControls = normalizeControlRequirements([
  {
    key: "vulnerable-reproduction", label: "Vulnerable reproduction", controlRole: "vulnerable_reproduction",
    minimumDistinctRuns: 2, requireSameEnvironment: true, requireSameInput: true, requireStableSignature: true,
    claimLimitation: "Repeatability is not established.",
  },
  {
    key: "fixed-negative-control", label: "Fixed negative control", controlRole: "negative_control",
    minimumDistinctRuns: 1, compareInputWith: "vulnerable-reproduction",
    claimLimitation: "Differential behavior is not established.",
  },
]);

test("run evidence requires unique run identifiers and complete provenance", () => {
  const normalized = normalizeRunEvidenceList([
    run("run-1", ["vulnerable-reproduction"], "vulnerable_reproduction"),
    run("run-2", ["vulnerable-reproduction"], "vulnerable_reproduction"),
  ]);
  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].inputHash, inputHash);
  assert.throws(() => normalizeRunEvidenceList([
    run("same", ["vulnerable-reproduction"], "vulnerable_reproduction"),
    run("same", ["vulnerable-reproduction"], "vulnerable_reproduction"),
  ]), /runIds must be distinct/);
  assert.throws(() => normalizeRunEvidenceList([{ ...run("bad", ["vulnerable-reproduction"], "vulnerable_reproduction"), environmentId: "" }]), /environmentId is required/);
});

test("control evaluation enforces repetitions and identical comparator input", () => {
  const criteria = requiredControls.map((control) => ({
    id: control.key,
    reproducibility: { controlKeys: [control.key], minimumDistinctRuns: control.minimumDistinctRuns },
  }));
  const task = {
    key: "confirm",
    acceptanceCriteria: criteria,
    result: { runEvidence: [
      run("run-1", ["vulnerable-reproduction"], "vulnerable_reproduction"),
      run("run-2", ["vulnerable-reproduction"], "vulnerable_reproduction"),
      run("run-3", ["fixed-negative-control"], "negative_control"),
    ] },
  };
  const complete = evaluateCampaignControls({ methodology: { requiredControls }, tasks: [task] });
  assert.equal(complete.status, "complete");
  assert.equal(complete.controls[0].runIds.length, 2);

  task.result.runEvidence[2] = run("run-3", ["fixed-negative-control"], "negative_control", { inputHash: `sha256:${"b".repeat(64)}` });
  const incomplete = evaluateCampaignControls({ methodology: { requiredControls }, tasks: [task] });
  assert.equal(incomplete.status, "incomplete");
  assert.match(incomplete.controls[1].reasons.join(" "), /does not match/);

  const environmentControls = normalizeControlRequirements([
    requiredControls[0],
    { ...requiredControls[1], requireSameEnvironment: true },
  ]);
  task.result.runEvidence[2] = run("run-3", ["fixed-negative-control"], "negative_control", { environmentId: "ios-18-build-b" });
  const environmentMismatch = evaluateCampaignControls({ methodology: { requiredControls: environmentControls }, tasks: [task] });
  assert.match(environmentMismatch.controls[1].reasons.join(" "), /environment does not match/);
});

test("N/M controls count attempts separately from passing runs", () => {
  const controls = normalizeControlRequirements([{
    key: "reproduce", controlRole: "vulnerable_reproduction",
    minimumDistinctRuns: 3, minimumPassingRuns: 2,
    requireSameEnvironment: true, requireSameInput: true, requireStableSignature: true,
  }]);
  const task = {
    key: "reproduce",
    acceptanceCriteria: [{ id: "repeat", reproducibility: { controlKeys: ["reproduce"] } }],
    result: { runEvidence: [
      run("pass-1", ["reproduce"], "vulnerable_reproduction"),
      run("pass-2", ["reproduce"], "vulnerable_reproduction"),
      run("failed-1", ["reproduce"], "vulnerable_reproduction", { controlOutcome: "failed" }),
    ] },
  };
  assert.equal(evaluateCampaignControls({ methodology: { requiredControls: controls }, tasks: [task] }).status, "complete");
  task.result.runEvidence[1].controlOutcome = "inconclusive";
  const incomplete = evaluateCampaignControls({ methodology: { requiredControls: controls }, tasks: [task] });
  assert.equal(incomplete.status, "incomplete");
  assert.match(incomplete.controls[0].reasons.join(" "), /1\/2 passing/);
});

test("environment and signature drift keep controls incomplete", () => {
  const criteria = requiredControls.map((control) => ({
    id: control.key,
    reproducibility: { controlKeys: [control.key] },
  }));
  const task = { key: "confirm", acceptanceCriteria: criteria, result: { runEvidence: [
    run("run-1", ["vulnerable-reproduction"], "vulnerable_reproduction"),
    run("run-2", ["vulnerable-reproduction"], "vulnerable_reproduction", { environmentId: "ios-18-build-b", signature: "EXC_BAD_ACCESS pc=0x2000" }),
    run("run-3", ["fixed-negative-control"], "negative_control"),
  ] } };
  const state = evaluateCampaignControls({ methodology: { requiredControls }, tasks: [task] });
  assert.match(state.controls[0].reasons.join(" "), /environments differ/);
  assert.match(state.controls[0].reasons.join(" "), /signatures differ/);
});

test("waivers are exact-revision scoped and expire", () => {
  const waiver = {
    controlKey: "vulnerable-reproduction",
    rationale: "Authorized target is temporarily unavailable",
    claimLimitation: "Repeatability is not established.",
    methodologyKey: "cve-reproduction", methodologyVersion: "1",
    targetOutcome: "crash_reproducer", stageKey: "trigger", planningRevision: 3,
    expiresAt: "2026-09-02T00:00:00.000Z",
  };
  const base = {
    methodology: { key: "cve-reproduction", version: "1", requiredControls: [requiredControls[0]] },
    targetOutcome: "crash_reproducer", currentStageKey: "trigger", tasks: [], waivers: [waiver],
  };
  assert.equal(evaluateCampaignControls({ ...base, planningRevision: 3, now: Date.parse("2026-09-01") }).status, "limited");
  assert.equal(evaluateCampaignControls({ ...base, planningRevision: 4, now: Date.parse("2026-09-01") }).status, "incomplete");
  assert.equal(evaluateCampaignControls({ ...base, planningRevision: 3, now: Date.parse("2026-09-03") }).status, "incomplete");
});

test("waivers preserve an explicit claim limitation", () => {
  const state = evaluateCampaignControls({
    methodology: { requiredControls }, tasks: [],
    waivers: requiredControls.map((control, index) => ({
      id: `w-${index}`, controlKey: control.key, rationale: "Control unavailable in authorized environment",
      claimLimitation: control.claimLimitation, active: true,
    })),
  });
  assert.equal(state.status, "limited");
  assert.equal(state.complete, true);
  assert.equal(state.fullyControlled, false);
  assert.deepEqual(state.limitations, requiredControls.map((control) => control.claimLimitation));
});
