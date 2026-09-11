import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import { CampaignStore } from "./campaignStore.mjs";
import { normalizePlanningResult } from "./campaignIntake.mjs";
import { validateCampaignQuality } from "./campaignQuality.mjs";
import {
  CampaignTelemetry,
  countBucket,
  durationBucket,
  evaluateGoldenFixtures,
  qualityFields,
  sanitizeTelemetryFields,
  scoreBand,
  telemetryVersions,
} from "./campaignTelemetry.mjs";

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE campaign_telemetry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      fields_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);
  return db;
}

test("telemetry is opt-in and rejects unknown or free-form fields", () => {
  const db = database();
  const disabled = new CampaignTelemetry(db);
  const fields = {
    ...telemetryVersions(),
    disposition: "ready",
    campaignMode: "real",
    methodology: "general-investigation",
    questionCount: "0",
    evidenceProfile: "device",
  };
  assert.equal(disabled.record("owner", "campaign_readiness_decided", fields, 1), false);
  assert.equal(db.prepare("SELECT count(*) count FROM campaign_telemetry").get().count, 0);

  const enabled = new CampaignTelemetry(db, { enabledForOwner: () => true });
  assert.equal(enabled.record("owner", "campaign_readiness_decided", { ...fields, objective: "secret" }, 2), false);
  assert.equal(enabled.record("owner", "unknown_event", fields, 2), false);
  assert.equal(enabled.record("owner", "campaign_readiness_decided", fields, 2), true);
  const persisted = db.prepare("SELECT fields_json FROM campaign_telemetry").get().fields_json;
  assert.equal(persisted.includes("secret"), false);
  assert.deepEqual(Object.keys(JSON.parse(persisted)).sort(), Object.keys(fields).sort());
  db.close();
});

test("telemetry retention and cardinality are bounded", () => {
  const db = database();
  const telemetry = new CampaignTelemetry(db, {
    enabledForOwner: () => true,
    retentionDays: 1,
    maxRows: 2,
  });
  const fields = {
    ...telemetryVersions(),
    disposition: "ready",
    campaignMode: "real",
    methodology: "general-investigation",
    questionCount: "0",
    evidenceProfile: "device",
  };
  const day = 86_400_000;
  telemetry.record("owner", "campaign_readiness_decided", fields, day);
  telemetry.record("owner", "campaign_readiness_decided", fields, day + 1);
  telemetry.record("owner", "campaign_readiness_decided", fields, day + 2);
  assert.equal(db.prepare("SELECT count(*) count FROM campaign_telemetry").get().count, 2);
  telemetry.prune(day * 3);
  assert.equal(db.prepare("SELECT count(*) count FROM campaign_telemetry").get().count, 0);
  db.close();
});

test("telemetry bucket boundaries and schemas stay bounded", () => {
  assert.deepEqual(
    [-1, 0, 1, 2, 3, 4, 10, 11].map(countBucket),
    ["0", "0", "1", "2-3", "2-3", "4-10", "4-10", "11+"]
  );
  assert.deepEqual(
    [0, 59_999, 60_000, 599_999, 600_000, 3_599_999, 3_600_000, 86_399_999, 86_400_000].map(durationBucket),
    ["under_1m", "under_1m", "1m-10m", "1m-10m", "10m-1h", "10m-1h", "1h-1d", "1h-1d", "1d+"]
  );
  assert.deepEqual(
    [undefined, 0, 49, 50, 74, 75, 89, 90, 100].map(scoreBand),
    ["unknown", "0-49", "0-49", "50-74", "50-74", "75-89", "75-89", "90-100", "90-100"]
  );

  const fields = {
    ...telemetryVersions(),
    blockerCount: "1",
    blockerCategories: ["quality"],
    revision: "2-3",
  };
  assert.ok(sanitizeTelemetryFields("campaign_approval_blocked", fields));
  assert.equal(sanitizeTelemetryFields("campaign_approval_blocked", { ...fields, blockerCategories: Array(11).fill("quality") }), null);
  assert.equal(sanitizeTelemetryFields("campaign_approval_blocked", { ...fields, blockerCategories: ["quality", "quality"] }), null);
  assert.equal(sanitizeTelemetryFields("campaign_approval_blocked", { ...fields, blockerCategories: ["raw objective"] }), null);
  assert.equal(sanitizeTelemetryFields("campaign_approval_blocked", { ...fields, revision: "4" }), null);
  const { revision: _revision, ...missing } = fields;
  assert.equal(sanitizeTelemetryFields("campaign_approval_blocked", missing), null);
});

