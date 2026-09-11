import assert from "node:assert/strict";
import test from "node:test";

import {
  CAMPAIGN_EXPORT_V1_SCHEMA,
  CAMPAIGN_EXPORT_V2_SCHEMA,
  buildCampaignExport,
  campaignExportVersion,
  parseCampaignExport,
  serializeCampaignExport,
} from "./campaignExport.mjs";
import { validateCampaignQuality } from "./campaignQuality.mjs";

function campaign() {
  return {
    id: "cmp-review",
    instanceId: "vm-1",
    ownerIdentity: "owner-secret",
    objective: "Review the target",
    status: "completed",
    disposition: "ready",
    campaignMode: "real",
    targetOutcome: "applicability",
    researchMaterial: {
      references: ["https://example.test/advisory"],
      sourceMaterial: "Technical details; Bearer value-that-must-not-leak",
      nested: { authorization: "Bearer secret", safe: "retained" },
    },
    deviceSnapshot: { id: "vm-1", osVersion: "18.0", token: "secret" },
    questions: [{ key: "basis", prompt: "Provide a source", credential: "secret" }],
    answers: [{ id: "ans-1", questionKey: "basis", version: 1, value: "advisory", active: true, token: "secret" }],
    claims: [{ id: "claim-1", text: "The target is affected", sources: [{ type: "reference", id: "advisory" }], apiKey: "secret" }],
    assumptions: ["The advisory applies"],
    limitations: ["No fixed build available"],
    campaignSuccessCriteria: [{ id: "applicability", description: "Applicability is determined", measurement: "A persisted task result supports the determination", required: true }],
    methodology: { key: "cve-reproduction", name: "CVE Reproduction", version: "1", selection: "reviewer", requiredInputs: ["authoritative source"], requiredControls: [], qualityRules: ["source required"], toolPolicyHints: ["read first"] },
    waivers: [{ id: "wvr-1", controlKey: "fixed-negative-control", rationale: "No authorized fixed target", claimLimitation: "No differential claim", active: true }],
    controlState: { status: "limited", controls: [{ key: "fixed-negative-control", nested: { privateKey: "secret", safe: "control-safe" } }], limitations: ["No differential claim"] },
    methodologyRequestedKey: "cve-reproduction",
    unsupportedReason: "",
    stages: [
      { key: "observe", order: 0, purpose: "Collect a baseline", entryCriteria: [], exitCriteria: ["Baseline is persisted"], maxImpact: "low", checkpointAfter: true, gateStatus: "accepted", gateDecision: { action: "advance" } },
      { key: "validate", order: 1, purpose: "Validate applicability", entryCriteria: ["Baseline gate accepted"], exitCriteria: ["Applicability is determined"], maxImpact: "medium", checkpointAfter: false, gateStatus: "active", gateDecision: null },
    ],
    currentStageKey: "validate",
    approvedImpact: "medium",
    approvalStageKey: "validate",
    revision: 7,
    checkpointThreshold: 2,
    completionsSinceCheckpoint: 0,
    summary: "Campaign complete",
    keyFindings: ["finding one"],
    validationErrors: [],
    quality: {
      contractVersion: "2", validatorVersion: "1", status: "warnings",
      counts: { blocker: 0, warning: 1, advisory: 0 },
      findings: [{ id: "q-1", severity: "warning", category: "least_privilege", location: "tasks.inspect", message: "Narrow the grant", remediation: "Remove the tool", origin: "deterministic", validatorVersion: "1", material: true }],
      scoring: { version: "1", aggregate: 96, dimensions: [{ id: "controls", score: 92, deductions: [{ id: "d-1", points: 8, findingId: "q-1", checkId: "elevated_tool_not_tied_to_evidence" }] }] },
      critic: { status: "completed", model: "critic-model", version: "1" },
    },
    generation: { plannerModel: "planner-model", criticModel: "critic-model", plannerPromptVersion: "1", criticPromptVersion: "1" },
    planRevisions: [{ planningRevision: 7, generation: { plannerModel: "planner-model", criticModel: "critic-model" }, quality: { status: "warnings" }, methodology: { key: "cve-reproduction", name: "CVE Reproduction", version: "1" }, createdAt: 2 }],
    warningAcknowledgements: [{ findingId: "q-1", planningRevision: 7, acknowledgedAt: 3 }],
    apiKey: "top-secret",
    resourceLeases: [{ resourceKey: "device:vm-1", token: "lease-secret" }],
    events: [{ type: "task_tool", input: { authorization: "Bearer secret" } }],
    tasks: [{
      id: "tsk-1",
      campaignId: "cmp-review",
      key: "inspect",
      title: "Inspect",
      instructions: "Inspect the target",
      context: "Use the baseline",
      contractVersion: 1,
      objective: "Establish target state",
      objectiveType: "validation",
      stageKey: "validate",
      inputs: ["baseline"],
      expectedOutputs: ["state determination"],
      acceptanceCriteria: [{ id: "state", description: "State is determined", measurement: "finding is persisted", evidenceTypes: ["task_result"], required: true }],
      stopConditions: [{ id: "budget", condition: "budget reached", action: "stop" }],
      impact: { level: "low", rationale: "read only" },
      recovery: { strategy: "none required", steps: [] },
      evidenceRetention: { retain: ["task_result"], rationale: "review" },
      budgets: { maxToolCalls: 10, maxDurationSeconds: 300, maxArtifacts: 1 },
      dependencyContracts: [],
      priority: 5,
      status: "succeeded",
      dependencies: [],
      resources: [{ key: "device:vm-1", mode: "shared" }],
      allowedTools: ["read_file"],
      maxAttempts: 2,
      attemptCount: 1,
      attempts: [{ id: "att-1", campaignId: "cmp-review", taskId: "tsk-1", number: 1, status: "succeeded", model: "model", usage: { input_tokens: 12 }, cleanupStatus: "succeeded", cleanup: { status: "succeeded", steps: [{ id: "restore", status: "succeeded", apiKey: "secret" }] }, createdAt: 3, startedAt: 4, endedAt: 5, token: "secret" }],
      result: {
        id: "res-1",
        campaignId: "cmp-review",
        taskId: "tsk-1",
        attemptId: "att-1",
        outcome: "inconclusive",
        acceptanceChecks: [{ criterionId: "state", status: "not_evaluated", reason: "device became unavailable", evidence: [] }],
        recommendedDisposition: "checkpoint",
        completionMode: "fallback",
        summary: "Inspected",
        findings: ["fact"],
        runEvidence: [{ runId: "run-1", controlKeys: ["vulnerable-reproduction"], controlRole: "vulnerable_reproduction", controlOutcome: "passed", environmentId: "env-1", inputHash: `sha256:${"a".repeat(64)}`, timestamp: "2026-09-01T12:00:00.000Z", signature: "fault", instrumentationEnabled: true, evidence: [{ type: "artifact", id: "art-1", headers: { authorization: "secret" } }] }],
        artifacts: [{ id: "art-1", label: "report" }],
        details: { count: 2, nested: { apiKey: "secret", safe: true }, authorization: "secret" },
        createdAt: 5,
      },
      createdAt: 2,
      updatedAt: 5,
      startedAt: 4,
      endedAt: 5,
    }],
    checkpoints: [{
      id: "chk-1",
      campaignId: "cmp-review",
      sequence: 1,
      trigger: "final",
      status: "succeeded",
      baseRevision: 5,
      graphRevision: 7,
      input: { blockedReasons: [], credential: "secret" },
      output: { complete: true, summary: "Done", accessToken: "secret" },
      methodology: { key: "cve-reproduction", name: "CVE Reproduction", version: "1" },
      usage: { output_tokens: 9 },
      createdAt: 6,
      startedAt: 6,
      endedAt: 7,
    }],
    createdAt: 1,
    updatedAt: 7,
    approvedAt: 3,
    endedAt: 7,
    lastCheckpointAt: 7,
  };
}

