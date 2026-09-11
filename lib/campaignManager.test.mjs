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
  return {
    apiKey: "key", model: "model", plannerModel: "planner-model", criticModel: "critic-model",
    criticEnabled: true, criticFailurePolicy: "fail_closed", instanceSummary: "device",
    toolDefs: [{ name: "get_instance_info", description: "Read device metadata" }],
  };
}

function contractTask(key = "inspect", overrides = {}) {
  return {
    key, title: key === "inspect" ? "Inspect" : key, instructions: key,
    objective: `Complete ${key}`, objectiveType: "investigation", inputs: ["campaign objective"],
    expectedOutputs: ["structured result"],
    acceptanceCriteria: [{ id: `${key}-done`, description: `${key} is complete`, measurement: "task result is persisted", evidenceTypes: ["device_metadata"] }],
    stopConditions: [{ id: "budget", condition: "budget reached", action: "stop" }],
    impact: { level: "low", rationale: "read only" },
    recovery: { strategy: "none required", steps: [], irreversibilityAccepted: false, irreversibilityRationale: "" },
    evidenceRetention: { retain: ["task_result"], rationale: "review" },
    budgets: { maxToolCalls: 10, maxDurationSeconds: 300, maxArtifacts: 1 },
    dependencies: [], resources: [], allowedTools: ["get_instance_info"], maxAttempts: 2,
    ...overrides,
  };
}

const plan = { tasks: [contractTask()] };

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

test("source enrichment completes before planning and failures remain explicit", async () => {
  const previous = process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST;
  process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST = "example.com";
  const store = new CampaignStore(":memory:");
  const received = [];
  const manager = new CampaignManager({
    store, scheduler: scheduler(), resolveRuntime: async () => runtime(),
    resolveSource: async (uri) => {
      if (uri.endsWith("/failed")) throw Object.assign(new Error("timed out"), { code: "timeout", extractionStatus: "timeout" });
      return {
        status: "resolved", originalUri: uri, finalUri: uri, retrievedAt: "2026-09-11T00:00:00.000Z",
        contentSha256: "b".repeat(64), contentType: "text/plain", byteLength: 8,
        extractionStatus: "extracted", extractedText: "evidence", redirects: [], redactions: {},
      };
    },
    orchestrator: { async plan(input) { received.push(input); return { plan, usage: {} }; } },
  });
  try {
    manager.create({
      id: "cmp-enriched", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "inspect",
      resolveReferences: true,
      researchMaterial: { references: ["https://example.com/good", "https://example.com/failed"] },
    });
    const campaign = await eventually(() => {
      const value = store.getCampaign("owner-a", "cmp-enriched");
      return value.status === "awaiting_approval" ? value : null;
    });
    assert.deepEqual(campaign.externalSources.map((source) => source.status), ["resolved", "failed"]);
    assert.equal(received[0].externalSources[0].extractedText, "evidence");
    assert.equal(received[0].externalSources[1].extractionStatus, "timeout");
  } finally {
    store.close();
    if (previous == null) delete process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST;
    else process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST = previous;
  }
});

test("planning persists evidence-gated and reviewer-selected methodologies", async () => {
  const store = new CampaignStore(":memory:");
  const received = [];
  const manager = new CampaignManager({
    store, scheduler: scheduler(), resolveRuntime: async () => runtime(),
    orchestrator: {
      async plan(input) {
        received.push(input);
        return { plan: { ...plan, methodology: input.methodology }, usage: {} };
      },
    },
  });
  try {
    manager.create({
      id: "cmp-auto-methodology", ownerIdentity: "owner-a", instanceId: "vm-1",
      objective: "Assess CVE-2099-1234",
    });
    const automatic = await eventually(() => {
      const value = store.getCampaign("owner-a", "cmp-auto-methodology");
      return value.status === "awaiting_approval" ? value : null;
    });
    assert.equal(received[0].methodology.key, "general-investigation");
    assert.equal(received[0].methodology.candidateKey, "cve-reproduction");
    assert.equal(automatic.methodology.key, "general-investigation");

    manager.create({
      id: "cmp-reviewer-methodology", ownerIdentity: "owner-a", instanceId: "vm-1",
      objective: "Assess CVE-2099-1234", methodologyRequestedKey: "cve-reproduction",
      researchMaterial: { references: ["https://example.test/advisory"] },
    });
    const reviewer = await eventually(() => {
      const value = store.getCampaign("owner-a", "cmp-reviewer-methodology");
      return value.status === "awaiting_approval" ? value : null;
    });
    assert.equal(received[1].methodology.key, "cve-reproduction");
    assert.equal(received[1].methodology.selection, "reviewer");
    assert.equal(reviewer.methodology.key, "cve-reproduction");
    assert.equal(reviewer.planRevisions[0].methodology.version, "1");
  } finally { store.close(); }
});

