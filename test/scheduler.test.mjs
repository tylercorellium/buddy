import assert from "node:assert/strict";
import test from "node:test";

import { CampaignStore } from "../lib/campaignStore.mjs";
import { Scheduler } from "../lib/scheduler.mjs";

function nextTurn() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function eventually(predicate, turns = 50) {
  for (let i = 0; i < turns; i++) {
    const value = predicate();
    if (value) return value;
    await nextTurn();
  }
  assert.fail("condition was not reached");
}

function planned(store, taskDefs, threshold = 5, id = "cmp-test", options = {}) {
  const campaign = store.createCampaign({
    id, ownerIdentity: "owner-a", instanceId: "vm-1", objective: "Inspect", checkpointThreshold: threshold,
  }, 1000);
  const plan = store.installPlan("owner-a", id, taskDefs, {
    expectedRevision: campaign.revision,
    knownTools: ["read"],
    planningResult: options.stages ? { disposition: "ready", stages: options.stages } : null,
    now: 1001,
  });
  return store.approveCampaign("owner-a", id, plan.revision, ["read"], 1002);
}

function task(key, dependencies = [], resources = []) {
  return { key, title: key, instructions: `run ${key}`, dependencies, resources, allowedTools: ["read"], maxAttempts: 2 };
}

function runtime() {
  return { apiKey: "key", model: "model", instanceSummary: "device", toolDefs: [{ name: "read", description: "read" }], dispatch: async () => ({ ok: true, content: "ok" }) };
}

function recoverableTask(key, { dependencies = [], resources = [], recovery } = {}) {
  return {
    ...task(key, dependencies, resources),
    objective: `Execute ${key} from a known state`,
    objectiveType: "investigation",
    inputs: ["known device state"],
    expectedOutputs: ["execution result"],
    acceptanceCriteria: [{
      id: "result-recorded",
      description: "Execution result is recorded",
      measurement: "one structured result",
      evidenceTypes: ["task_result"],
      required: false,
    }],
    stopConditions: [{ id: "unsafe-state", condition: "Device state becomes unsafe", action: "stop" }],
    impact: { level: "medium", rationale: "State is restored by the finalizer" },
    recovery,
    evidenceRetention: { retain: ["task_result"], rationale: "Review cleanup independently" },
    budgets: { maxToolCalls: 5, maxDurationSeconds: 60, maxArtifacts: 0 },
  };
}

test("scheduler dispatches dependency-ready tasks then their dependents", async () => {
  const store = new CampaignStore(":memory:");
  const runs = [];
  const inputs = [];
  const scheduler = new Scheduler({
    store,
    resolveRuntime: async () => runtime(),
    taskRunner: { async run(input) {
      inputs.push(input);
      runs.push(input.task.key);
      return {
        result: {
          outcome: "satisfied", acceptanceChecks: [], recommendedDisposition: "continue", completionMode: "explicit",
          summary: `${input.task.key} done`,
          findings: input.task.key === "first" ? [{
            claim: "First observation", type: "observation", confidence: "high", status: "supported",
            scope: "real_target", evidence: [{ type: "campaign_input", id: "objective" }],
          }] : [],
          limitations: input.task.key === "first" ? ["One limitation"] : [],
        },
        usage: {},
      };
    } },
    tickIntervalMs: 60_000,
  });
  try {
    planned(store, [task("first"), task("second", ["first"])]);
    await scheduler.start();
    await eventually(() => store.getCampaign("owner-a", "cmp-test").tasks.every((item) => item.status === "succeeded"));
    assert.deepEqual(runs, ["first", "second"]);
    assert.equal(inputs[1].dependencyResults[0].findings[0].claim, "First observation");
    assert.deepEqual(inputs[1].dependencyResults[0].findings[0].evidence, [{ type: "campaign_input", id: "objective" }]);
    assert.deepEqual(inputs[1].dependencyResults[0].limitations, ["One limitation"]);
  } finally {
    scheduler.stop(); store.close();
  }
});

test("scheduler retries failures and requests an exhausted checkpoint", async () => {
  const store = new CampaignStore(":memory:");
  let calls = 0;
  const checkpoints = [];
  const scheduler = new Scheduler({
    store,
    resolveRuntime: async () => runtime(),
    taskRunner: { async run() { calls++; throw new Error("failed"); } },
    requestCheckpoint: async (id, reason) => checkpoints.push([id, reason]),
    tickIntervalMs: 60_000,
  });
  try {
    planned(store, [task("unstable")]);
    await scheduler.start();
    await eventually(() => checkpoints.length);
    assert.equal(calls, 2);
    assert.deepEqual(checkpoints[0], ["cmp-test", "retries_exhausted"]);
    assert.equal(store.getCampaign("owner-a", "cmp-test").tasks[0].status, "failed");
  } finally {
    scheduler.stop(); store.close();
  }
});