function allKeys(value, keys = []) {
  if (!value || typeof value !== "object") return keys;
  for (const [key, item] of Object.entries(value)) {
    keys.push(key.toLowerCase().replace(/[^a-z0-9]/g, ""));
    allKeys(item, keys);
  }
  return keys;
}

test("campaign export contains the reviewable graph, results, and checkpoints", () => {
  const exported = buildCampaignExport(campaign(), {
    exportedAt: 1000,
    toolDefs: [{ name: "read_file", description: "Read a file", input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } }],
  });
  assert.equal(exported.schema, CAMPAIGN_EXPORT_V2_SCHEMA);
  assert.equal(exported.exportedAt, "1970-01-01T00:00:01.000Z");
  assert.equal(exported.campaign.objective, "Review the target");
  assert.equal(exported.campaign.disposition, "ready");
  assert.equal(exported.campaign.campaignMode, "real");
  assert.equal(exported.campaign.targetOutcome, "applicability");
  assert.deepEqual(exported.campaign.researchMaterial.references, ["https://example.test/advisory"]);
  assert.equal(exported.campaign.researchMaterial.nested.safe, "retained");
  assert.deepEqual(exported.campaign.deviceSnapshot, { id: "vm-1", osVersion: "18.0" });
  assert.equal(exported.campaign.questions[0].prompt, "Provide a source");
  assert.equal(exported.campaign.answers[0].value, "advisory");
  assert.equal(exported.campaign.claims[0].sources[0].id, "advisory");
  assert.equal(exported.campaign.campaignSuccessCriteria[0].id, "applicability");
  assert.equal(exported.campaign.methodology.key, "cve-reproduction");
  assert.equal(exported.campaign.methodology.version, "1");
  assert.equal(exported.campaign.waivers[0].controlKey, "fixed-negative-control");
  assert.equal(exported.campaign.controlState.status, "limited");
  assert.equal(exported.campaign.methodologyRequestedKey, "cve-reproduction");
  assert.equal(exported.campaign.stages[0].gateStatus, "accepted");
  assert.equal(exported.campaign.currentStageKey, "validate");
  assert.equal(exported.campaign.approvedImpact, "medium");
  assert.equal(exported.campaign.approvalStageKey, "validate");
  assert.equal(exported.campaign.quality.findings[0].category, "least_privilege");
  assert.equal(exported.campaign.quality.validatorVersion, "1");
  assert.equal(exported.campaign.quality.scoring.dimensions[0].deductions[0].findingId, "q-1");
  assert.equal(exported.campaign.generation.plannerModel, "planner-model");
  assert.equal(exported.campaign.planRevisions[0].generation.criticModel, "critic-model");
  assert.equal(exported.campaign.planRevisions[0].methodology.key, "cve-reproduction");
  assert.equal(exported.campaign.warningAcknowledgements[0].findingId, "q-1");
  assert.equal(exported.qualityRecomputation.validator.qualityContractVersion, "2");
  assert.equal(exported.qualityRecomputation.validator.semanticValidatorVersion, "1");
  assert.equal(exported.qualityRecomputation.capabilityCatalog[0].name, "read_file");
  assert.deepEqual(exported.qualityRecomputation.capabilityCatalog[0].inputSchema, [{ name: "path", type: "string", required: true }]);
  assert.equal(exported.qualityRecomputation.plan.tasks[0].acceptanceCriteria[0].id, "state");
  assert.equal(exported.redaction.recursiveSensitiveKeys, true);
  assert.ok(exported.redaction.omittedCategories.includes("credentials"));
  assert.deepEqual(exported.campaign.tasks[0].allowedTools, ["read_file"]);
  assert.equal(exported.campaign.tasks[0].stageKey, "validate");
  assert.equal(exported.campaign.tasks[0].objective, "Establish target state");
  assert.equal(exported.campaign.tasks[0].acceptanceCriteria[0].measurement, "finding is persisted");
  assert.equal(exported.campaign.tasks[0].budgets.maxToolCalls, 10);
  assert.deepEqual(exported.campaign.tasks[0].resources, [{ key: "device:vm-1", mode: "shared" }]);
  assert.equal(exported.campaign.tasks[0].attempts[0].cleanupStatus, "succeeded");
  assert.equal(exported.campaign.tasks[0].attempts[0].cleanup.steps[0].status, "succeeded");
  assert.equal(exported.campaign.tasks[0].result.summary, "Inspected");
  assert.equal(exported.campaign.tasks[0].result.outcome, "inconclusive");
  assert.equal(exported.campaign.tasks[0].result.acceptanceChecks[0].status, "not_evaluated");
  assert.equal(exported.campaign.tasks[0].result.recommendedDisposition, "checkpoint");
  assert.equal(exported.campaign.tasks[0].result.completionMode, "fallback");
  assert.equal(exported.campaign.tasks[0].result.runEvidence[0].runId, "run-1");
  assert.equal(exported.campaign.tasks[0].result.details.nested.safe, true);
  assert.equal(exported.campaign.checkpoints[0].output.summary, "Done");
  assert.equal(exported.campaign.checkpoints[0].methodology.version, "1");
  assert.doesNotThrow(() => JSON.parse(serializeCampaignExport(campaign(), { exportedAt: 1000 })));
});