test("planning receives independent planner and critic configuration", async () => {
  const store = new CampaignStore(":memory:");
  let received;
  const manager = new CampaignManager({
    store, scheduler: scheduler(), resolveRuntime: async () => runtime(),
    orchestrator: { async plan(input) { received = input; return { plan, usage: {} }; } },
  });
  try {
    manager.create({ id: "cmp-models", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "inspect" });
    await eventually(() => store.getCampaign("owner-a", "cmp-models").status === "awaiting_approval");
    assert.equal(received.model, "planner-model");
    assert.equal(received.criticModel, "critic-model");
    assert.equal(received.criticEnabled, true);
    assert.equal(received.criticFailurePolicy, "fail_closed");
  } finally { store.close(); }
});

test("grounded intake reaches a durable no-task disposition", async () => {
  const store = new CampaignStore(":memory:");
  let received;
  const manager = new CampaignManager({
    store, scheduler: scheduler(), resolveRuntime: async () => runtime(),
    orchestrator: { async plan(input) { received = input; return { plan: { disposition: "needs_input", questions: [{ key: "source", prompt: "Provide a source", blocking: true }], limitations: ["Technical basis missing"], tasks: [] }, usage: {} }; } },
  });
  try {
    manager.create({
      id: "cmp-grounded", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "Assess CVE-2099-1234",
      campaignMode: "real", targetOutcome: "applicability", researchMaterial: { references: ["https://example.test/advisory"] },
      deviceSnapshot: { id: "vm-1", osVersion: "18" },
    });
    const waiting = await eventually(() => {
      const value = store.getCampaign("owner-a", "cmp-grounded");
      return value.status === "needs_input" ? value : null;
    });
    assert.equal(waiting.disposition, "needs_input");
    assert.equal(waiting.tasks.length, 0);
    assert.equal(received.campaignMode, "real");
    assert.equal(received.targetOutcome, "applicability");
    assert.deepEqual(received.researchMaterial.references, ["https://example.test/advisory"]);
    assert.equal(received.deviceSnapshot.osVersion, "18");
  } finally { store.close(); }
});

test("answer submission replans with immutable answer context", async () => {
  const store = new CampaignStore(":memory:");
  const received = [];
  const manager = new CampaignManager({
    store, scheduler: scheduler(), resolveRuntime: async () => runtime(),
    orchestrator: {
      async plan(input) {
        received.push(input);
        if (received.length === 1) return { plan: { disposition: "needs_input", questions: [{ key: "source", prompt: "Provide a source", type: "reference", blocking: true }], tasks: [] }, usage: {} };
        return { plan, usage: {} };
      },
    },
  });
  try {
    manager.create({ id: "cmp-answer", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "assess" });
    const waiting = await eventually(() => {
      const value = manager.get("owner-a", "cmp-answer");
      return value.status === "needs_input" ? value : null;
    });
    const replanning = manager.answer("owner-a", waiting.id, [{ questionKey: "source", value: "artifact-1" }], waiting.revision);
    assert.equal(replanning.status, "planning");
    await eventually(() => store.getCampaign("owner-a", waiting.id).status === "awaiting_approval");
    assert.equal(received[1].questions[0].key, "source");
    assert.equal(received[1].answers[0].value, "artifact-1");
    assert.equal(received[1].answers[0].active, true);
  } finally { store.close(); }
});

test("review projects visible approval blockers and exact authority scope", async () => {
  const store = new CampaignStore(":memory:");
  const manager = new CampaignManager({
    store, scheduler: scheduler(), resolveRuntime: async () => runtime(),
    resolveApprovalReadiness: () => ({ campaignCredential: false, anthropicApiKey: true }),
    orchestrator: { async plan() { return { plan, usage: {} }; } },
  });
  try {
    manager.create({ id: "cmp-review", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "inspect" });
    const reviewable = await eventually(() => {
      const value = manager.get("owner-a", "cmp-review");
      return value.status === "awaiting_approval" ? value : null;
    });
    assert.equal(reviewable.approvalReview.canApprove, false);
    assert.deepEqual(reviewable.approvalReview.releasableTaskKeys, ["inspect"]);
    assert.equal(reviewable.approvalReview.impactCeiling, "destructive");
    assert.match(reviewable.approvalReview.blockingReasons[0].message, /Corellium campaign token/);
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
    const approved = manager.approve("owner-a", "cmp-test", draft.revision, ["get_instance_info"]);
    assert.equal(approved.status, "running");
    assert.equal(approved.tasks[0].status, "pending");
    assert.deepEqual(approved.approvalHistory[0].releasedTaskKeys, ["inspect"]);
    assert.equal(approved.approvalHistory[0].impactCeiling, "destructive");
    await eventually(() => fakeScheduler.pumps > 0);
  } finally { store.close(); }
});