test("scheduler stops new claims at threshold and requests a stable checkpoint", async () => {
  const store = new CampaignStore(":memory:");
  const checkpoints = [];
  const scheduler = new Scheduler({
    store,
    resolveRuntime: async () => runtime(),
    maxConcurrentTasks: 1,
    taskRunner: { async run({ task }) { return { result: { outcome: "satisfied", acceptanceChecks: [], recommendedDisposition: "continue", completionMode: "explicit", summary: `${task.key} done` }, usage: {} }; } },
    requestCheckpoint: async (id, reason) => checkpoints.push([id, reason]),
    tickIntervalMs: 60_000,
  });
  try {
    planned(store, [task("one"), task("two", ["one"])], 1);
    await scheduler.start();
    await eventually(() => checkpoints.length);
    const campaign = store.getCampaign("owner-a", "cmp-test");
    assert.deepEqual(checkpoints[0], ["cmp-test", "completion_threshold"]);
    assert.equal(campaign.tasks.find((item) => item.key === "one").status, "succeeded");
    assert.equal(campaign.tasks.find((item) => item.key === "two").status, "pending");
  } finally {
    scheduler.stop(); store.close();
  }
});

test("scheduler checkpoints immediately on a non-satisfying outcome", async () => {
  const store = new CampaignStore(":memory:");
  const checkpoints = [];
  const scheduler = new Scheduler({
    store,
    resolveRuntime: async () => runtime(),
    taskRunner: { async run() { return { result: {
      outcome: "inconclusive", acceptanceChecks: [], recommendedDisposition: "checkpoint", completionMode: "explicit",
      summary: "not enough evidence", findings: [], artifacts: [], limitations: ["target unavailable"],
    }, usage: {} }; } },
    requestCheckpoint: async (id, reason) => checkpoints.push([id, reason]),
    tickIntervalMs: 60_000,
  });
  try {
    planned(store, [task("inspect")]);
    await scheduler.start();
    await eventually(() => checkpoints.length);
    assert.deepEqual(checkpoints[0], ["cmp-test", "non_satisfying_outcome"]);
    const completed = store.getCampaign("owner-a", "cmp-test").tasks[0];
    assert.equal(completed.status, "succeeded");
    assert.equal(completed.result.outcome, "inconclusive");
  } finally {
    scheduler.stop(); store.close();
  }
});

test("scheduler stops at a declared stage evidence boundary", async () => {
  const store = new CampaignStore(":memory:");
  const checkpoints = [];
  const runs = [];
  const scheduler = new Scheduler({
    store,
    resolveRuntime: async () => runtime(),
    maxConcurrentTasks: 1,
    taskRunner: { async run({ task }) {
      runs.push(task.key);
      return { result: { outcome: "satisfied", acceptanceChecks: [], recommendedDisposition: "continue", completionMode: "explicit", summary: "done" }, usage: {} };
    } },
    requestCheckpoint: async (id, reason) => checkpoints.push([id, reason]),
    tickIntervalMs: 60_000,
  });
  try {
    const first = { ...task("observe"), stageKey: "observe" };
    const second = { ...task("validate", ["observe"]), stageKey: "validate" };
    planned(store, [first, second], 10, "cmp-test", { stages: [
      { key: "observe", purpose: "Collect evidence", entryCriteria: [], exitCriteria: ["Evidence persisted"], maxImpact: "low", checkpointAfter: true },
      { key: "validate", purpose: "Validate", entryCriteria: ["Prior gate accepted"], exitCriteria: ["Validation complete"], maxImpact: "medium", checkpointAfter: false },
    ] });
    await scheduler.start();
    await eventually(() => checkpoints.length);
    const campaign = store.getCampaign("owner-a", "cmp-test");
    assert.deepEqual(runs, ["observe"]);
    assert.deepEqual(checkpoints[0], ["cmp-test", "stage_boundary"]);
    assert.equal(campaign.tasks.find((item) => item.key === "validate").status, "pending");
    assert.equal(campaign.currentStageKey, "observe");
  } finally {
    scheduler.stop(); store.close();
  }
});

