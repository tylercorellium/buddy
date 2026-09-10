import assert from "node:assert/strict";
import test from "node:test";

import { CampaignManager } from "./campaignManager.mjs";
import { CampaignStore } from "./campaignStore.mjs";

function eventually(predicate, turns = 30) {
  return new Promise((resolve, reject) => {
    const check = () => {
      try {
        const value = predicate();
        if (value) return resolve(value);
        if (!turns--) return reject(new Error("condition not reached"));
        setImmediate(check);
      } catch (error) { reject(error); }
    };
    check();
  });
}

function scheduler() {
  return {
    pumps: 0,
    abortedTasks: [],
    setCheckpointHandler(handler) { this.checkpoint = handler; },
    setEventHandler(handler) { this.event = handler; },
    abortTask(taskId) { this.abortedTasks.push(taskId); },
    abortCampaign() {},
    async pump() { this.pumps++; },
  };
}

function runtime() {
  return { apiKey: "key", model: "model", instanceSummary: "device", toolDefs: [{ name: "read", description: "read" }] };
}

const plan = { tasks: [{ key: "inspect", title: "Inspect", instructions: "inspect", dependencies: [], resources: [], allowedTools: ["read"], maxAttempts: 2 }] };

test("create persists planning before asynchronously installing a reviewable plan", async () => {
  const store = new CampaignStore(":memory:");
  const gate = {};
  gate.promise = new Promise((resolve) => { gate.resolve = resolve; });
  let observed;
  const manager = new CampaignManager({
    store, scheduler: scheduler(), resolveRuntime: async () => runtime(),
    orchestrator: { async plan() { observed = store.getCampaign("owner-a", "cmp-test").status; await gate.promise; return { plan, usage: {} }; } },
  });
  try {
    const campaign = manager.create({ id: "cmp-test", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "inspect" });
    assert.equal(campaign.status, "planning");
    await eventually(() => observed);
    assert.equal(observed, "planning");
    gate.resolve();
    await eventually(() => store.getCampaign("owner-a", "cmp-test").status === "awaiting_approval");
  } finally { store.close(); }
});

test("approval releases the whole graph and pumps scheduler", async () => {
  const store = new CampaignStore(":memory:");
  const fakeScheduler = scheduler();
  const manager = new CampaignManager({ store, scheduler: fakeScheduler, resolveRuntime: async () => runtime(), orchestrator: { async plan() { return { plan, usage: {} }; } } });
  try {
    manager.create({ id: "cmp-test", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "inspect" });
    const draft = await eventually(() => {
      const value = store.getCampaign("owner-a", "cmp-test");
      return value.status === "awaiting_approval" ? value : null;
    });
    const approved = manager.approve("owner-a", "cmp-test", draft.revision, ["read"]);
    assert.equal(approved.status, "running");
    assert.equal(approved.tasks[0].status, "pending");
    await eventually(() => fakeScheduler.pumps > 0);
  } finally { store.close(); }
});

test("task cancellation aborts only an owned task", async () => {
  const store = new CampaignStore(":memory:");
  const fakeScheduler = scheduler();
  const manager = new CampaignManager({ store, scheduler: fakeScheduler, resolveRuntime: async () => runtime(), orchestrator: { async plan() { return { plan, usage: {} }; } } });
  try {
    manager.create({ id: "cmp-test", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "inspect" });
    const campaign = await eventually(() => {
      const value = store.getCampaign("owner-a", "cmp-test");
      return value.status === "awaiting_approval" ? value : null;
    });
    const taskId = campaign.tasks[0].id;
    assert.equal(manager.transitionTask("owner-b", "cmp-test", taskId, "cancelled"), null);
    assert.deepEqual(fakeScheduler.abortedTasks, []);
    assert.ok(manager.transitionTask("owner-a", "cmp-test", taskId, "cancelled"));
    assert.deepEqual(fakeScheduler.abortedTasks, [taskId]);
  } finally { store.close(); }
});

test("checkpoint applies approved additions and resumes execution", async () => {
  const store = new CampaignStore(":memory:");
  const fakeScheduler = scheduler();
  const manager = new CampaignManager({
    store, scheduler: fakeScheduler, resolveRuntime: async () => runtime(),
    orchestrator: {
      async plan() { return { plan, usage: {} }; },
      async checkpoint() {
        return { decision: { action: "revise", add_tasks: [{ key: "follow-up", title: "Follow", instructions: "follow", dependencies: ["inspect"], resources: [], allowedTools: ["read"] }] }, usage: {} };
      },
    },
  });
  try {
    manager.create({ id: "cmp-test", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "inspect" });
    let campaign = await eventually(() => {
      const value = store.getCampaign("owner-a", "cmp-test");
      return value.status === "awaiting_approval" ? value : null;
    });
    campaign = manager.approve("owner-a", "cmp-test", campaign.revision, ["read"]);
    const claimed = store.claimTask(campaign.tasks[0].id, { now: 2000 });
    store.completeAttempt(claimed.attempt.id, { summary: "done" }, { now: 2001 });
    await manager.checkpoint("cmp-test", "final");
    campaign = store.getCampaign("owner-a", "cmp-test");
    assert.equal(campaign.status, "running");
    assert.equal(campaign.tasks.find((task) => task.key === "follow-up").status, "pending");
  } finally { store.close(); }
});

test("campaign list exposes actual task counts", async () => {
  const store = new CampaignStore(":memory:");
  const manager = new CampaignManager({ store, scheduler: scheduler(), resolveRuntime: async () => runtime(), orchestrator: { async plan() { return { plan, usage: {} }; } } });
  try {
    manager.create({ id: "cmp-test", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "inspect" });
    await eventually(() => store.getCampaign("owner-a", "cmp-test").status === "awaiting_approval");
    const [campaign] = manager.list("owner-a", "vm-1");
    assert.equal(campaign.counts.total, 1);
    assert.equal(campaign.counts.draft, 1);
  } finally { store.close(); }
});

test("SSE subscribers replay persisted events", () => {
  const store = new CampaignStore(":memory:");
  const manager = new CampaignManager({ store, scheduler: scheduler(), resolveRuntime: async () => runtime(), orchestrator: {} });
  try {
    store.createCampaign({ id: "cmp-test", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "inspect" }, 1000);
    const writes = [];
    const res = { writableEnded: false, write(value) { writes.push(value); }, end() { this.writableEnded = true; } };
    const unsubscribe = manager.subscribe("owner-a", "cmp-test", res, 0);
    assert.equal(typeof unsubscribe, "function");
    assert.match(writes[0], /campaign_created/);
    store.appendEvent("owner-a", "cmp-test", "progress", { value: 1 }, 1001);
    manager.notify("cmp-test");
    assert.match(writes.at(-1), /progress/);
    unsubscribe();
  } finally { store.close(); }
});
