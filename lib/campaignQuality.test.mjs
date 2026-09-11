import assert from "node:assert/strict";
import test from "node:test";

import {
  assertCampaignQuality,
  mergeCampaignQuality,
  validateCampaignQuality,
} from "./campaignQuality.mjs";

const toolDefs = [
  { name: "get_instance_info", description: "Read device metadata." },
  { name: "get_console_log", description: "Read console output." },
  { name: "kdebug_read_memory", description: "Read kernel memory." },
  { name: "kdebug_write_memory", description: "Write kernel memory." },
];

function task(key, overrides = {}) {
  return {
    key,
    title: key,
    instructions: `Collect evidence for ${key}`,
    objective: `Establish ${key}`,
    objectiveType: "investigation",
    inputs: ["campaign evidence"],
    expectedOutputs: ["structured result"],
    acceptanceCriteria: [{ id: `${key}-criterion`, description: `${key} observed`, measurement: "one matching observation", evidenceTypes: ["device_metadata"] }],
    stopConditions: [{ id: "budget", condition: "budget reached", action: "stop" }],
    impact: { level: "low", rationale: "read only" },
    recovery: { strategy: "none required", steps: [], irreversibilityAccepted: false, irreversibilityRationale: "" },
    evidenceRetention: { retain: ["task_result"], rationale: "review" },
    budgets: { maxToolCalls: 5, maxDurationSeconds: 300, maxArtifacts: 1 },
    dependencyContracts: [],
    allowedTools: ["get_instance_info"],
    ...overrides,
  };
}

function plan(overrides = {}) {
  return {
    campaignMode: "real",
    claims: [{
      id: "basis",
      type: "input_fact",
      text: "The device build is 18A1",
      status: "supported",
      confidence: "high",
      scope: "real_target",
      sources: [{ type: "device_snapshot", id: "authorized" }],
    }],
    assumptions: [],
    limitations: [],
    campaignSuccessCriteria: ["Applicability is measured against the authorized build"],
    tasks: [task("inspect")],
    ...overrides,
  };
}

test("corrected grounded plan passes while retaining deterministic warnings", () => {
  const quality = validateCampaignQuality({
    campaign: { campaignMode: "real", targetOutcome: "applicability" },
    plan: plan({ tasks: [task("inspect", {
      allowedTools: ["get_instance_info", "kdebug_read_memory"],
      impact: { level: "medium", rationale: "read-only debugger observation" },
    })] }),
    toolDefs,
  });

  assert.equal(quality.status, "warnings");
  assert.equal(quality.counts.blocker, 0);
  assert.ok(quality.findings.some((item) => item.code === "elevated_tool_not_tied_to_evidence"));
  assert.equal(quality.findings[0].origin, "deterministic");
  assert.equal(quality.findings[0].validatorVersion, "1");
  assert.equal(quality.scoring.version, "1");
  assert.equal(quality.scoring.dimensions.length, 8);
  const deduction = quality.scoring.dimensions.flatMap((item) => item.deductions)[0];
  assert.equal(deduction.findingId, quality.findings[0].id);
  assert.equal(deduction.checkId, quality.findings[0].code);
  assert.equal(quality.findings[0].material, true);
});

test("bad plan identifies grounding, tool-fit, acceptance, and control blockers", () => {
  const bad = plan({
    claims: [{
      id: "invented",
      type: "input_fact",
      text: "CVE-2099-1234 is a kernel memory corruption",
      status: "supported",
      confidence: "high",
      scope: "real_target",
      sources: [{ type: "campaign_input", id: "objective" }],
    }],
    tasks: [task("trigger", {
      objective: "Reproduce the CVE on the real target",
      acceptanceCriteria: [{ id: "corruption", description: "Memory corruption confirmed", measurement: "stable corruption signature", evidenceTypes: ["memory_corruption_signature"] }],
      allowedTools: ["get_console_log", "mystery_mutator", "kdebug_write_memory"],
      impact: { level: "low", rationale: "claimed read only" },
      recovery: { strategy: "", steps: [], irreversibilityAccepted: false, irreversibilityRationale: "" },
    })],
  });
  const quality = validateCampaignQuality({
    campaign: { campaignMode: "real", targetOutcome: "crash_reproducer" },
    plan: bad,
    toolDefs: [...toolDefs, { name: "mystery_mutator", description: "Unknown extension" }],
  });

  assert.equal(quality.status, "blocked");
  assert.ok(quality.scoring.aggregate > 0, "a nonzero aggregate cannot override blockers");
  for (const code of [
    "technical_grounding_missing",
    "unproducible_acceptance_evidence",
    "unannotated_tool",
    "tool_impact_understated",
  ]) assert.ok(quality.findings.some((item) => item.code === code), code);
  assert.throws(() => assertCampaignQuality({ campaign: { campaignMode: "real", targetOutcome: "crash_reproducer" }, plan: bad, toolDefs }), (error) => {
    assert.equal(error.code, "CAMPAIGN_QUALITY_BLOCKED");
    return true;
  });
});

