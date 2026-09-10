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

function planned(store, taskDefs, threshold = 5, id = "cmp-test") {
  const campaign = store.createCampaign({
    id, ownerIdentity: "owner-a", instanceId: "vm-1", objective: "Inspect", checkpointThreshold: threshold,
  }, 1000);
  const plan = store.installPlan("owner-a", id, taskDefs, { expectedRevision: campaign.revision, knownTools: ["read"], now: 1001 });
  return store.approveCampaign("owner-a", id, plan.revision, ["read"], 1002);
}

function task(key, dependencies = [], resources = []) {
  return { key, title: key, instructions: `run ${key}`, dependencies, resources, allowedTools: ["read"], maxAttempts: 2 };
}

function runtime() {
  return { apiKey: "key", model: "model", instanceSummary: "device", toolDefs: [{ name: "read", description: "read" }], dispatch: async () => ({ ok: true, content: "ok" }) };
}

test("scheduler dispatches dependency-ready tasks then their dependents", async () => {
  const store = new CampaignStore(":memory:");
  const runs = [];
  const scheduler = new Scheduler({
    store,
    resolveRuntime: async () => runtime(),
    taskRunner: { async run({ task }) { runs.push(task.key); return { result: { summary: `${task.key} done` }, usage: {} }; } },
    tickIntervalMs: 60_000,
  });
  try {
    planned(store, [task("first"), task("second", ["first"])]);
    await scheduler.start();
    await eventually(() => store.getCampaign("owner-a", "cmp-test").tasks.every((item) => item.status === "succeeded"));
    assert.deepEqual(runs, ["first", "second"]);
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
    taskRunner: { async run({ task }) { return { result: { summary: `${task.key} done` }, usage: {} }; } },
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

test("scheduler honors exclusive resource leases across campaigns", async () => {
  const store = new CampaignStore(":memory:");
  const releases = [];
  const started = [];
  const scheduler = new Scheduler({
    store,
    resolveRuntime: async () => runtime(),
    taskRunner: { run({ task }) { started.push(task.key); return new Promise((resolve) => releases.push(() => resolve({ result: { summary: "done" }, usage: {} }))); } },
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