test("campaign export quality packet deterministically recomputes quality", () => {
  const exported = buildCampaignExport(campaign(), {
    exportedAt: 1000,
    toolDefs: [{ name: "read_file", description: "Read a file", input_schema: {} }],
  });
  const packet = exported.qualityRecomputation;
  const recomputed = validateCampaignQuality({
    campaign: packet.campaign,
    plan: packet.plan,
    capabilityCatalog: packet.capabilityCatalog,
  });
  assert.equal(recomputed.validatorVersion, packet.validator.semanticValidatorVersion);
  assert.equal(recomputed.scoring.version, packet.validator.scoringVersion);
  assert.ok(Array.isArray(recomputed.findings));
});

test("campaign export readers distinguish v1 and v2 while retaining v1 readability", () => {
  const v1 = { schema: CAMPAIGN_EXPORT_V1_SCHEMA, exportedAt: "2025-01-01T00:00:00.000Z", campaign: { id: "legacy", objective: "Legacy export" } };
  const v2 = buildCampaignExport(campaign(), { exportedAt: 1000 });
  assert.equal(campaignExportVersion(v1), 1);
  assert.equal(campaignExportVersion(v2), 2);
  assert.equal(parseCampaignExport(JSON.stringify(v1)).version, 1);
  assert.equal(parseCampaignExport(JSON.stringify(v1)).campaign.objective, "Legacy export");
  assert.equal(parseCampaignExport(JSON.stringify(v2)).version, 2);
  assert.throws(() => parseCampaignExport({ schema: "corellium-buddy/campaign-export@3", campaign: {} }), /Unsupported campaign export schema/);
  assert.throws(() => parseCampaignExport({ schema: CAMPAIGN_EXPORT_V1_SCHEMA }), /missing campaign data/);
});

