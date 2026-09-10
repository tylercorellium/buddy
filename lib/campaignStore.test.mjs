import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { CampaignStore } from "./campaignStore.mjs";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-campaign-"));
  const dbPath = path.join(dir, "scheduler.db");
  const store = new CampaignStore(dbPath);
  return {
    store,
    dbPath,
    close() {
      try { store.close(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    },
  };
}

function tasks() {
  return [
    {
      key: "inspect",
      title: "Inspect",
      instructions: "Inspect the target",
      allowedTools: ["read_file"],
      dependencies: [],
      resources: [{ key: "cpu:analysis", mode: "shared" }],
      maxAttempts: 2,
    },
    {
      key: "verify",
      title: "Verify",
      instructions: "Verify the result",
      allowedTools: ["device_tap"],
      dependencies: ["inspect"],
      resources: [],
      maxAttempts: 2,
    },
  ];
}

function createPlanned(store, now = 1000) {
  const campaign = store.createCampaign({
    id: "cmp-test",
    ownerIdentity: "owner-a",
    instanceId: "vm-1",
    objective: "Inspect target",
    checkpointThreshold: 2,
  }, now);
  return store.installPlan("owner-a", campaign.id, tasks(), {
    expectedRevision: campaign.revision,
    knownTools: ["read_file", "device_tap"],
    now: now + 1,
  });
}

test("migrates legacy v1 without deleting credentials or schedule rows", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-campaign-migrate-"));
  const dbPath = path.join(dir, "scheduler.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE automation_credentials(owner_identity TEXT NOT NULL, instance_id TEXT NOT NULL, token TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(owner_identity, instance_id));
    CREATE TABLE schedules(id TEXT PRIMARY KEY, objective TEXT);
    INSERT INTO automation_credentials VALUES('owner-a','vm-1','secret',1,1);
    INSERT INTO schedules VALUES('sch-old','legacy');
    PRAGMA user_version=1;
  `);
  db.close();
  const store = new CampaignStore(dbPath);
  try {
    assert.equal(store.db.prepare("PRAGMA user_version").get().user_version, 2);
    assert.equal(store.getCredential("owner-a", "vm-1"), "secret");
    assert.equal(store.db.prepare("SELECT count(*) count FROM schedules").get().count, 1);
    assert.equal(fs.statSync(dbPath).mode & 0o777, 0o600);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("planning persists a private campaign and atomically installs a reviewable graph", () => {
  const f = fixture();
  try {
    const campaign = f.store.createCampaign({
      id: "cmp-test",
      ownerIdentity: "owner-a",
      instanceId: "vm-1",
      objective: "Inspect target",
    }, 1000);
    assert.equal(campaign.status, "planning");
    assert.equal(f.store.getCampaign("owner-b", campaign.id), null);

    const planned = f.store.installPlan("owner-a", campaign.id, tasks(), {
      expectedRevision: campaign.revision,
      knownTools: ["read_file", "device_tap"],
      now: 1001,
    });
    assert.equal(planned.status, "awaiting_approval");
    assert.equal(planned.tasks.length, 2);
    assert.equal(planned.tasks.find((task) => task.key === "verify").resources[0].mode, "exclusive");
    assert.throws(
      () => f.store.installPlan("owner-a", campaign.id, [{ ...tasks()[0], dependencies: ["missing"] }], {
        expectedRevision: planned.revision,
      }),
      (error) => error.code === "INVALID_TASK_GRAPH"
    );
    assert.equal(f.store.getCampaign("owner-a", campaign.id).tasks.length, 2);
  } finally {
    f.close();
  }
});

test("whole-graph approval, dependency claims, results, and resource leases are durable", () => {
  const f = fixture();
  try {
    const planned = createPlanned(f.store);
    const approved = f.store.approveCampaign("owner-a", planned.id, planned.revision, ["read_file", "device_tap"], 1002);
    assert.equal(approved.status, "running");
    assert.ok(approved.tasks.every((task) => task.status === "pending"));
    assert.deepEqual(f.store.listReadyTasks().map((task) => task.key), ["inspect"]);

    const inspect = approved.tasks.find((task) => task.key === "inspect");
    const claimed = f.store.claimTask(inspect.id, { model: "model", now: 1003 });
    assert.equal(claimed.attempt.number, 1);
    assert.equal(f.store.listActiveLeases().length, 2);
    const result = f.store.completeAttempt(claimed.attempt.id, {
      summary: "Found target",
      findings: ["target exists"],
      artifacts: [{ id: "artifact-1" }],
    }, { usage: { total: 10 }, now: 1004 });
    assert.equal(result.summary, "Found target");
    assert.equal(f.store.listActiveLeases().length, 0);
    assert.deepEqual(f.store.listReadyTasks().map((task) => task.key), ["verify"]);

    f.store.close();
    f.store = new CampaignStore(f.dbPath);
    const loaded = f.store.getCampaign("owner-a", planned.id);
    assert.equal(loaded.tasks.find((task) => task.key === "inspect").result.findings[0], "target exists");
  } finally {
    f.close();
  }
});

test("exclusive resources block claims while shared resources coexist", () => {
  const f = fixture();
  try {
    const campaign = f.store.createCampaign({ id: "cmp-resource", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "parallel" }, 1000);
    const plan = [
      { key: "one", title: "One", instructions: "one", resources: [{ key: "db:x", mode: "shared" }], allowedTools: [] },
      { key: "two", title: "Two", instructions: "two", resources: [{ key: "db:x", mode: "shared" }], allowedTools: [] },
      { key: "three", title: "Three", instructions: "three", resources: [{ key: "db:x", mode: "exclusive" }], allowedTools: [] },
    ];
    const planned = f.store.installPlan("owner-a", campaign.id, plan, { expectedRevision: campaign.revision, now: 1001 });
    const approved = f.store.approveCampaign("owner-a", campaign.id, planned.revision, [], 1002);
    const byKey = Object.fromEntries(approved.tasks.map((task) => [task.key, task]));
    assert.ok(f.store.claimTask(byKey.one.id, { now: 1003 }));
    assert.ok(f.store.claimTask(byKey.two.id, { now: 1004 }));
    assert.equal(f.store.claimTask(byKey.three.id, { now: 1005 }), null);
  } finally {
    f.close();
  }
});

test("failed attempts retry then exhaust and restart reconciliation releases leases", () => {
  const f = fixture();
  try {
    const planned = createPlanned(f.store);
    const approved = f.store.approveCampaign("owner-a", planned.id, planned.revision, ["read_file", "device_tap"], 1002);
    const task = approved.tasks.find((item) => item.key === "inspect");
    let claim = f.store.claimTask(task.id, { now: 1003 });
    let failure = f.store.failAttempt(claim.attempt.id, "temporary", { now: 1004 });
    assert.equal(failure.exhausted, false);
    assert.equal(failure.task.status, "pending");

    claim = f.store.claimTask(task.id, { now: 1005 });
    failure = f.store.failAttempt(claim.attempt.id, "permanent", { now: 1006 });
    assert.equal(failure.exhausted, true);
    assert.equal(failure.task.status, "failed");

    const restartCampaign = f.store.createCampaign({
      id: "cmp-restart",
      ownerIdentity: "owner-a",
      instanceId: "vm-1",
      objective: "restart",
    }, 1007);
    const restartPlanned = f.store.installPlan("owner-a", restartCampaign.id, [{
      key: "restart-task",
      title: "Restart task",
      instructions: "Run across restart",
      allowedTools: [],
      resources: [],
      maxAttempts: 2,
    }], { expectedRevision: restartCampaign.revision, now: 1008 });
    const restartApproved = f.store.approveCampaign("owner-a", restartCampaign.id, restartPlanned.revision, [], 1009);
    const restartTask = restartApproved.tasks[0];
    claim = f.store.claimTask(restartTask.id, { now: 1010 });
    assert.ok(claim);
    const reconciled = f.store.reconcileOnBoot(1011);
    assert.equal(reconciled.attempts, 1);
    assert.equal(reconciled.retrying, 1);
    assert.equal(f.store.listActiveLeases().length, 0);
    assert.equal(f.store.getTask("owner-a", restartCampaign.id, restartTask.id).status, "pending");
  } finally {
    f.close();
  }
});

test("stable checkpoints record bounded input and apply approved additions", () => {
  const f = fixture();
  try {
    const planned = createPlanned(f.store);
    let running = f.store.approveCampaign("owner-a", planned.id, planned.revision, ["read_file", "device_tap"], 1002);
    const inspect = running.tasks.find((task) => task.key === "inspect");
    const attempt = f.store.claimTask(inspect.id, { now: 1003 }).attempt;
    f.store.completeAttempt(attempt.id, { summary: "done" }, { now: 1004 });
    running = f.store.getCampaign("owner-a", planned.id);
    const checkpoint = f.store.startCheckpoint("owner-a", planned.id, "completion_threshold", { truncated: false }, running.revision, 1005);
    assert.equal(checkpoint.sequence, 1);
    const revised = [
      ...running.tasks,
      { key: "report", title: "Report", instructions: "Report findings", dependencies: ["verify"], resources: [], allowedTools: [] },
    ];
    const complete = f.store.finishCheckpoint("owner-a", checkpoint.id, { complete: false, added: ["report"] }, {
      tasks: revised,
      knownTools: ["read_file", "device_tap"],
      now: 1006,
    });
    assert.equal(complete.status, "running");
    assert.equal(complete.tasks.find((task) => task.key === "report").status, "pending");
    assert.equal(complete.checkpoints[0].status, "succeeded");
    assert.equal(complete.completionsSinceCheckpoint, 0);
  } finally {
    f.close();
  }
});

test("terminal checkpoints cancel remaining executable tasks", () => {
  const f = fixture();
  try {
    const planned = createPlanned(f.store);
    let campaign = f.store.approveCampaign("owner-a", planned.id, planned.revision, ["read_file", "device_tap"], 1002);
    const inspect = campaign.tasks.find((task) => task.key === "inspect");
    const attempt = f.store.claimTask(inspect.id, { now: 1003 }).attempt;
    f.store.completeAttempt(attempt.id, { summary: "done" }, { now: 1004 });
    campaign = f.store.getCampaign("owner-a", planned.id);
    const checkpoint = f.store.startCheckpoint("owner-a", planned.id, "final", {}, campaign.revision, 1005);
    campaign = f.store.finishCheckpoint("owner-a", checkpoint.id, { complete: true, summary: "complete" }, { now: 1006 });
    const pending = campaign.tasks.find((task) => task.key === "verify");
    assert.equal(campaign.status, "completed");
    assert.equal(pending.status, "cancelled");
    assert.equal(pending.endedAt, 1006);
    assert.match(pending.error, /completed at checkpoint/);
  } finally {
    f.close();
  }
});

test("event replay and terminal campaign transitions remain owner scoped", () => {
  const f = fixture();
  try {
    const planned = createPlanned(f.store);
    const sequence = f.store.appendEvent("owner-a", planned.id, "progress", { value: 1 }, 1002);
    assert.ok(sequence > 0);
    assert.deepEqual(f.store.listEvents("owner-b", planned.id), []);
    assert.equal(f.store.listEvents("owner-a", planned.id, sequence - 1).at(-1).type, "progress");
    const rejected = f.store.transitionCampaign("owner-a", planned.id, "rejected", { expectedRevision: planned.revision, reason: "not useful", now: 1003 });
    assert.equal(rejected.status, "rejected");
    assert.equal(f.store.deleteCampaign("owner-b", planned.id), false);
    assert.equal(f.store.deleteCampaign("owner-a", planned.id), true);
  } finally {
    f.close();
  }
});