test("missing methodology control mappings are deterministic blockers unless waived", () => {
  const methodology = {
    key: "controlled", name: "Controlled", version: "1", supportedOutcomes: ["crash_reproducer"],
    stageTemplate: [], requiredControls: [{
      key: "negative", label: "Negative control", controlRole: "negative_control",
      requiredForOutcomes: ["crash_reproducer"], minimumDistinctRuns: 1, minimumPassingRuns: 1,
      requireSameEnvironment: false, requireSameInput: false, requireStableSignature: false,
    }],
  };
  const missing = validateCampaignQuality({
    campaign: { campaignMode: "real", targetOutcome: "crash_reproducer", methodology },
    plan: plan({ methodology }), toolDefs,
  });
  assert.ok(missing.findings.some((item) => item.code === "required_control_missing" && item.severity === "blocker"));

  const waived = validateCampaignQuality({
    campaign: {
      campaignMode: "real", targetOutcome: "crash_reproducer", methodology,
      waivers: [{ controlKey: "negative", rationale: "No fixed target", claimLimitation: "No differential claim" }],
    },
    plan: plan({ methodology }), toolDefs,
  });
  assert.ok(!waived.findings.some((item) => item.code === "required_control_missing"));
});

test("methodology constraints surface unsupported outcomes and incomplete stage templates", () => {
  const quality = validateCampaignQuality({
    campaign: { campaignMode: "real", targetOutcome: "root_cause" },
    plan: plan({
      methodology: {
        key: "narrow-method", name: "Narrow Method", version: "1",
        supportedOutcomes: ["applicability"],
        stageTemplate: [{ key: "ground" }, { key: "confirm" }],
      },
      stages: [{ key: "ground" }],
    }),
    toolDefs,
  });
  assert.ok(quality.findings.some((item) => item.code === "methodology_outcome_unsupported" && item.severity === "blocker"));
  assert.ok(quality.findings.some((item) => item.code === "methodology_stage_template_incomplete" && item.severity === "warning"));
});

test("dependency evidence requirements must be producible by their prerequisite", () => {
  const quality = validateCampaignQuality({
    campaign: { campaignMode: "real", targetOutcome: "applicability" },
    plan: plan({ tasks: [
      task("inspect"),
      task("verify", {
        dependencyContracts: [{ taskKey: "inspect", requiredStatus: "succeeded", requiredEvidenceTypes: ["memory_bytes"] }],
      }),
    ] }),
    toolDefs,
  });
  assert.ok(quality.findings.some((item) => item.code === "dependency_evidence_unproducible"));
});

test("synthetic work cannot claim real vulnerability validation", () => {
  const quality = validateCampaignQuality({
    campaign: { campaignMode: "synthetic", targetOutcome: "reachability" },
    plan: plan({
      campaignMode: "synthetic",
      claims: [{ id: "real", type: "observation", text: "Real target was vulnerable", status: "supported", confidence: "high", scope: "real_target", sources: [{ type: "task_result", id: "r1" }] }],
      tasks: [task("simulate", { objective: "Validate a real vulnerability through this synthetic scenario" })],
    }),
    toolDefs,
  });
  assert.ok(quality.findings.some((item) => item.code === "synthetic_real_target_claim"));
  assert.ok(quality.findings.some((item) => item.code === "synthetic_label_inconsistent"));
});

test("critic findings cannot suppress deterministic blockers", () => {
  const deterministic = validateCampaignQuality({
    campaign: { campaignMode: "real", targetOutcome: "applicability" },
    plan: plan({ tasks: [task("inspect", {
      acceptanceCriteria: [{ id: "unsupported", description: "Unsupported proof", measurement: "one observation", evidenceTypes: ["impossible_evidence"] }],
    })] }),
    toolDefs,
  });
  const merged = mergeCampaignQuality(deterministic, {
    findings: [{ severity: "advisory", category: "style", location: "campaign", explanation: "Task titles could be clearer", remediation: "Rename tasks" }],
  }, { model: "critic-model", version: "critic-v1" });

  assert.ok(merged.findings.some((item) => item.code === "unproducible_acceptance_evidence" && item.severity === "blocker"));
  assert.ok(merged.findings.some((item) => item.origin === "model" && item.criticModel === "critic-model"));
  assert.equal(merged.status, "blocked");
});
