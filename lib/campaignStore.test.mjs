import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { controlWaiverIsActive } from "./campaignControls.mjs";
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
    assert.equal(store.db.prepare("PRAGMA user_version").get().user_version, 15);
    assert.equal(store.getCredential("owner-a", "vm-1"), "secret");
    assert.equal(store.db.prepare("SELECT count(*) count FROM schedules").get().count, 1);
    assert.equal(fs.statSync(dbPath).mode & 0o777, 0o600);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("migrates v14 to v15 without changing campaigns or source provenance", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-campaign-v14-migrate-"));
  const dbPath = path.join(dir, "scheduler.db");
  let store = new CampaignStore(dbPath);
  try {
    store.createCampaign({
      id: "cmp-v14", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "Preserve",
      resolveReferences: true, researchMaterial: { references: ["https://example.test/source"] },
    }, 1);
    store.db.prepare("INSERT INTO campaign_external_sources(id, campaign_id, original_uri, final_uri, status, retrieved_at, content_sha256, content_type, byte_length, extraction_status, extracted_text, redirects_json, redactions_json, created_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("src-v14", "cmp-v14", "https://example.test/source", "https://example.test/source", "resolved", "2026-09-01T00:00:00.000Z", "a".repeat(64), "text/plain", 8, "extracted", "evidence", "[]", "{}", 1, 2);
    store.db.exec("DROP INDEX campaign_telemetry_created_idx; DROP TABLE campaign_telemetry; PRAGMA user_version=14;");
    store.close();

    store = new CampaignStore(dbPath);
    assert.equal(store.db.prepare("PRAGMA user_version").get().user_version, 15);
    assert.equal(store.getCampaign("owner-a", "cmp-v14").objective, "Preserve");
    assert.equal(store.db.prepare("SELECT content_sha256 FROM campaign_external_sources WHERE id='src-v14'").get().content_sha256, "a".repeat(64));
    assert.deepEqual(store.db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(store.db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.deepEqual(store.db.prepare("PRAGMA table_info(campaign_telemetry)").all().map((column) => column.name), ["id", "event_type", "fields_json", "created_at"]);
  } finally {
    try { store.close(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test("migrates a v2 campaign graph without orphaning task rows", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-campaign-v2-migrate-"));
  const dbPath = path.join(dir, "scheduler.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE campaigns (
      id TEXT PRIMARY KEY,
      owner_identity TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      objective TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('planning','awaiting_approval','running','checkpointing','completed','failed','rejected','cancelled')),
      revision INTEGER NOT NULL DEFAULT 1,
      checkpoint_threshold INTEGER NOT NULL DEFAULT 5,
      completions_since_checkpoint INTEGER NOT NULL DEFAULT 0,
      summary TEXT,
      key_findings_json TEXT NOT NULL DEFAULT '[]',
      validation_errors_json TEXT NOT NULL DEFAULT '[]',
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      approved_at INTEGER,
      ended_at INTEGER,
      last_checkpoint_at INTEGER
    );
    CREATE TABLE campaign_tasks (
      id TEXT PRIMARY KEY,
      campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      task_key TEXT NOT NULL
    );
    INSERT INTO campaigns(id, owner_identity, instance_id, objective, status, revision, created_at, updated_at)
      VALUES('cmp-old','owner-a','vm-1','Legacy campaign','running',4,1,2);
    INSERT INTO campaign_tasks VALUES('tsk-old','cmp-old','inspect');
    PRAGMA user_version=2;
  `);
  db.close();

  const store = new CampaignStore(dbPath);
  try {
    const campaign = store.db.prepare("SELECT status, disposition FROM campaigns WHERE id='cmp-old'").get();
    assert.equal(campaign.status, "running");
    assert.equal(campaign.disposition, "ready");
    assert.equal(store.db.prepare("SELECT campaign_id FROM campaign_tasks WHERE id='tsk-old'").get().campaign_id, "cmp-old");
    assert.deepEqual(store.db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("methodology snapshots persist across plans, checkpoints, and restart", () => {
  const f = fixture();
  try {
    let campaign = f.store.createCampaign({
      id: "cmp-methodology",
      ownerIdentity: "owner-a",
      instanceId: "vm-1",
      objective: "Assess CVE-2099-1234",
      methodologyRequestedKey: "cve-reproduction",
    }, 1000);
    const methodology = {
      key: "cve-reproduction",
      name: "CVE Reproduction",
      version: "1",
      selection: "reviewer",
      requestedKey: "cve-reproduction",
      candidateKey: null,
      classificationReason: "Selected explicitly by the reviewer",
      supportedOutcomes: ["applicability"],
      requiredInputs: ["authoritative source"],
      requiredControls: [],
      stageTemplate: [],
      qualityRules: ["source required"],
      toolPolicyHints: ["read first"],
    };
    campaign = f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "ready",
      campaignMode: "real",
      methodology,
      campaignSuccessCriteria: [{ id: "done", description: "Done", measurement: "Evidence exists", required: true }],
      tasks: tasks(),
    }, {
      expectedRevision: campaign.revision,
      knownTools: ["read_file", "device_tap"],
      now: 1001,
    });
    assert.deepEqual(campaign.methodology, methodology);
    assert.equal(campaign.methodologyRequestedKey, "cve-reproduction");
    assert.deepEqual(campaign.planRevisions[0].methodology, methodology);

    campaign = f.store.approveCampaign("owner-a", campaign.id, campaign.revision, ["read_file", "device_tap"], 1002);
    const checkpoint = f.store.startCheckpoint("owner-a", campaign.id, "final", { bounded: true }, campaign.revision, 1003);
    assert.deepEqual(checkpoint.methodology, methodology);
    f.store.failCheckpoint("owner-a", checkpoint.id, "stop", 1004);

    f.store.close();
    const reopened = new CampaignStore(f.dbPath);
    f.store = reopened;
    const restored = reopened.getCampaign("owner-a", campaign.id);
    assert.deepEqual(restored.methodology, methodology);
    assert.deepEqual(restored.planRevisions[0].methodology, methodology);
    assert.deepEqual(restored.checkpoints[0].methodology, methodology);
    assert.deepEqual(reopened.db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    f.close();
  }
});

test("historical campaigns project an explicit legacy methodology", () => {
  const f = fixture();
  try {
    const created = f.store.createCampaign({
      id: "cmp-legacy-methodology",
      ownerIdentity: "owner-a",
      instanceId: "vm-1",
      objective: "Historical objective",
    }, 1000);
    assert.equal(created.methodology, null);
    f.store.db.prepare("UPDATE campaigns SET status='completed', disposition='ready' WHERE id=?").run(created.id);
    const campaign = f.store.getCampaign("owner-a", created.id);
    assert.equal(campaign.methodology.key, "legacy-unclassified");
    assert.equal(campaign.methodology.version, "0");
  } finally {
    f.close();
  }
});

test("changing methodology before approval invalidates the graph and preserves answers", () => {
  const f = fixture();
  try {
    let campaign = f.store.createCampaign({
      id: "cmp-methodology-change",
      ownerIdentity: "owner-a",
      instanceId: "vm-1",
      objective: "Inspect target",
    }, 1000);
    campaign = f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "needs_input",
      methodology: {
        key: "general-investigation", name: "General Investigation", version: "1",
        supportedOutcomes: [], requiredInputs: [], stageTemplate: [], qualityRules: [], toolPolicyHints: [],
      },
      questions: [{ key: "basis", prompt: "Provide basis", blocking: true }],
    }, { expectedRevision: campaign.revision, now: 1001 });
    campaign = f.store.submitAnswers("owner-a", campaign.id, [{ questionKey: "basis", value: "Provided" }], campaign.revision, 1002);
    campaign = f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "ready",
      methodology: {
        key: "general-investigation", name: "General Investigation", version: "1",
        supportedOutcomes: [], requiredInputs: [], stageTemplate: [], qualityRules: [], toolPolicyHints: [],
      },
      tasks: tasks(),
    }, { expectedRevision: campaign.revision, knownTools: ["read_file", "device_tap"], now: 1003 });
    campaign = f.store.updateCampaign("owner-a", campaign.id, {
      methodologyRequestedKey: "cve-reproduction",
    }, campaign.revision, 1004);
    assert.equal(campaign.status, "planning");
    assert.equal(campaign.methodologyRequestedKey, "cve-reproduction");
    assert.equal(campaign.tasks.length, 0);
    assert.equal(campaign.answers.at(-1).value, "Provided");
  } finally {
    f.close();
  }
});

test("structured intake and no-task dispositions persist durably", () => {
  const f = fixture();
  try {
    const campaign = f.store.createCampaign({
      id: "cmp-grounded",
      ownerIdentity: "owner-a",
      instanceId: "vm-1",
      objective: "Assess CVE-2099-1234",
      campaignMode: "real",
      targetOutcome: "applicability",
      researchMaterial: { references: ["https://example.test/advisory"], affectedVersions: "1.x" },
      deviceSnapshot: { id: "vm-1", osVersion: "18.0", token: "secret" },
    }, 1000);
    assert.equal(campaign.campaignMode, "real");
    assert.equal(campaign.targetOutcome, "applicability");
    assert.deepEqual(campaign.deviceSnapshot, { id: "vm-1", osVersion: "18.0" });

    const waiting = f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "needs_input",
      questions: [{ key: "technical-basis", prompt: "Provide technical material", blocking: true }],
      claims: [{ id: "objective", type: "input_fact", text: "A CVE was named", sources: [{ type: "campaign_input", id: "objective" }] }],
      limitations: ["The identifier does not identify a component"],
    }, { expectedRevision: campaign.revision, now: 1001 });
    assert.equal(waiting.status, "needs_input");
    assert.equal(waiting.disposition, "needs_input");
    assert.equal(waiting.campaignMode, "real");
    assert.equal(waiting.tasks.length, 0);
    assert.throws(() => f.store.approveCampaign("owner-a", waiting.id, waiting.revision, [], 1002), (error) => error.code === "INVALID_LIFECYCLE");

    const replanning = f.store.updateCampaign("owner-a", waiting.id, {
      researchMaterial: { references: ["https://example.test/full-advisory"], affectedVersions: "1.0" },
    }, waiting.revision, 1003);
    assert.equal(replanning.status, "planning");
    assert.equal(replanning.disposition, null);
    assert.deepEqual(replanning.questions, []);

    const unsupported = f.store.installPlanningResult("owner-a", replanning.id, {
      disposition: "unsupported",
      unsupportedReason: "No authorized path exists",
    }, { expectedRevision: replanning.revision, now: 1004 });
    assert.equal(unsupported.status, "unsupported");
    assert.equal(unsupported.unsupportedReason, "No authorized path exists");
  } finally {
    f.close();
  }
});

test("versioned answers survive restart and trigger replanning", () => {
  const f = fixture();
  try {
    let campaign = f.store.createCampaign({
      id: "cmp-answers", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "Assess unknown issue",
    }, 1000);
    campaign = f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "needs_input",
      questions: [{ key: "technical-basis", prompt: "Provide a source", type: "reference", blocking: true }],
      claims: [{ id: "objective", type: "input_fact", text: "An assessment was requested", status: "supported", confidence: "high", scope: "unspecified", sources: [{ type: "campaign_input", id: "objective" }] }],
    }, { expectedRevision: campaign.revision, now: 1001 });
    const activeClaim = f.store.db.prepare("SELECT active FROM campaign_claims WHERE campaign_id=? AND claim_id='objective'").get(campaign.id);
    assert.equal(activeClaim.active, 1);
    campaign = f.store.submitAnswers("owner-a", campaign.id, [
      { questionKey: "technical-basis", value: "https://example.test/advisory" },
    ], campaign.revision, 1002);
    assert.equal(campaign.status, "planning");
    assert.equal(f.store.listClaims("owner-a", campaign.id).length, 0);
    assert.equal(f.store.listClaims("owner-a", campaign.id, { activeOnly: false }).length, 1);
    assert.equal(campaign.answers.length, 1);
    assert.equal(campaign.answers[0].version, 1);
    assert.equal(campaign.answers[0].active, true);

    campaign = f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "needs_input",
      questions: [{ key: "technical-basis", prompt: "Provide a corrected source", type: "reference", blocking: true }],
    }, { expectedRevision: campaign.revision, now: 1003 });
    campaign = f.store.submitAnswers("owner-a", campaign.id, [
      { questionKey: "technical-basis", value: "https://example.test/corrected" },
    ], campaign.revision, 1004);
    assert.deepEqual(campaign.answers.map((answer) => [answer.version, answer.active]), [[1, false], [2, true]]);
    assert.equal(campaign.answers[1].supersedesId, campaign.answers[0].id);

    f.store.close();
    f.store = new CampaignStore(f.dbPath);
    const restored = f.store.getCampaign("owner-a", campaign.id);
    assert.equal(restored.answers.length, 2);
    assert.equal(restored.answers[1].value, "https://example.test/corrected");
    assert.deepEqual(f.store.db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    f.close();
  }
});

test("answer submission validates lifecycle, question keys, and revision", () => {
  const f = fixture();
  try {
    let campaign = f.store.createCampaign({ id: "cmp-answer-errors", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "Assess" }, 1000);
    assert.throws(() => f.store.submitAnswers("owner-a", campaign.id, [{ questionKey: "missing", value: "x" }], campaign.revision, 1001), (error) => error.code === "INVALID_LIFECYCLE");
    campaign = f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "needs_input", questions: [{ key: "choice", prompt: "Choose", type: "single_choice", options: ["one", "two"], blocking: true }],
    }, { expectedRevision: campaign.revision, now: 1002 });
    assert.throws(() => f.store.submitAnswers("owner-a", campaign.id, [{ questionKey: "unknown", value: "one" }], campaign.revision, 1003), /unknown question/);
    assert.throws(() => f.store.submitAnswers("owner-a", campaign.id, [{ questionKey: "choice", value: "three" }], campaign.revision, 1003), /invalid option/);
    assert.throws(() => f.store.submitAnswers("owner-a", campaign.id, [{ questionKey: "choice", value: "one" }], campaign.revision - 1, 1003), (error) => error.code === "REVISION_CONFLICT");
    assert.equal(f.store.listAnswers("owner-b", campaign.id).length, 0);
  } finally {
    f.close();
  }
});

test("claim sources are campaign scoped, validated, timestamped, and durable", () => {
  const artifacts = new Map([["artifact-ok", { ownerIdentity: "owner-a", instanceId: "vm-1" }]]);
  const f = fixture();
  f.store.resolveClaimSource = ({ ownerIdentity, instanceId, source }) => {
    const artifact = source.type === "artifact" ? artifacts.get(source.id) : null;
    return artifact?.ownerIdentity === ownerIdentity && artifact?.instanceId === instanceId;
  };
  try {
    let campaign = f.store.createCampaign({
      id: "cmp-claims", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "Assess",
      deviceSnapshot: { id: "vm-1", osVersion: "18" },
      researchMaterial: { references: ["https://example.test/advisory"] },
    }, 1000);
    campaign = f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "needs_input", questions: [{ key: "basis", prompt: "Provide basis", blocking: true }], tasks: [],
    }, { expectedRevision: campaign.revision, now: 1001 });
    campaign = f.store.submitAnswers("owner-a", campaign.id, [{ questionKey: "basis", value: "advisory" }], campaign.revision, 1002);
    const answerId = campaign.answers[0].id;
    campaign = f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "unsupported", unsupportedReason: "No executable path",
      claims: [
        { id: "objective", type: "input_fact", text: "The objective requests assessment", status: "supported", confidence: "high", scope: "real_target", sources: [{ type: "campaign_input", id: "objective" }] },
        { id: "device", type: "input_fact", text: "The supplied snapshot names OS 18", status: "supported", confidence: "high", scope: "real_target", sources: [{ type: "device_snapshot", id: "osVersion" }] },
        { id: "answer", type: "input_fact", text: "The user supplied a basis", status: "supported", confidence: "high", scope: "real_target", sources: [{ type: "answer", id: answerId }] },
        { id: "artifact", type: "observation", text: "An owner-scoped artifact is available", status: "supported", confidence: "medium", scope: "real_target", sources: [{ type: "artifact", id: "artifact-ok" }] },
      ],
    }, { expectedRevision: campaign.revision, now: 1003 });
    assert.deepEqual(campaign.claims.map((claim) => [claim.id, claim.createdAt, claim.updatedAt]), [
      ["answer", 1003, 1003], ["artifact", 1003, 1003], ["device", 1003, 1003], ["objective", 1003, 1003],
    ]);
    assert.equal(f.store.db.prepare("SELECT count(*) count FROM campaign_claim_sources WHERE campaign_id=?").get(campaign.id).count, 4);
    assert.deepEqual(f.store.listClaimHistory("owner-a", campaign.id).map((claim) => [claim.id, claim.planningRevision, claim.recordedAt]), [
      ["answer", campaign.revision, 1003], ["artifact", campaign.revision, 1003], ["device", campaign.revision, 1003], ["objective", campaign.revision, 1003],
    ]);

    assert.throws(() => f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "unsupported", unsupportedReason: "No path",
      claims: [{ id: "bad-answer", type: "input_fact", text: "Unknown", status: "supported", confidence: "high", scope: "real_target", sources: [{ type: "answer", id: "ans-missing" }] }],
    }, { expectedRevision: campaign.revision, now: 1004 }), /unknown answer source/);
    assert.throws(() => f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "unsupported", unsupportedReason: "No path",
      claims: [{ id: "bad-artifact", type: "input_fact", text: "Unknown", status: "supported", confidence: "high", scope: "real_target", sources: [{ type: "artifact", id: "artifact-other" }] }],
    }, { expectedRevision: campaign.revision, now: 1004 }), /unknown artifact source/);
    assert.throws(() => f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "unsupported", unsupportedReason: "No path",
      claims: [{ id: "raw-url", type: "input_fact", text: "Unpersisted URL", status: "supported", confidence: "high", scope: "real_target", sources: [{ type: "external_source", id: "https:\/\/example.test" }] }],
    }, { expectedRevision: campaign.revision, now: 1004 }), /unknown external_source source/);

    f.store.close();
    f.store = new CampaignStore(f.dbPath, { resolveClaimSource: ({ source }) => source.type === "artifact" && source.id === "artifact-ok" });
    const restored = f.store.getCampaign("owner-a", campaign.id);
    assert.equal(restored.claims.find((claim) => claim.id === "answer").sources[0].id, answerId);
    assert.deepEqual(f.store.db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    f.close();
  }
});

test("task result sources must belong to the same campaign", () => {
  const f = fixture();
  try {
    const planned = createPlanned(f.store);
    const approved = f.store.approveCampaign("owner-a", planned.id, planned.revision, ["read_file", "device_tap"], 1002);
    const claimed = f.store.claimTask(approved.tasks.find((task) => task.key === "inspect").id, { now: 1003 });
    const result = f.store.completeAttempt(claimed.attempt.id, { summary: "done" }, { now: 1004 });
    const row = f.store.getCampaignInternal(planned.id);
    assert.equal(f.store._claimSourceExists(row, { type: "task_result", id: result.id }), true);

    const other = f.store.createCampaign({ id: "cmp-other", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "Other" }, 1005);
    assert.equal(f.store._claimSourceExists(f.store.getCampaignInternal(other.id), { type: "task_result", id: result.id }), false);
  } finally {
    f.close();
  }
});

test("planning may resolve an unspecified campaign mode", () => {
  const f = fixture();
  try {
    const campaign = f.store.createCampaign({
      id: "cmp-mode",
      ownerIdentity: "owner-a",
      instanceId: "vm-1",
      objective: "Create a controlled training exercise",
    }, 1000);
    const waiting = f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "needs_input",
      campaignMode: "synthetic",
      questions: [{ key: "scenario", prompt: "Which scenario should the exercise use?", blocking: true }],
    }, { expectedRevision: campaign.revision, now: 1001 });
    assert.equal(waiting.campaignMode, "synthetic");
  } finally {
    f.close();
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
      campaignMode: "real",
    }, 1000);
    assert.equal(campaign.status, "planning");
    assert.equal(f.store.getCampaign("owner-b", campaign.id), null);

    const planned = f.store.installPlan("owner-a", campaign.id, tasks(), {
      expectedRevision: campaign.revision,
      knownTools: ["read_file", "device_tap"],
      planningResult: { disposition: "ready", campaignMode: "unspecified", tasks: tasks() },
      now: 1001,
    });
    assert.equal(planned.status, "awaiting_approval");
    assert.equal(planned.campaignMode, "real");
    assert.equal(planned.tasks.length, 2);
    assert.equal(planned.tasks.find((task) => task.key === "verify").resources[0].mode, "exclusive");
    assert.equal(planned.tasks.find((task) => task.key === "inspect").contractVersion, 0);
    assert.deepEqual(planned.tasks.find((task) => task.key === "verify").dependencyContracts, [{
      taskKey: "inspect", requiredStatus: "succeeded", acceptedOutcomes: ["satisfied"],
      requiredEvidenceTypes: [], requiredCriteria: [],
    }]);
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

test("expanded task contracts round-trip through storage and restart", () => {
  const f = fixture();
  try {
    let campaign = f.store.createCampaign({ id: "cmp-contract", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "Assess" }, 1000);
    const contract = {
      key: "assess", title: "Assess", instructions: "Assess target", objective: "Determine applicability",
      objectiveType: "validation", inputs: ["campaign objective"], expectedOutputs: ["applicability determination"],
      acceptanceCriteria: [{ id: "determined", description: "Applicability is determined", measurement: "one supported or inconclusive finding is persisted", evidenceTypes: ["task_result"] }],
      stopConditions: [{ id: "budget", condition: "ten calls used", action: "stop" }],
      impact: { level: "high", rationale: "may alter runtime state" },
      recovery: {
        strategy: "reset application state",
        prerequisites: [{ id: "snapshot", type: "snapshot", description: "Known snapshot exists", required: true }],
        steps: ["stop app", "restore snapshot"],
        finalizers: [{ id: "restore", tool: "read_file", input: { path: "/snapshot-marker" }, description: "Verify restored snapshot", mandatory: true }],
        irreversibilityAccepted: false,
        irreversibilityRationale: "",
      },
      evidenceRetention: { retain: ["task_result", "artifact"], rationale: "support review" },
      budgets: { maxToolCalls: 10, maxDurationSeconds: 600, maxArtifacts: 3 },
      dependencies: [], allowedTools: ["read_file"], resources: [], maxAttempts: 2,
    };
    campaign = f.store.installPlan("owner-a", campaign.id, [contract], {
      expectedRevision: campaign.revision, knownTools: ["read_file"],
      toolDefs: [{ name: "read_file", description: "Read a file" }],
      requireTaskContracts: true, now: 1001,
    });
    assert.equal(campaign.tasks[0].objective, "Determine applicability");
    assert.equal(campaign.quality.status, "passed");
    assert.equal(campaign.quality.validatorVersion, "1");
    assert.equal(campaign.quality.scoring.dimensions.length, 8);
    assert.deepEqual(campaign.tasks[0].acceptanceCriteria, contract.acceptanceCriteria.map((criterion) => ({ ...criterion, required: true })));
    assert.deepEqual(campaign.tasks[0].recovery.steps, ["stop app", "restore snapshot"]);
    assert.deepEqual(campaign.tasks[0].budgets, { maxToolCalls: 10, maxDurationSeconds: 600, maxArtifacts: 3 });

    f.store.close();
    f.store = new CampaignStore(f.dbPath);
    const restored = f.store.getCampaign("owner-a", campaign.id);
    assert.deepEqual(restored.tasks[0].evidenceRetention, contract.evidenceRetention);
    assert.equal(restored.quality.status, "passed");
    assert.equal(restored.planRevisions.length, 1);
    assert.equal(restored.planRevisions[0].quality.scoring.version, "1");
    assert.deepEqual(f.store.db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    f.close();
  }
});

test("control waivers remain active across lifecycle revisions and expire", () => {
  const f = fixture();
  try {
    let campaign = f.store.createCampaign({
      id: "cmp-waiver", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "Reproduce supplied issue",
      campaignMode: "real", targetOutcome: "crash_reproducer",
    }, 1000);
    const methodology = {
      key: "test-controls", name: "Test Controls", version: "1",
      supportedOutcomes: ["crash_reproducer"], requiredInputs: [], stageTemplate: [], qualityRules: [], toolPolicyHints: [],
      requiredControls: [{
        key: "fixed-control", label: "Fixed control", controlRole: "negative_control",
        requiredForOutcomes: ["crash_reproducer"], minimumDistinctRuns: 1, minimumPassingRuns: 1,
        claimLimitation: "No differential claim is supported.",
      }],
    };
    const task = {
      key: "inspect", title: "Inspect", instructions: "Inspect", objective: "Inspect supplied target", objectiveType: "validation",
      inputs: ["supplied target"], expectedOutputs: ["structured result"],
      acceptanceCriteria: [{
        id: "observed", description: "Target observed", measurement: "one persisted observation", evidenceTypes: ["task_result"],
        reproducibility: { controlKeys: ["fixed-control"], minimumDistinctRuns: 1, minimumPassingRuns: 1 },
      }],
      stopConditions: [{ id: "stop", condition: "observation retained", action: "stop" }],
      impact: { level: "low", rationale: "read only" }, recovery: { strategy: "none", steps: [], irreversibilityAccepted: false, irreversibilityRationale: "" },
      evidenceRetention: { retain: ["task_result"], rationale: "review" }, budgets: { maxToolCalls: 1, maxDurationSeconds: 60, maxArtifacts: 0 },
      dependencies: [], allowedTools: [], resources: [], maxAttempts: 1,
    };
    campaign = f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "ready", campaignMode: "real", targetOutcome: "crash_reproducer", methodology, tasks: [task],
      claims: [{ id: "basis", type: "input_fact", text: "A supplied target is authorized", status: "supported", confidence: "high", scope: "real_target", sources: [{ type: "campaign_input", id: "objective" }] }],
      campaignSuccessCriteria: [{ id: "observed", description: "Observation retained", measurement: "task result exists", required: true }],
    }, { expectedRevision: campaign.revision, knownTools: [], toolDefs: [], requireTaskContracts: true, now: 1001 });
    assert.equal(campaign.controlState.controls[0].status, "pending");
    campaign = f.store.waiveControl("owner-a", campaign.id, {
      controlKey: "fixed-control", rationale: "No authorized fixed build is available",
      claimLimitation: "No differential claim is supported.", expiresAt: "2099-09-02T00:00:00.000Z",
    }, campaign.revision, Date.parse("2026-09-01"));
    assert.equal(campaign.controlState.controls[0].status, "waived");
    assert.equal(campaign.controlState.status, "limited");
    assert.ok(campaign.limitations.includes("No differential claim is supported."));
    assert.equal(campaign.waivers[0].planningRevision, campaign.planRevisions[0].planningRevision);
    const approved = f.store.approveCampaign("owner-a", campaign.id, campaign.revision, [], Date.parse("2026-09-01T01:00:00Z"));
    assert.equal(approved.status, "running");
    assert.equal(approved.controlState.status, "limited");
  } finally {
    f.close();
  }
});

test("control waivers are rejected outside pre-approval and human checkpoints", () => {
  const f = fixture();
  try {
    const campaign = f.store.createCampaign({ id: "cmp-no-waiver", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "Inspect" }, 1000);
    assert.throws(() => f.store.waiveControl("owner-a", campaign.id, {
      controlKey: "missing", rationale: "Not available for testing", claimLimitation: "Claims are limited.",
    }, campaign.revision, 1001), /only before approval or at a human checkpoint/);
  } finally {
    f.close();
  }
});

test("material warning acknowledgements are revision scoped", () => {
  const f = fixture();
  try {
    let campaign = f.store.createCampaign({ id: "cmp-warning", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "Assess" }, 1000);
    const contract = {
      key: "inspect", title: "Inspect", instructions: "Inspect", objective: "Determine state",
      objectiveType: "investigation", inputs: ["device"], expectedOutputs: ["state"],
      acceptanceCriteria: [{ id: "state", description: "State observed", measurement: "one metadata record", evidenceTypes: ["device_metadata"] }],
      stopConditions: [{ id: "budget", condition: "budget reached", action: "stop" }],
      impact: { level: "medium", rationale: "debugger read" },
      recovery: { strategy: "none required", steps: [], irreversibilityAccepted: false, irreversibilityRationale: "" },
      evidenceRetention: { retain: ["task_result"], rationale: "review" }, budgets: { maxToolCalls: 5, maxDurationSeconds: 60, maxArtifacts: 0 },
      dependencies: [], allowedTools: ["get_instance_info", "kdebug_read_memory"], resources: [], maxAttempts: 1,
    };
    campaign = f.store.installPlan("owner-a", campaign.id, [contract], {
      expectedRevision: campaign.revision, knownTools: ["get_instance_info", "kdebug_read_memory"],
      toolDefs: [
        { name: "get_instance_info", description: "Read device metadata" },
        { name: "kdebug_read_memory", description: "Read kernel memory" },
      ], requireTaskContracts: true,
      generation: { plannerModel: "planner", criticModel: "critic", plannerPromptVersion: "1", criticPromptVersion: "1" }, now: 1001,
    });
    const warning = campaign.quality.findings.find((item) => item.material);
    assert.ok(warning);
    assert.throws(() => f.store.approveCampaign("owner-a", campaign.id, campaign.revision, ["get_instance_info", "kdebug_read_memory"], 1002),
      /require acknowledgement/);
    campaign = f.store.acknowledgeWarnings("owner-a", campaign.id, [warning.id], campaign.revision, 1002);
    assert.equal(campaign.warningAcknowledgements[0].planningRevision, campaign.revision);
    assert.equal(campaign.generation.criticModel, "critic");
    assert.equal(campaign.planRevisions[0].generation.plannerModel, "planner");
    const approved = f.store.approveCampaign("owner-a", campaign.id, campaign.revision, ["get_instance_info", "kdebug_read_memory"], 1003);
    assert.equal(approved.status, "running");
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
    const approval = f.store.listEvents("owner-a", planned.id).find((event) => event.type === "campaign_approved");
    assert.equal(approval.payload.impactCeiling, "destructive");
    assert.deepEqual(approval.payload.releasedTaskKeys, ["inspect", "verify"]);
    assert.deepEqual(f.store.listReadyTasks().map((task) => task.key), ["inspect"]);

    const inspect = approved.tasks.find((task) => task.key === "inspect");
    const claimed = f.store.claimTask(inspect.id, { model: "model", now: 1003 });
    assert.equal(claimed.attempt.number, 1);
    assert.equal(f.store.listActiveLeases().length, 2);
    const result = f.store.completeAttempt(claimed.attempt.id, {
      outcome: "satisfied",
      acceptanceChecks: [],
      recommendedDisposition: "continue",
      completionMode: "explicit",
      summary: "Found target",
      findings: ["target exists"],
      artifacts: [{ id: "artifact-1" }],
    }, { usage: { total: 10 }, now: 1004 });
    assert.equal(result.summary, "Found target");
    assert.equal(result.outcome, "satisfied");
    assert.equal(result.completionMode, "explicit");
    assert.equal(f.store.listActiveLeases().length, 0);
    assert.deepEqual(f.store.listReadyTasks().map((task) => task.key), ["verify"]);
    assert.throws(() => f.store.completeAttempt(
      f.store.claimTask(approved.tasks.find((task) => task.key === "verify").id, { now: 1005 }).attempt.id,
      { summary: "bad provenance", findings: [{ claim: "Unsupported", status: "supported", scope: "real_target", evidence: [{ type: "artifact", id: "missing" }] }] },
      { now: 1006 }
    ), /unknown artifact source/);

    f.store.close();
    f.store = new CampaignStore(f.dbPath);
    const loaded = f.store.getCampaign("owner-a", planned.id);
    assert.equal(loaded.tasks.find((task) => task.key === "inspect").result.findings[0], "target exists");
  } finally {
    f.close();
  }
});

test("outcome, criterion, and evidence policies govern dependency readiness", () => {
  const f = fixture();
  try {
    const campaign = f.store.createCampaign({ id: "cmp-outcomes", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "outcomes" }, 1000);
    const plan = [
      {
        key: "inspect", title: "Inspect", instructions: "inspect", objective: "inspect", objectiveType: "investigation",
        inputs: ["target"], expectedOutputs: ["result"],
        acceptanceCriteria: [{ id: "observed", description: "Observed", measurement: "result exists", evidenceTypes: ["task_result"], required: true }],
        stopConditions: [{ id: "stop", condition: "done", action: "stop" }], impact: { level: "low", rationale: "read" },
        recovery: { strategy: "none", steps: [], irreversibilityAccepted: false, irreversibilityRationale: "" },
        evidenceRetention: { retain: ["task_result"], rationale: "review" }, budgets: { maxToolCalls: 1, maxDurationSeconds: 60, maxArtifacts: 0 },
        dependencies: [], allowedTools: [], resources: [], maxAttempts: 1,
      },
      { key: "default-next", title: "Default", instructions: "default", dependencies: ["inspect"], allowedTools: [], resources: [] },
      { key: "accepted-next", title: "Accepted", instructions: "accepted", dependencies: [{ taskKey: "inspect", acceptedOutcomes: ["inconclusive"], requiredCriteria: ["observed"], requiredEvidenceTypes: ["task_result"] }], allowedTools: [], resources: [] },
    ];
    const planned = f.store.installPlan("owner-a", campaign.id, plan, { expectedRevision: campaign.revision, now: 1001 });
    const approved = f.store.approveCampaign("owner-a", campaign.id, planned.revision, [], 1002);
    const claimed = f.store.claimTask(approved.tasks.find((task) => task.key === "inspect").id, { now: 1003 });
    f.store.completeAttempt(claimed.attempt.id, {
      outcome: "inconclusive", acceptanceChecks: [{ criterionId: "observed", status: "satisfied", reason: "observation persisted", evidence: [] }],
      recommendedDisposition: "checkpoint", completionMode: "explicit", summary: "inconclusive but observed", findings: [], artifacts: [], limitations: [],
    }, { now: 1004 });
    assert.deepEqual(f.store.listReadyTasks().map((task) => task.key), ["accepted-next"]);
    const defaultTask = f.store.getCampaign("owner-a", campaign.id).tasks.find((task) => task.key === "default-next");
    assert.match(f.store.dependencyBlocks(defaultTask.id)[0].reason, /inconclusive is not accepted/);
    assert.equal(f.store.claimTask(defaultTask.id, { now: 1005 }), null);
  } finally {
    f.close();
  }
});

test("migrated task results remain legacy unknown", () => {
  const f = fixture();
  try {
    const planned = createPlanned(f.store);
    const approved = f.store.approveCampaign("owner-a", planned.id, planned.revision, ["read_file", "device_tap"], 1002);
    const task = approved.tasks.find((item) => item.key === "inspect");
    const claimed = f.store.claimTask(task.id, { now: 1003 });
    f.store.completeAttempt(claimed.attempt.id, {
      outcome: "satisfied", acceptanceChecks: [], recommendedDisposition: "continue",
      completionMode: "explicit", summary: "legacy result", findings: [], artifacts: [], limitations: [],
    }, { now: 1004 });
    f.store.close();

    const db = new DatabaseSync(f.dbPath);
    db.exec(`
      DROP INDEX task_results_campaign_idx;
      CREATE TABLE task_results_v8 (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL REFERENCES campaign_tasks(id) ON DELETE CASCADE,
        attempt_id TEXT NOT NULL UNIQUE REFERENCES task_attempts(id) ON DELETE CASCADE,
        summary TEXT NOT NULL,
        findings_json TEXT NOT NULL DEFAULT '[]',
        artifacts_json TEXT NOT NULL DEFAULT '[]',
        details_json TEXT,
        created_at INTEGER NOT NULL,
        limitations_json TEXT NOT NULL DEFAULT '[]'
      );
      INSERT INTO task_results_v8(
        id, campaign_id, task_id, attempt_id, summary, findings_json,
        artifacts_json, details_json, created_at, limitations_json
      ) SELECT
        id, campaign_id, task_id, attempt_id, summary, findings_json,
        artifacts_json, details_json, created_at, limitations_json
      FROM task_results;
      DROP TABLE task_results;
      ALTER TABLE task_results_v8 RENAME TO task_results;
      CREATE INDEX task_results_campaign_idx ON task_results(campaign_id, created_at DESC);
      PRAGMA user_version=8;
    `);
    db.close();

    f.store = new CampaignStore(f.dbPath);
    const result = f.store.getCampaign("owner-a", planned.id).tasks.find((item) => item.key === "inspect").result;
    assert.equal(result.outcome, "legacy_unknown");
    assert.deepEqual(result.acceptanceChecks, []);
    assert.equal(result.recommendedDisposition, "checkpoint");
    assert.equal(result.completionMode, "legacy");
    assert.deepEqual(result.runEvidence, []);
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

test("restart preserves interrupted cleanup as unresolved device-state risk", () => {
  const f = fixture();
  try {
    const campaign = f.store.createCampaign({
      id: "cmp-cleanup-restart",
      ownerIdentity: "owner-a",
      instanceId: "vm-1",
      objective: "verify restart cleanup risk",
    }, 1100);
    const planned = f.store.installPlan("owner-a", campaign.id, [{
      key: "disrupt",
      title: "Disrupt state",
      instructions: "Perform bounded disruptive work",
      objective: "Observe behavior after bounded state change",
      objectiveType: "investigation",
      inputs: ["known snapshot"],
      expectedOutputs: ["observation"],
      acceptanceCriteria: [{ id: "observed", description: "Observation recorded", measurement: "one result", evidenceTypes: ["task_result"], required: false }],
      stopConditions: [{ id: "unsafe", condition: "Unsafe state", action: "stop" }],
      impact: { level: "high", rationale: "Device state changes" },
      recovery: {
        strategy: "restore snapshot",
        prerequisites: [{ id: "snapshot", type: "snapshot", description: "Snapshot exists", required: true }],
        finalizers: [{ id: "restore", tool: "read_file", input: { path: "/snapshot" }, description: "Restore snapshot", mandatory: true }],
      },
      evidenceRetention: { retain: ["task_result"], rationale: "Review" },
      budgets: { maxToolCalls: 5, maxDurationSeconds: 60, maxArtifacts: 0 },
      allowedTools: ["read_file"],
      resources: [{ key: "device:vm-1", mode: "exclusive" }],
      maxAttempts: 1,
    }], { expectedRevision: campaign.revision, knownTools: ["read_file"], now: 1101 });
    const approved = f.store.approveCampaign("owner-a", campaign.id, planned.revision, ["read_file"], 1102);
    const claim = f.store.claimTask(approved.tasks[0].id, { now: 1103 });
    assert.equal(claim.attempt.cleanupStatus, "pending");
    f.store.startAttemptCleanup(claim.attempt.id, 1104);
    assert.equal(f.store.getTask("owner-a", campaign.id, approved.tasks[0].id).attempts[0].cleanupStatus, "running");

    const reconciled = f.store.reconcileOnBoot(1105);
    assert.equal(reconciled.cleanup, 1);
    assert.equal(f.store.listActiveLeases().length, 0);
    const restarted = f.store.getTask("owner-a", campaign.id, approved.tasks[0].id).attempts[0];
    assert.equal(restarted.cleanupStatus, "failed");
    assert.match(restarted.cleanup.error, /restarted before cleanup completion/);
    assert.deepEqual(f.store.campaignExecutionState(campaign.id).unresolvedCleanup.map((item) => item.status), ["failed"]);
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
    campaign = f.store.finishCheckpoint("owner-a", checkpoint.id, {
      action: "fail",
      complete: true,
      failed: true,
      summary: "No valid path remains",
    }, { now: 1006 });
    const pending = campaign.tasks.find((task) => task.key === "verify");
    assert.equal(campaign.status, "failed");
    assert.equal(pending.status, "cancelled");
    assert.equal(pending.endedAt, 1006);
    assert.match(pending.error, /failed checkpoint/);
  } finally {
    f.close();
  }
});

test("stage advancement requires grounded gate checks and renews impact approval", () => {
  const f = fixture();
  try {
    const created = f.store.createCampaign({
      id: "cmp-stages", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "progressive",
      campaignSuccessCriteria: [{ id: "done", description: "Done", measurement: "Final task result exists", required: true }],
    }, 1000);
    let campaign = f.store.installPlan("owner-a", created.id, [
      { key: "observe", title: "Observe", instructions: "Observe", stageKey: "observe", allowedTools: [], dependencies: [], resources: [], maxAttempts: 1 },
      { key: "validate", title: "Validate", instructions: "Validate", stageKey: "validate", allowedTools: [], dependencies: ["observe"], resources: [], maxAttempts: 1 },
    ], {
      expectedRevision: created.revision,
      planningResult: {
        disposition: "ready",
        campaignSuccessCriteria: [{ id: "done", description: "Done", measurement: "Final task result exists", required: true }],
        stages: [
          { key: "observe", purpose: "Collect evidence", entryCriteria: [], exitCriteria: ["Observation is persisted"], maxImpact: "low", checkpointAfter: true },
          { key: "validate", purpose: "Validate", entryCriteria: ["Observation gate accepted"], exitCriteria: ["Validation is complete"], maxImpact: "medium", checkpointAfter: false },
        ],
      },
      knownTools: [], now: 1001,
    });
    campaign = f.store.approveCampaign("owner-a", campaign.id, campaign.revision, [], 1002);
    const observed = campaign.tasks.find((task) => task.key === "observe");
    const attempt = f.store.claimTask(observed.id, { now: 1003 }).attempt;
    const result = f.store.completeAttempt(attempt.id, { outcome: "satisfied", acceptanceChecks: [], recommendedDisposition: "continue", completionMode: "explicit", summary: "observed" }, { now: 1004 });
    campaign = f.store.getCampaign("owner-a", campaign.id);
    const checkpoint = f.store.startCheckpoint("owner-a", campaign.id, "stage_boundary", {}, campaign.revision, 1005);
    const nextTasks = campaign.tasks;
    assert.throws(() => f.store.finishCheckpoint("owner-a", checkpoint.id, {
      action: "advance", stageExitChecks: [], nextStageEntryChecks: [],
    }, { tasks: nextTasks, knownTools: [], now: 1006 }), /stage observe exit criterion evaluations/);
    campaign = f.store.finishCheckpoint("owner-a", checkpoint.id, {
      action: "advance",
      stageExitChecks: [{ criterionIndex: 0, status: "met", reason: "Observation result persisted", evidence: [{ type: "task_result", id: result.id }] }],
      nextStageEntryChecks: [{ criterionIndex: 0, status: "met", reason: "Prior gate evidence is available", evidence: [{ type: "task_result", id: result.id }] }],
    }, { tasks: nextTasks, knownTools: [], now: 1007 });
    assert.equal(campaign.currentStageKey, "validate");
    assert.equal(campaign.status, "awaiting_approval");
    assert.equal(campaign.stages.find((stage) => stage.key === "observe").gateStatus, "accepted");
    assert.equal(campaign.tasks.find((task) => task.key === "validate").status, "pending");
  } finally { f.close(); }
});

test("campaign completion requires persisted criterion evidence", () => {
  const f = fixture();
  try {
    const created = f.store.createCampaign({ id: "cmp-criteria", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "complete" }, 1000);
    let campaign = f.store.installPlan("owner-a", created.id, tasks(), {
      expectedRevision: created.revision,
      planningResult: { disposition: "ready", campaignSuccessCriteria: [{ id: "done", description: "Done", measurement: "Result exists", required: true }] },
      knownTools: ["read_file", "device_tap"], now: 1001,
    });
    campaign = f.store.approveCampaign("owner-a", campaign.id, campaign.revision, ["read_file", "device_tap"], 1002);
    const inspect = campaign.tasks.find((task) => task.key === "inspect");
    const attempt = f.store.claimTask(inspect.id, { now: 1003 }).attempt;
    const result = f.store.completeAttempt(attempt.id, { outcome: "satisfied", acceptanceChecks: [], recommendedDisposition: "continue", completionMode: "explicit", summary: "done" }, { now: 1004 });
    campaign = f.store.getCampaign("owner-a", campaign.id);
    const checkpoint = f.store.startCheckpoint("owner-a", campaign.id, "final", {}, campaign.revision, 1005);
    assert.throws(() => f.store.finishCheckpoint("owner-a", checkpoint.id, {
      action: "complete", summary: "Done", campaignCriterionChecks: [{ criterionId: "done", status: "met", reason: "Done", evidence: [] }],
    }, { now: 1006 }), /requires persisted evidence/);
    campaign = f.store.finishCheckpoint("owner-a", checkpoint.id, {
      action: "complete", summary: "Done", campaignCriterionChecks: [{ criterionId: "done", status: "met", reason: "Persisted task result proves completion", evidence: [{ type: "task_result", id: result.id }] }],
    }, { now: 1007 });
    assert.equal(campaign.status, "completed");
  } finally { f.close(); }
});

test("control waivers are scoped, durable, expiring, and revoked by replanning", () => {
  const f = fixture();
  const methodology = {
    key: "cve-reproduction", name: "CVE Reproduction", version: "1", selection: "reviewer",
    supportedOutcomes: ["crash_reproducer"], requiredInputs: [], stageTemplate: [], qualityRules: [], toolPolicyHints: [],
    requiredControls: [{
      key: "fixed-negative-control", label: "Fixed-build negative control", controlRole: "negative_control",
      requiredForOutcomes: ["crash_reproducer"], minimumDistinctRuns: 1, minimumPassingRuns: 1,
      requireSameEnvironment: true, requireSameInput: true, requireStableSignature: false,
      claimLimitation: "No fixed-build comparison was completed.",
    }],
  };
  const task = {
    key: "compare", title: "Compare", instructions: "Compare fixed behavior", objective: "Run a fixed-build control",
    objectiveType: "validation", inputs: ["fixed build"], expectedOutputs: ["control result"],
    acceptanceCriteria: [{
      id: "fixed", description: "Fixed build evaluated", measurement: "one passing control run",
      evidenceTypes: ["task_result"], reproducibility: { controlKeys: ["fixed-negative-control"], minimumDistinctRuns: 1, minimumPassingRuns: 1 },
    }],
    stopConditions: [{ id: "done", condition: "control recorded", action: "stop" }],
    impact: { level: "low", rationale: "bounded comparison" },
    recovery: { strategy: "none required", steps: [], irreversibilityAccepted: false, irreversibilityRationale: "" },
    evidenceRetention: { retain: ["task_result"], rationale: "review" },
    budgets: { maxToolCalls: 1, maxDurationSeconds: 60, maxArtifacts: 1 },
    dependencies: [], allowedTools: [], resources: [], maxAttempts: 1,
  };
  try {
    let campaign = f.store.createCampaign({
      id: "cmp-waiver", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "Reproduce crash",
      campaignMode: "real", targetOutcome: "crash_reproducer",
    }, 1000);
    campaign = f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "ready", campaignMode: "real", targetOutcome: "crash_reproducer", methodology,
      campaignSuccessCriteria: [{ id: "done", description: "Campaign assessed", measurement: "persisted result", required: true }],
      tasks: [task],
    }, { expectedRevision: campaign.revision, knownTools: [], now: 1001 });
    assert.equal(campaign.controlState.status, "incomplete");
    campaign = f.store.waiveControl("owner-a", campaign.id, {
      controlKey: "fixed-negative-control",
      rationale: "No authorized fixed build is available for this campaign.",
      claimLimitation: "No differential vulnerability claim is supported.",
      expiresAt: "2030-01-01T00:00:00.000Z",
    }, campaign.revision, 1002);
    assert.equal(campaign.controlState.status, "limited");
    assert.equal(campaign.controlState.fullyControlled, false);
    assert.equal(campaign.waivers[0].boundary, "pre_approval");
    assert.equal(campaign.waivers[0].methodologyKey, methodology.key);
    assert.equal(campaign.waivers[0].targetOutcome, "crash_reproducer");
    const planningRevision = campaign.waivers[0].planningRevision;

    f.store.close();
    f.store = new CampaignStore(f.dbPath);
    campaign = f.store.getCampaign("owner-a", campaign.id);
    assert.equal(campaign.controlState.status, "limited");
    assert.equal(campaign.waivers[0].planningRevision, planningRevision);
    assert.throws(() => f.store.waiveControl("owner-a", campaign.id, {
      controlKey: "unknown-control", rationale: "This control cannot be completed.", claimLimitation: "Claims are limited.",
    }, campaign.revision, 1003), /Unknown required control/);

    campaign = f.store.approveCampaign("owner-a", campaign.id, campaign.revision, [], 1004);
    assert.throws(() => f.store.waiveControl("owner-a", campaign.id, {
      controlKey: "fixed-negative-control", rationale: "Ordinary running state is not a review boundary.", claimLimitation: "Claims are limited.",
    }, campaign.revision, 1005), /only before approval or at a human checkpoint/);
    const checkpoint = f.store.startCheckpoint("owner-a", campaign.id, "final", {}, campaign.revision, 1006);
    campaign = f.store.getCampaign("owner-a", campaign.id);
    campaign = f.store.waiveControl("owner-a", campaign.id, {
      controlKey: "fixed-negative-control", rationale: "The fixed target remains unavailable at this checkpoint.", claimLimitation: "Checkpoint review permits no differential claim.",
    }, campaign.revision, 1007);
    assert.equal(campaign.waivers[0].boundary, "human_checkpoint");
    assert.equal(campaign.waivers[0].checkpointId, checkpoint.id);

    campaign = f.store.finishCheckpoint("owner-a", checkpoint.id, { action: "revise" }, {
      tasks: campaign.tasks, knownTools: [], now: 1008,
    });
    const checkpointHistory = f.store.listControlWaivers("owner-a", campaign.id, { activeOnly: false });
    assert.equal(checkpointHistory.filter((waiver) => waiver.active).length, 1);
    assert.ok(checkpointHistory.some((waiver) => waiver.boundary === "pre_approval" && waiver.revokedAt === 1007));

    let replanned = f.store.createCampaign({
      id: "cmp-waiver-replan", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "Reproduce crash",
      campaignMode: "real", targetOutcome: "crash_reproducer",
    }, 1010);
    replanned = f.store.installPlanningResult("owner-a", replanned.id, {
      disposition: "ready", campaignMode: "real", targetOutcome: "crash_reproducer", methodology,
      campaignSuccessCriteria: [{ id: "done", description: "Campaign assessed", measurement: "persisted result", required: true }], tasks: [task],
    }, { expectedRevision: replanned.revision, knownTools: [], now: 1011 });
    replanned = f.store.waiveControl("owner-a", replanned.id, {
      controlKey: "fixed-negative-control", rationale: "No authorized fixed build is available for this campaign.", claimLimitation: "No differential vulnerability claim is supported.",
    }, replanned.revision, 1012);
    replanned = f.store.replanCampaign("owner-a", replanned.id, replanned.revision, 1013);
    assert.equal(replanned.waivers.length, 0);
    const history = f.store.listControlWaivers("owner-a", replanned.id, { activeOnly: false });
    assert.ok(history.every((waiver) => waiver.active === false && waiver.revokedAt === 1013));

    const expired = { ...checkpointHistory[0], revokedAt: null, expiresAt: "1970-01-01T00:00:01.000Z" };
    assert.equal(controlWaiverIsActive(expired, {
      methodology, targetOutcome: "crash_reproducer", currentStageKey: expired.stageKey,
      planningRevision: expired.planningRevision, now: 2000,
    }), false);
  } finally { f.close(); }
});

test("persisted control runs enforce passing cardinality and scope supported findings", () => {
  const f = fixture();
  const methodology = {
    key: "repeat", name: "Repeat", version: "1", selection: "reviewer", supportedOutcomes: ["crash_reproducer"],
    requiredInputs: [], stageTemplate: [], qualityRules: [], toolPolicyHints: [],
    requiredControls: [{
      key: "vulnerable-reproduction", label: "Repeated reproduction", controlRole: "vulnerable_reproduction",
      requiredForOutcomes: ["crash_reproducer"], minimumDistinctRuns: 2, minimumPassingRuns: 2,
      requireSameEnvironment: true, requireSameInput: true, requireStableSignature: true,
      claimLimitation: "Repeatability is incomplete.",
    }],
  };
  const task = {
    key: "repeat", title: "Repeat", instructions: "Repeat crash", objective: "Establish repeatability", objectiveType: "validation",
    inputs: ["minimized input"], expectedOutputs: ["two runs"],
    acceptanceCriteria: [{ id: "repeat", description: "Crash repeats", measurement: "two passing stable runs", evidenceTypes: ["task_result"], reproducibility: {
      controlKeys: ["vulnerable-reproduction"], minimumDistinctRuns: 2, minimumPassingRuns: 2,
      requireSameEnvironment: true, requireSameInput: true, requireStableSignature: true,
    } }],
    stopConditions: [{ id: "done", condition: "two runs retained", action: "stop" }], impact: { level: "low", rationale: "bounded" },
    recovery: { strategy: "none required", steps: [], irreversibilityAccepted: false, irreversibilityRationale: "" },
    evidenceRetention: { retain: ["task_result"], rationale: "review" }, budgets: { maxToolCalls: 2, maxDurationSeconds: 60, maxArtifacts: 2 },
    dependencies: [], allowedTools: [], resources: [], maxAttempts: 2,
  };
  const run = (runId, controlOutcome = "passed", patch = {}) => ({
    runId, controlKeys: ["vulnerable-reproduction"], controlRole: "vulnerable_reproduction", controlOutcome,
    environmentId: "env-1", inputHash: `sha256:${"a".repeat(64)}`, timestamp: "2026-09-01T12:00:00.000Z",
    signature: "fault-a", instrumentationEnabled: true, evidence: [{ type: "campaign_input", id: "objective" }], ...patch,
  });
  try {
    let campaign = f.store.createCampaign({ id: "cmp-runs", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "Repeat", campaignMode: "real", targetOutcome: "crash_reproducer" }, 1000);
    campaign = f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "ready", campaignMode: "real", targetOutcome: "crash_reproducer", methodology,
      campaignSuccessCriteria: [{ id: "done", description: "Repeatability assessed", measurement: "persisted result", required: true }], tasks: [task],
    }, { expectedRevision: campaign.revision, knownTools: [], now: 1001 });
    campaign = f.store.approveCampaign("owner-a", campaign.id, campaign.revision, [], 1002);
    let attempt = f.store.claimTask(campaign.tasks[0].id, { now: 1003 }).attempt;
    const base = {
      outcome: "satisfied", acceptanceChecks: [{ criterionId: "repeat", status: "satisfied", reason: "two runs", evidence: [{ type: "campaign_input", id: "objective" }] }],
      recommendedDisposition: "continue", completionMode: "explicit", summary: "repeatable",
      findings: [{ claim: "Crash reproduces", status: "supported", scope: "real_target", evidence: [{ type: "campaign_input", id: "objective" }] }],
    };
    assert.throws(() => f.store.completeAttempt(attempt.id, { ...base, runEvidence: [run("run-1"), run("run-2", "failed")] }, { now: 1004 }), /requires 2 passing runs/);
    f.store.failAttempt(attempt.id, "retry", { now: 1005 });
    attempt = f.store.claimTask(campaign.tasks[0].id, { now: 1006 }).attempt;
    f.store.completeAttempt(attempt.id, { ...base, runEvidence: [run("run-1"), run("run-2")] }, { now: 1007 });
    campaign = f.store.getCampaign("owner-a", campaign.id);
    assert.equal(campaign.controlState.status, "complete");
    assert.equal(campaign.tasks[0].result.runEvidence.length, 2);
    assert.equal(campaign.tasks[0].result.findings[0].status, "supported");

    f.store.close();
    f.store = new CampaignStore(f.dbPath);
    campaign = f.store.getCampaign("owner-a", campaign.id);
    assert.deepEqual(campaign.tasks[0].result.runEvidence.map((item) => item.runId), ["run-1", "run-2"]);
    assert.equal(campaign.controlState.fullyControlled, true);
  } finally { f.close(); }
});

test("incomplete or waived controls automatically contest supported claims", () => {
  const f = fixture();
  try {
    let campaign = f.store.createCampaign({ id: "cmp-scope", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "Scope", campaignMode: "real", targetOutcome: "crash_reproducer" }, 1000);
    const methodology = {
      key: "scope", name: "Scope", version: "1", selection: "reviewer", supportedOutcomes: ["crash_reproducer"], requiredInputs: [], stageTemplate: [], qualityRules: [], toolPolicyHints: [],
      requiredControls: [{ key: "negative", label: "Negative control", controlRole: "negative_control", requiredForOutcomes: ["crash_reproducer"], minimumDistinctRuns: 1, minimumPassingRuns: 1, requireSameEnvironment: false, requireSameInput: false, requireStableSignature: false, claimLimitation: "No negative control was completed." }],
    };
    campaign = f.store.installPlanningResult("owner-a", campaign.id, {
      disposition: "ready", campaignMode: "real", targetOutcome: "crash_reproducer", methodology,
      claims: [{ id: "claim", type: "observation", text: "Crash is vulnerable", status: "supported", confidence: "high", scope: "real_target", sources: [{ type: "campaign_input", id: "objective" }] }],
      campaignSuccessCriteria: [{ id: "done", description: "Scoped", measurement: "review", required: true }],
      tasks: [{
        key: "control", title: "Control", instructions: "Control", objective: "Evaluate the negative control",
        expectedOutputs: ["control result"],
        acceptanceCriteria: [{ id: "negative", description: "Negative", measurement: "run", evidenceTypes: [], reproducibility: { controlKeys: ["negative"] } }],
        allowedTools: [], dependencies: [], resources: [],
      }],
    }, { expectedRevision: campaign.revision, knownTools: [], now: 1001 });
    assert.equal(campaign.claims[0].status, "contested");
    assert.deepEqual(campaign.claims[0].limitations, ["No negative control was completed."]);
    campaign = f.store.waiveControl("owner-a", campaign.id, { controlKey: "negative", rationale: "No equivalent negative target is authorized.", claimLimitation: "No differential claim is supported." }, campaign.revision, 1002);
    assert.equal(campaign.claims[0].status, "contested");
    assert.deepEqual(campaign.claims[0].limitations, ["No differential claim is supported."]);
  } finally { f.close(); }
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