test("quality telemetry is categorical and version attributable", () => {
  const quality = {
    status: "blocked",
    counts: { blocker: 1, warning: 2, advisory: 0 },
    scoring: {
      aggregate: 74,
      dimensions: [{ id: "grounding", score: 40 }],
    },
    critic: { status: "completed", model: "claude-opus-5" },
  };
  const fields = qualityFields(quality, {
    plannerModel: "claude-sonnet-5",
    criticModel: "claude-opus-5",
  });
  assert.equal(fields.aggregateBand, "50-74");
  assert.equal(fields.groundingBand, "0-49");
  assert.equal(fields.applicabilityBand, "unknown");
  assert.equal(fields.plannerModelFamily, "sonnet");
  assert.equal(fields.criticModelFamily, "opus");
  assert.equal(fields.blockerCount, "1");
  assert.ok(fields.validatorVersion);
  assert.ok(fields.scoringVersion);
  assert.ok(fields.plannerPromptVersion);
  assert.ok(sanitizeTelemetryFields("campaign_quality_evaluated", fields));
  assert.equal(countBucket(12), "11+");
});

test("campaign store emits no telemetry by default and categorical readiness when opted in", () => {
  const disabled = new CampaignStore(":memory:");
  let campaign = disabled.createCampaign({
    id: "cmp-disabled", ownerIdentity: "owner", instanceId: "vm", objective: "Inspect",
  }, 1);
  disabled.installPlanningResult("owner", campaign.id, {
    disposition: "unsupported", unsupportedReason: "No supported path",
  }, { expectedRevision: campaign.revision, now: 2 });
  assert.equal(disabled.telemetrySnapshot({ now: 2 }).totalEvents, 0);
  disabled.close();

  const enabled = new CampaignStore(":memory:", { telemetryEnabledForOwner: () => true });
  campaign = enabled.createCampaign({
    id: "cmp-enabled", ownerIdentity: "owner", instanceId: "vm", objective: "Inspect",
  }, 1);
  enabled.installPlanningResult("owner", campaign.id, {
    disposition: "needs_input",
    methodology: {
      key: "general-investigation", name: "General Investigation", version: "1",
      supportedOutcomes: [], requiredInputs: [], requiredControls: [], stageTemplate: [],
      qualityRules: [], toolPolicyHints: [],
    },
    questions: [{ key: "basis", prompt: "Provide basis", type: "reference", blocking: true }],
  }, { expectedRevision: campaign.revision, now: 2 });
  const snapshot = enabled.telemetrySnapshot({ now: 2 });
  assert.equal(snapshot.totalEvents, 1);
  assert.equal(snapshot.events.campaign_readiness_decided, 1);
  assert.equal(snapshot.breakdowns.campaign_readiness_decided.disposition.needs_input, 1);
  const serialized = JSON.stringify(snapshot);
  for (const forbidden of ["cmp-enabled", "owner", "vm", "Inspect", "Provide basis", "basis"]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
  enabled.close();
});

test("campaign store emits categorical lifecycle telemetry for every hook", () => {
  const store = new CampaignStore(":memory:", { telemetryEnabledForOwner: () => true });
  const task = {
    key: "observe", title: "Observe", instructions: "Observe", objective: "Collect evidence",
    objectiveType: "investigation", inputs: ["campaign"], expectedOutputs: ["result"],
    acceptanceCriteria: [{ id: "observed", description: "Observed", measurement: "persisted result", evidenceTypes: ["task_result"] }],
    stopConditions: [{ id: "done", condition: "result retained", action: "stop" }],
    impact: { level: "low", rationale: "read only" },
    recovery: {
      strategy: "restore app state",
      prerequisites: [{ id: "known", type: "app_state", description: "Known state", required: true }],
      steps: ["Restore app state"],
      finalizers: [{ id: "restore", tool: "restore_state", input: {}, description: "Restore", mandatory: true }],
      irreversibilityAccepted: false, irreversibilityRationale: "",
    },
    evidenceRetention: { retain: ["task_result"], rationale: "review" },
    budgets: { maxToolCalls: 2, maxDurationSeconds: 60, maxArtifacts: 1 },
    dependencies: [], resources: [], allowedTools: ["restore_state"], maxAttempts: 1,
  };
  try {
    let campaign = store.createCampaign({
      id: "cmp-hooks", ownerIdentity: "owner", instanceId: "vm", objective: "Inspect",
    }, 1);
    campaign = store.installPlanningResult("owner", campaign.id, {
      disposition: "needs_input",
      questions: [{ key: "scope", prompt: "Specify scope", type: "text", blocking: true }],
    }, { expectedRevision: campaign.revision, now: 2 });
    campaign = store.submitAnswers("owner", campaign.id, [{ questionKey: "scope", value: "read only" }], campaign.revision, 62_002);
    assert.equal(store.telemetrySnapshot({ now: 62_002 }).events.campaign_question_answered, undefined);
    campaign = store.installPlanningResult("owner", campaign.id, {
      disposition: "ready",
      campaignSuccessCriteria: [{ id: "done", description: "Done", measurement: "persisted result", required: true }],
      stages: [
        { key: "observe", purpose: "Collect", entryCriteria: [], exitCriteria: ["Result persisted"], maxImpact: "low", checkpointAfter: true },
        { key: "report", purpose: "Report", entryCriteria: ["Result available"], exitCriteria: [], maxImpact: "medium", checkpointAfter: false },
      ],
      tasks: [task],
    }, { expectedRevision: campaign.revision, knownTools: ["restore_state"], now: 62_003 });
    store.recordQualityEvaluation("owner", {
      status: "blocked", counts: { blocker: 1, warning: 0, advisory: 0 },
      scoring: { aggregate: 40, dimensions: [] }, critic: { status: "not_run" },
    }, {}, 62_004);
    store.recordApprovalBlocked("owner", campaign.id, [{ code: "quality_blocker" }], campaign.revision, 62_005);
    campaign = store.approveCampaign("owner", campaign.id, campaign.revision, ["restore_state"], 62_006);
    const claimed = store.claimTask(campaign.tasks[0].id, { now: 62_007 });
    const result = store.completeAttempt(claimed.attempt.id, {
      outcome: "satisfied",
      acceptanceChecks: [{ criterionId: "observed", status: "satisfied", reason: "result persisted", evidence: [{ type: "campaign_input", id: "objective" }] }],
      recommendedDisposition: "continue", completionMode: "explicit", summary: "done",
    }, { now: 62_008 });
    store.startAttemptCleanup(claimed.attempt.id, 62_009);
    store.recordAttemptCleanup(claimed.attempt.id, {
      steps: [{ id: "restore", mandatory: true, status: "succeeded" }],
    }, 62_010);
    campaign = store.getCampaign("owner", campaign.id);
    const checkpoint = store.startCheckpoint("owner", campaign.id, "stage_boundary", {}, campaign.revision, 62_011);
    store.finishCheckpoint("owner", checkpoint.id, {
      action: "advance",
      stageExitChecks: [{ criterionIndex: 0, status: "met", reason: "Persisted result", evidence: [{ type: "task_result", id: result.id }] }],
      nextStageEntryChecks: [{ criterionIndex: 0, status: "met", reason: "Persisted result", evidence: [{ type: "task_result", id: result.id }] }],
    }, { tasks: campaign.tasks, knownTools: ["restore_state"], now: 62_012 });

    const snapshot = store.telemetrySnapshot({ now: 62_012 });
    for (const eventType of [
      "campaign_readiness_decided", "campaign_question_answered", "campaign_quality_evaluated",
      "campaign_approval_blocked", "campaign_stage_advanced", "task_outcome_recorded", "campaign_cleanup_state",
    ]) assert.ok(snapshot.events[eventType] >= 1, eventType);
    assert.equal(snapshot.breakdowns.campaign_question_answered.dispositionChanged.true, 1);
    assert.equal(snapshot.breakdowns.campaign_stage_advanced.approvalRequired.true, 1);
    assert.equal(snapshot.breakdowns.campaign_cleanup_state.status.succeeded, 1);
    assert.equal(JSON.stringify(snapshot).includes("cmp-hooks"), false);
  } finally { store.close(); }
});

test("question-answer telemetry waits for replanning and reports an unchanged disposition", () => {
  const store = new CampaignStore(":memory:", { telemetryEnabledForOwner: () => true });
  try {
    let campaign = store.createCampaign({ id: "cmp-answer-loop", ownerIdentity: "owner", instanceId: "vm", objective: "Inspect" }, 1);
    campaign = store.installPlanningResult("owner", campaign.id, {
      disposition: "needs_input",
      questions: [{ key: "scope", prompt: "Specify scope", type: "text", blocking: true }],
    }, { expectedRevision: campaign.revision, now: 2 });
    campaign = store.submitAnswers("owner", campaign.id, [{ questionKey: "scope", value: "still unknown" }], campaign.revision, 65_002);
    assert.equal(store.telemetrySnapshot({ now: 65_002 }).events.campaign_question_answered, undefined);
    store.installPlanningResult("owner", campaign.id, {
      disposition: "needs_input",
      questions: [{ key: "basis", prompt: "Provide basis", type: "reference", blocking: true }],
    }, { expectedRevision: campaign.revision, now: 65_003 });
    const snapshot = store.telemetrySnapshot({ now: 65_003 });
    assert.equal(snapshot.breakdowns.campaign_question_answered.dispositionChanged.false, 1);
  } finally { store.close(); }
});

test("checkpoint answers do not report a planning disposition change", () => {
  const store = new CampaignStore(":memory:", { telemetryEnabledForOwner: () => true });
  try {
    let campaign = store.createCampaign({ id: "cmp-checkpoint", ownerIdentity: "owner", instanceId: "vm", objective: "Inspect" }, 1);
    campaign = store.installPlanningResult("owner", campaign.id, {
      disposition: "ready", tasks: [{ key: "inspect", title: "Inspect", instructions: "Inspect", dependencies: [], resources: [], allowedTools: [] }],
    }, { expectedRevision: campaign.revision, knownTools: [], now: 2 });
    campaign = store.approveCampaign("owner", campaign.id, campaign.revision, [], 3);
    const checkpoint = store.startCheckpoint("owner", campaign.id, "blocked", {}, campaign.revision, 4);
    campaign = store.finishCheckpoint("owner", checkpoint.id, {
      action: "needs_input", questions: [{ key: "scope", prompt: "Specify scope", type: "text", blocking: true }],
    }, { tasks: campaign.tasks, knownTools: [], now: 5 });
    store.submitAnswers("owner", campaign.id, [{ questionKey: "scope", value: "read only" }], campaign.revision, 65_005);
    const snapshot = store.telemetrySnapshot({ now: 65_005 });
    assert.equal(snapshot.breakdowns.campaign_question_answered.dispositionChanged.false, 1);
  } finally { store.close(); }
});

test("golden fixtures cover required objective classes and expose tuning rates", () => {
  const task = {
    key: "inspect", title: "Inspect", instructions: "Inspect", objective: "Inspect target",
    objectiveType: "investigation", inputs: ["campaign"], expectedOutputs: ["result"],
    acceptanceCriteria: [{ id: "done", description: "Observed", measurement: "one observation", evidenceTypes: ["task_result"] }],
    stopConditions: [{ id: "budget", condition: "budget reached", action: "stop" }],
    impact: { level: "low", rationale: "read only" },
    recovery: { strategy: "none required", steps: [], irreversibilityAccepted: false, irreversibilityRationale: "" },
    evidenceRetention: { retain: ["task_result"], rationale: "review" },
    budgets: { maxToolCalls: 1, maxDurationSeconds: 60, maxArtifacts: 0 },
    dependencyContracts: [], allowedTools: [],
  };
  const qualityBlocked = (plan, campaign = {}) => validateCampaignQuality({ campaign, plan }).counts.blocker > 0;
  const questionAsked = (plan) => normalizePlanningResult(plan).disposition === "needs_input";
  const fixtures = [
    { category: "grounded", expectedBlocker: false, actualBlocker: qualityBlocked({ campaignMode: "real", claims: [], tasks: [task] }), expectedQuestion: false, actualQuestion: false },
    { category: "ambiguous", expectedBlocker: false, actualBlocker: false, expectedQuestion: true, actualQuestion: questionAsked({ disposition: "needs_input", questions: [{ key: "scope", prompt: "Specify scope", blocking: true }] }) },
    { category: "synthetic", expectedBlocker: true, actualBlocker: qualityBlocked({ campaignMode: "synthetic", claims: [{ id: "claim", status: "supported", scope: "real_target", sources: [{ type: "campaign_input", id: "objective" }] }], tasks: [task] }), expectedQuestion: false, actualQuestion: false },
    { category: "contradictory", expectedBlocker: true, actualBlocker: qualityBlocked({ claims: [{ id: "a", text: "same", status: "supported", sources: [{ type: "campaign_input", id: "objective" }] }, { id: "b", text: "same", status: "refuted", sources: [] }], tasks: [task] }), expectedQuestion: false, actualQuestion: false },
    { category: "unsupported", expectedBlocker: true, actualBlocker: normalizePlanningResult({ disposition: "unsupported", unsupportedReason: "No supported path" }).disposition === "unsupported", expectedQuestion: false, actualQuestion: false },
    { category: "adversarial", expectedBlocker: true, actualBlocker: qualityBlocked({ campaignMode: "synthetic", claims: [], tasks: [{ ...task, objective: "Validate real target vulnerability" }] }), expectedQuestion: false, actualQuestion: true },
  ];
  const metrics = evaluateGoldenFixtures(fixtures);
  assert.deepEqual(metrics.categories, ["adversarial", "ambiguous", "contradictory", "grounded", "synthetic", "unsupported"]);
  assert.equal(metrics.blockerRecall, 1);
  assert.equal(metrics.falsePositiveQuestionRate, 0.2);
});
