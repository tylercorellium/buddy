import test from "node:test";
import assert from "node:assert/strict";

import { applyTaskGraphPatch, validateTaskGraph } from "./campaignGraph.mjs";

function task(key, overrides = {}) {
  return {
    key,
    title: key,
    instructions: `Perform ${key}`,
    allowedTools: ["read_file"],
    dependencies: [],
    resources: [],
    ...overrides,
  };
}

function contractTask(key, overrides = {}) {
  return task(key, {
    objective: `Establish ${key}`,
    objectiveType: "investigation",
    inputs: ["campaign objective"],
    expectedOutputs: ["structured finding"],
    acceptanceCriteria: [{
      id: `${key}-established`,
      description: `${key} is established`,
      measurement: "a supported or explicitly inconclusive result is persisted",
      evidenceTypes: ["task_result"],
    }],
    stopConditions: [{ id: "budget", condition: "budget is exhausted", action: "stop and report limitation" }],
    impact: { level: "low", rationale: "read-only inspection" },
    recovery: { strategy: "No mutation to recover", steps: [], irreversibilityAccepted: false, irreversibilityRationale: "" },
    evidenceRetention: { retain: ["task_result"], rationale: "support later review" },
    budgets: { maxToolCalls: 10, maxDurationSeconds: 300, maxArtifacts: 2 },
    ...overrides,
  });
}

test("normalizes a valid DAG and infers device resource modes", () => {
  const result = validateTaskGraph([
    task("inspect"),
    task("interact", {
      allowedTools: ["device_tap"],
      dependencies: ["inspect"],
      resources: [{ key: "device:vm-1", mode: "shared" }],
    }),
  ], { instanceId: "vm-1", knownTools: ["read_file", "device_tap"] });

  assert.equal(result.valid, true);
  assert.deepEqual(result.order, ["inspect", "interact"]);
  assert.deepEqual(result.tasks[0].resources, [{ key: "device:vm-1", mode: "shared" }]);
  assert.deepEqual(result.tasks[1].resources, [{ key: "device:vm-1", mode: "exclusive" }]);
});

test("rejects cycles, missing dependencies, duplicate keys, and unknown tools", () => {
  const result = validateTaskGraph([
    task("a", { dependencies: ["b"], allowedTools: ["missing"] }),
    task("a"),
    task("b", { dependencies: ["a", "gone"] }),
  ], { knownTools: ["read_file"] });

  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.code === "task_duplicate"));
  assert.ok(result.errors.some((error) => error.code === "unknown_tool"));
  assert.ok(result.errors.some((error) => error.code === "missing_dependency"));
  assert.ok(result.errors.some((error) => error.code === "cycle"));
});

test("rejects active dependencies on excluded tasks", () => {
  const result = validateTaskGraph([
    task("discarded", { status: "rejected" }),
    task("active", { dependencies: ["discarded"] }),
  ]);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.code === "excluded_dependency"));
});

test("full task contracts normalize typed dependencies and pass strict validation", () => {
  const result = validateTaskGraph([
    contractTask("inspect"),
    contractTask("verify", {
      dependencies: [{ taskKey: "inspect", requiredStatus: "succeeded", requiredEvidenceTypes: ["task_result"] }],
    }),
  ], { requireTaskContracts: true });

  assert.equal(result.valid, true);
  assert.deepEqual(result.tasks[1].dependencies, ["inspect"]);
  assert.deepEqual(result.tasks[1].dependencyContracts, [{
    taskKey: "inspect", requiredStatus: "succeeded", acceptedOutcomes: ["satisfied"],
    requiredEvidenceTypes: ["task_result"], requiredCriteria: [],
  }]);
  assert.equal(result.tasks[0].acceptanceCriteria[0].required, true);
  assert.equal(result.tasks[0].contractVersion, 1);
});