test("campaign export excludes credentials, identity, events, and live leases", () => {
  const exported = buildCampaignExport(campaign(), { exportedAt: 1000 });
  const keys = allKeys(exported);
  for (const key of ["apikey", "authorization", "credential", "owneridentity", "token", "accesstoken", "events", "resourceleases"]) {
    assert.equal(keys.includes(key), false, `export contained ${key}`);
  }
  assert.equal(JSON.stringify(exported).includes("top-secret"), false);
  assert.equal(JSON.stringify(exported).includes("owner-secret"), false);
  assert.equal(JSON.stringify(exported).includes("value-that-must-not-leak"), false);
  assert.equal(JSON.stringify(exported).includes("privateKey"), false);
  assert.equal(JSON.stringify(exported).includes("control-safe"), true);
  assert.deepEqual(exported.redaction.omittedCategories, [
    "credentials", "authorization_headers", "owner_identity", "live_resource_leases", "raw_events", "raw_tool_input_history",
    "request_headers", "response_headers", "dns_answers", "network_credentials",
  ]);
  const enriched = campaign();
  enriched.resolveReferences = true;
  enriched.externalSources = [{
    id: "src-1", status: "resolved", extractionStatus: "extracted",
    originalUri: "https://example.test/advisory", finalUri: "https://example.test/advisory",
    retrievedAt: "2026-09-11T00:00:00.000Z", contentSha256: "a".repeat(64),
    extractedText: "safe Bearer must-not-leak", headers: { authorization: "Bearer hidden" },
  }];
  const enrichedExport = buildCampaignExport(enriched, { exportedAt: 1000 });
  assert.equal(enrichedExport.campaign.externalSources[0].id, "src-1");
  assert.equal(enrichedExport.campaign.externalSources[0].headers, undefined);
  assert.equal(JSON.stringify(enrichedExport).includes("must-not-leak"), false);
});