test("approval rejects persisted semantic blockers", async () => {
  const store = new CampaignStore(":memory:");
  const fakeScheduler = scheduler();
  const manager = new CampaignManager({ store, scheduler: fakeScheduler, resolveRuntime: async () => runtime(), orchestrator: { async plan() { return { plan, usage: {} }; } } });
  try {
    manager.create({ id: "cmp-blocked", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "inspect" });
    const campaign = await eventually(() => {
      const value = store.getCampaign("owner-a", "cmp-blocked");
      return value.status === "awaiting_approval" ? value : null;
    });
    const blocked = {
      contractVersion: "1", validatorVersion: "1", status: "blocked",
      counts: { blocker: 1, warning: 0, advisory: 0 },
      findings: [{ severity: "blocker", category: "tool_fit", location: "tasks.inspect", message: "Unavailable evidence", remediation: "Revise the task", origin: "deterministic", validatorVersion: "1" }],
    };
    store.db.prepare("UPDATE campaigns SET quality_report_json=? WHERE id=?").run(JSON.stringify(blocked), campaign.id);
    assert.throws(() => manager.approve("owner-a", campaign.id, campaign.revision, ["get_instance_info"]), (error) => {
      assert.equal(error.code, "INVALID_LIFECYCLE");
      assert.equal(error.validationErrors[0].category, "tool_fit");
      return true;
    });
    assert.equal(store.getCampaign("owner-a", campaign.id).status, "awaiting_approval");
    assert.equal(fakeScheduler.pumps, 0);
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
        return { decision: { action: "revise", add_tasks: [contractTask("follow-up", { title: "Follow", instructions: "follow", dependencies: ["inspect"] })] }, usage: {} };
      },
    },
  });
  try {
    manager.create({ id: "cmp-test", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "inspect" });
    let campaign = await eventually(() => {
      const value = store.getCampaign("owner-a", "cmp-test");
      return value.status === "awaiting_approval" ? value : null;
    });
    campaign = manager.approve("owner-a", "cmp-test", campaign.revision, ["get_instance_info"]);
    const claimed = store.claimTask(campaign.tasks[0].id, { now: 2000 });
    store.completeAttempt(claimed.attempt.id, {
      outcome: "satisfied",
      acceptanceChecks: [{ criterionId: "inspect-done", status: "satisfied", reason: "result persisted", evidence: [] }],
      recommendedDisposition: "continue", completionMode: "explicit", summary: "done",
    }, { now: 2001 });
    await manager.checkpoint("cmp-test", "final");
    campaign = store.getCampaign("owner-a", "cmp-test");
    assert.equal(campaign.status, "running");
    assert.equal(campaign.tasks.find((task) => task.key === "follow-up").status, "pending");
  } finally { store.close(); }
});

test("checkpoint answers trigger an input-answered reconsideration before scheduling", async () => {
  const store = new CampaignStore(":memory:");
  const fakeScheduler = scheduler();
  const checkpointInputs = [];
  const manager = new CampaignManager({
    store, scheduler: fakeScheduler, resolveRuntime: async () => runtime(),
    orchestrator: {
      async plan() { return { plan, usage: {} }; },
      async checkpoint(input) {
        checkpointInputs.push(input);
        if (checkpointInputs.length === 1) return { decision: {
          action: "needs_input",
          questions: [{ key: "scope", prompt: "Confirm the scope", reason: "Required for safe continuation", type: "text", options: [], blocking: true, resolves: ["scope"] }],
          reason: "Scope is missing",
        }, usage: {} };
        return { decision: { action: "revise", add_tasks: [], update_tasks: [], cancel_tasks: [] }, usage: {} };
      },
    },
  });
  try {
    manager.create({ id: "cmp-checkpoint-answer", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "inspect" });
    let campaign = await eventually(() => {
      const value = store.getCampaign("owner-a", "cmp-checkpoint-answer");
      return value.status === "awaiting_approval" ? value : null;
    });
    campaign = manager.approve("owner-a", campaign.id, campaign.revision, ["get_instance_info"]);
    await manager.checkpoint(campaign.id, "blocked");
    campaign = store.getCampaign("owner-a", campaign.id);
    assert.equal(campaign.status, "needs_input");
    assert.equal(campaign.tasks.length, 1);
    const resumed = manager.answer("owner-a", campaign.id, [{ questionKey: "scope", value: "read only" }], campaign.revision);
    assert.equal(resumed.status, "running");
    await eventually(() => checkpointInputs.length === 2);
    assert.equal(checkpointInputs[1].trigger, "input_answered");
    assert.equal(checkpointInputs[1].campaign.answers[0].value, "read only");
    assert.equal(store.getCampaign("owner-a", campaign.id).status, "running");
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