test("scheduler runs cleanup after satisfying and failed execution", async () => {
  for (const [name, run] of [
    ["satisfied", async () => ({ result: { outcome: "satisfied", acceptanceChecks: [], recommendedDisposition: "continue", completionMode: "explicit", summary: "done" }, usage: {} })],
    ["failed", async () => { throw new Error("execution failed"); }],
  ]) {
    const store = new CampaignStore(":memory:");
    const dispatches = [];
    const scheduler = new Scheduler({
      store,
      resolveRuntime: async () => ({
        ...runtime(),
        dispatch: async (tool, input) => {
          dispatches.push([tool, input]);
          return { ok: true, content: "restored" };
        },
      }),
      taskRunner: { run },
      maxConcurrentTasks: 1,
      tickIntervalMs: 60_000,
    });
    try {
      planned(store, [{
        ...recoverableTask(`cleanup-${name}`, {
          recovery: {
            strategy: "restore known app state",
            prerequisites: [{ id: "app-state", type: "app_state", description: "App is stopped", required: true }],
            finalizers: [{ id: "restore", tool: "read", input: { operation: "restore" }, description: "Restore app state", mandatory: true }],
          },
        }),
        maxAttempts: 1,
      }]);
      await scheduler.start();
      const completed = await eventually(() => {
        const attempt = store.getCampaign("owner-a", "cmp-test").tasks[0].attempts[0];
        return attempt.cleanupStatus === "succeeded" && attempt;
      });
      assert.deepEqual(dispatches, [["read", { operation: "restore" }]], name);
      assert.equal(completed.cleanup.status, "succeeded", name);
      assert.equal(store.listActiveLeases().length, 0, name);
    } finally {
      scheduler.stop(); store.close();
    }
  }
});

test("cleanup retains exclusive resources and failure requests a checkpoint", async () => {
  const store = new CampaignStore(":memory:");
  const checkpoints = [];
  let cleanupStarted;
  const cleanupIsRunning = new Promise((resolve) => { cleanupStarted = resolve; });
  let releaseCleanup;
  const cleanupRelease = new Promise((resolve) => { releaseCleanup = resolve; });
  const started = [];
  const scheduler = new Scheduler({
    store,
    resolveRuntime: async () => ({
      ...runtime(),
      dispatch: async () => {
        cleanupStarted();
        await cleanupRelease;
        return { ok: false, content: "restore failed" };
      },
    }),
    taskRunner: { async run({ task: current }) {
      started.push(current.key);
      return { result: { outcome: "satisfied", acceptanceChecks: [], recommendedDisposition: "continue", completionMode: "explicit", summary: "done" }, usage: {} };
    } },
    requestCheckpoint: async (id, reason) => checkpoints.push([id, reason]),
    maxConcurrentTasks: 2,
    tickIntervalMs: 60_000,
  });
  try {
    const cleanupTask = recoverableTask("one", {
      resources: [{ key: "device:vm-1", mode: "exclusive" }],
      recovery: {
        strategy: "restore snapshot",
        prerequisites: [{ id: "snapshot", type: "snapshot", description: "Snapshot exists", required: true }],
        finalizers: [{ id: "restore", tool: "read", input: {}, description: "Restore snapshot", mandatory: true }],
      },
    });
    planned(store, [cleanupTask], 5, "cmp-one");
    planned(store, [task("two", [], [{ key: "device:vm-1", mode: "exclusive" }])], 5, "cmp-two");
    await scheduler.start();
    await cleanupIsRunning;
    assert.deepEqual(started, ["one"]);
    assert.equal(store.getCampaign("owner-a", "cmp-one").tasks[0].attempts[0].cleanupStatus, "running");
    assert.equal(store.listActiveLeases().filter((lease) => lease.resourceKey === "device:vm-1").length, 1);
    await scheduler.pump();
    assert.deepEqual(started, ["one"]);
    releaseCleanup();
    await eventually(() => checkpoints.some((entry) => entry[1] === "cleanup_failed"));
    await eventually(() => started.includes("two"));
    const attempt = store.getCampaign("owner-a", "cmp-one").tasks[0].attempts[0];
    assert.equal(attempt.cleanupStatus, "failed");
    assert.match(attempt.cleanup.steps[0].error, /restore failed/);
    assert.deepEqual(checkpoints[0], ["cmp-one", "cleanup_failed"]);
  } finally {
    releaseCleanup();
    scheduler.stop(); store.close();
  }
});

test("scheduler honors exclusive resource leases across campaigns", async () => {
  const store = new CampaignStore(":memory:");
  const releases = [];
  const started = [];
  const scheduler = new Scheduler({
    store,
    resolveRuntime: async () => runtime(),
    taskRunner: { run({ task }) { started.push(task.key); return new Promise((resolve) => releases.push(() => resolve({ result: { outcome: "satisfied", acceptanceChecks: [], recommendedDisposition: "continue", completionMode: "explicit", summary: "done" }, usage: {} }))); } },
    maxConcurrentTasks: 2,
    tickIntervalMs: 60_000,
  });
  try {
    planned(store, [task("one", [], [{ key: "device:vm-1", mode: "exclusive" }])], 5, "cmp-one");
    planned(store, [task("two", [], [{ key: "device:vm-1", mode: "exclusive" }])], 5, "cmp-two");
    await scheduler.start();
    await eventually(() => started.length === 1);
    assert.equal(store.listActiveLeases().filter((lease) => lease.resourceKey === "device:vm-1").length, 1);
    releases.shift()();
    await eventually(() => started.length === 2);
  } finally {
    for (const release of releases) release();
    scheduler.stop(); store.close();
  }
});