test("typed dependencies validate named prerequisite criteria", () => {
  const valid = validateTaskGraph([
    contractTask("inspect"),
    contractTask("verify", { dependencies: [{ taskKey: "inspect", acceptedOutcomes: ["inconclusive"], requiredCriteria: ["inspect-established"] }] }),
  ], { requireTaskContracts: true });
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.tasks[1].dependencyContracts[0].acceptedOutcomes, ["inconclusive"]);
  assert.deepEqual(valid.tasks[1].dependencyContracts[0].requiredCriteria, ["inspect-established"]);

  const invalid = validateTaskGraph([
    contractTask("inspect"),
    contractTask("verify", { dependencies: [{ taskKey: "inspect", requiredCriteria: ["missing"] }] }),
  ], { requireTaskContracts: true });
  assert.ok(invalid.errors.some((error) => error.code === "dependency_criterion"));
});

test("strict validation rejects missing measurements and unsafe high-impact work", () => {
  const result = validateTaskGraph([
    contractTask("measure", { acceptanceCriteria: [{ id: "done", description: "Done", measurement: "", evidenceTypes: ["task_result"] }] }),
    contractTask("mutate", { impact: { level: "high", rationale: "changes target state" }, recovery: {} }),
  ], { requireTaskContracts: true });

  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.code === "task_acceptance_measurement"));
  assert.ok(result.errors.some((error) => error.code === "task_recovery"));
});

test("disruptive recovery requires known state and granted cleanup", () => {
  const base = {
    impact: { level: "high", rationale: "changes target state" },
    recovery: { strategy: "restore target state" },
  };
  const missing = validateTaskGraph([contractTask("mutate", base)], { requireTaskContracts: true });
  assert.ok(missing.errors.some((error) => error.code === "task_clean_state"));

  const ungranted = validateTaskGraph([contractTask("mutate", {
    ...base,
    recovery: {
      strategy: "restore target state",
      prerequisites: [{ id: "snapshot", type: "snapshot", description: "Known snapshot exists", required: true }],
      finalizers: [{ id: "restore", tool: "device_restore", input: {}, description: "Restore snapshot", mandatory: true }],
    },
  })], { requireTaskContracts: true });
  assert.ok(ungranted.errors.some((error) => error.code === "task_recovery_finalizer_tool"));

  const accepted = validateTaskGraph([contractTask("irreversible", {
    impact: { level: "destructive", rationale: "destroys target state" },
    recovery: { strategy: "", irreversibilityAccepted: true, irreversibilityRationale: "Authorized disposable target" },
  })], { requireTaskContracts: true });
  assert.equal(accepted.valid, true);
});

test("artifact creation is not the sole criterion unless it is the objective", () => {
  const criterion = [{ id: "saved", description: "Artifact is saved", measurement: "artifact id exists", evidenceTypes: ["artifact"] }];
  const invalid = validateTaskGraph([contractTask("inspect", { acceptanceCriteria: criterion })], { requireTaskContracts: true });
  const valid = validateTaskGraph([contractTask("report", { objectiveType: "artifact_production", acceptanceCriteria: criterion })], { requireTaskContracts: true });

  assert.ok(invalid.errors.some((error) => error.code === "task_artifact_only_criterion"));
  assert.equal(valid.valid, true);
});

test("legacy task graphs remain compatible outside strict planner validation", () => {
  const result = validateTaskGraph([task("legacy")]);
  assert.equal(result.valid, true);
  assert.equal(result.tasks[0].contractVersion, 0);
});

test("checkpoint patches cannot rewrite completed work", () => {
  assert.throws(
    () => applyTaskGraphPatch([task("done", { status: "succeeded" })], {
      update: [{ key: "done", title: "rewritten" }],
    }),
    (error) => error.code === "IMMUTABLE_TASK"
  );

  const result = applyTaskGraphPatch([task("next", { status: "pending" })], {
    update: [{ key: "next", title: "updated" }],
    add: [task("later", { dependencies: ["next"] })],
  });
  assert.equal(result.valid, true);
  assert.deepEqual(result.order, ["next", "later"]);
});
