import test from "node:test";
import assert from "node:assert/strict";

import { CampaignOrchestrator, buildCheckpointSnapshot } from "./campaignOrchestrator.mjs";

function submission(name, input, id = "tool-1") {
  return {
    content: [{ type: "tool_use", id, name, input }],
    stopReason: "tool_use",
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

test("planning exposes only plan submission and corrects invalid graphs", async () => {
  const calls = [];
  const responses = [
    submission("submit_campaign_plan", { disposition: "ready", campaign_mode: "unspecified", questions: [], claims: [], assumptions: [], limitations: [], campaign_success_criteria: [], tasks: [{ key: "bad" }] }),
    submission("submit_campaign_plan", { disposition: "ready", campaign_mode: "unspecified", questions: [], claims: [], assumptions: [], limitations: [], campaign_success_criteria: [], tasks: [{ key: "good" }] }, "tool-2"),
  ];
  const orchestrator = new CampaignOrchestrator({
    callModel: async (options) => {
      calls.push(options);
      return responses.shift();
    },
    validatePlan(plan) {
      if (plan.tasks[0].key === "bad") throw new Error("missing dependency target");
      return { ...plan, normalized: true };
    },
  });
  const events = [];
  const output = await orchestrator.plan({
    apiKey: "key",
    model: "model",
    objective: "Inspect target",
    instanceSummary: "Device one",
    toolDefs: [{ name: "read_file", description: "Read a file." }],
    onEvent: (event) => events.push(event),
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].tools.map((tool) => tool.name), ["submit_campaign_plan"]);
  assert.doesNotMatch(JSON.stringify(calls[0].tools), /read_file.*input_schema/);
  const plannedTask = calls[0].tools[0].input_schema.properties.tasks.items;
  assert.ok(plannedTask.properties.acceptance_criteria.items.properties.required);
  assert.ok(plannedTask.properties.acceptance_criteria.items.required.includes("required"));
  assert.ok(plannedTask.properties.dependencies.items.properties.accepted_outcomes);
  assert.ok(plannedTask.properties.dependencies.items.properties.required_criteria);
  assert.ok(plannedTask.properties.dependencies.items.required.includes("accepted_outcomes"));
  assert.ok(plannedTask.properties.dependencies.items.required.includes("required_criteria"));
  const recovery = plannedTask.properties.recovery;
  assert.ok(recovery.required.includes("prerequisites"));
  assert.ok(recovery.required.includes("finalizers"));
  assert.deepEqual(
    recovery.properties.prerequisites.items.properties.type.enum,
    ["snapshot", "device_state", "app_state", "debugger_detached", "log_baseline", "other"]
  );
  assert.ok(recovery.properties.finalizers.items.required.includes("mandatory"));
  assert.deepEqual(recovery.properties.finalizers.items.properties.tool.enum, ["read_file"]);
  assert.match(calls[0].system, /required known-state prerequisite/);
  assert.match(calls[0].system, /Finalizers run after both satisfying and non-satisfying execution outcomes/);
  assert.match(calls[0].system, /Structured tool capability catalog/);
  assert.match(calls[0].system, /"sideEffectLevel":"read_only"/);
  assert.match(calls[0].system, /"evidenceTypes":\["file_content"\]/);
  assert.match(calls[0].system, /"inputSchema":\[\]/);
  const correction = calls[1].messages.find((message) =>
    Array.isArray(message.content) && message.content.some((block) => block.type === "tool_result" && block.is_error)
  );
  assert.ok(correction);
  assert.match(correction.content[0].content, /missing dependency target/);
  assert.equal(output.plan.normalized, true);
  assert.equal(output.plan.disposition, "ready");
  assert.equal(output.usage.total, 30);
  assert.ok(events.some((event) => event.type === "orchestrator_validation_error"));
});

test("bounded critic findings remain separate from deterministic validation", async () => {
  let critiques = 0;
  const orchestrator = new CampaignOrchestrator({
    callModel: async () => submission("submit_campaign_plan", {
      disposition: "ready", campaign_mode: "real", questions: [], claims: [], assumptions: [], limitations: [], campaign_success_criteria: [],
      tasks: [{
        key: "inspect", title: "Inspect", instructions: "Inspect", objective: "Establish device state", objective_type: "investigation",
        inputs: ["authorized device"], expected_outputs: ["device state"],
        acceptance_criteria: [{ id: "state", description: "State observed", measurement: "one metadata record", evidence_types: ["device_metadata"] }],
        stop_conditions: [{ id: "budget", condition: "budget reached", action: "stop" }],
        impact: { level: "low", rationale: "read only" },
        recovery: { strategy: "none required", steps: [], irreversibility_accepted: false, irreversibility_rationale: "" },
        evidence_retention: { retain: ["task_result"], rationale: "review" },
        budgets: { max_tool_calls: 5, max_duration_seconds: 60, max_artifacts: 0 },
        dependencies: [], allowed_tools: ["get_instance_info"], resources: [], priority: 0, max_attempts: 1,
      }],
    }),
    critiquePlan: async () => {
      critiques++;
      return { findings: [{ severity: "warning", category: "diagnosticity", location: "tasks.inspect", explanation: "The measurement is broad", remediation: "Narrow the observable" }] };
    },
    criticVersion: "critic-v1",
  });
  const output = await orchestrator.plan({
    apiKey: "key", model: "planner-model", criticModel: "critic-model", objective: "Inspect target", campaignMode: "real", targetOutcome: "applicability",
    instanceSummary: "Device", toolDefs: [{ name: "get_instance_info", description: "Read device metadata" }],
  });
  assert.equal(critiques, 1);
  assert.equal(output.plan.quality.status, "warnings");
  assert.equal(output.plan.quality.findings[0].origin, "model");
  assert.equal(output.plan.quality.findings[0].criticModel, "critic-model");
  assert.equal(output.plan.quality.critic.version, "critic-v1");
  assert.equal(output.plan.generation.plannerModel, "planner-model");
  assert.equal(output.plan.generation.criticModel, "critic-model");
});

test("production critic uses its own model and fails closed on outage", async () => {
  const calls = [];
  const orchestrator = new CampaignOrchestrator({
    maxCorrections: 0,
    callModel: async (options) => {
      calls.push(options);
      if (options.model === "critic-model") throw new Error("critic service unavailable");
      return submission("submit_campaign_plan", {
        disposition: "ready", campaign_mode: "real", questions: [], claims: [], assumptions: [], limitations: [], campaign_success_criteria: [],
        tasks: [{
          key: "inspect", title: "Inspect", instructions: "Inspect", objective: "Establish device state", objective_type: "investigation",
          inputs: ["authorized device"], expected_outputs: ["device state"],
          acceptance_criteria: [{ id: "state", description: "State observed", measurement: "one metadata record", evidence_types: ["device_metadata"] }],
          stop_conditions: [{ id: "budget", condition: "budget reached", action: "stop" }],
          impact: { level: "low", rationale: "read only" }, recovery: { strategy: "none required", steps: [], irreversibility_accepted: false, irreversibility_rationale: "" },
          evidence_retention: { retain: ["task_result"], rationale: "review" }, budgets: { max_tool_calls: 5, max_duration_seconds: 60, max_artifacts: 0 },
          dependencies: [], allowed_tools: ["get_instance_info"], resources: [], priority: 0, max_attempts: 1,
        }],
      });
    },
  });
  await assert.rejects(orchestrator.plan({
    apiKey: "key", model: "planner-model", criticModel: "critic-model", criticEnabled: true,
    objective: "Inspect", campaignMode: "real", targetOutcome: "applicability",
    instanceSummary: "Device", toolDefs: [{ name: "get_instance_info", description: "Read device metadata" }],
  }), (error) => error.code === "CAMPAIGN_CRITIC_UNAVAILABLE");
  assert.deepEqual(calls.map((call) => call.model), ["planner-model", "critic-model"]);
});

test("underspecified CVE planning can request input without executable tasks", async () => {
  const calls = [];
  const orchestrator = new CampaignOrchestrator({
    callModel: async (options) => {
      calls.push(options);
      return submission("submit_campaign_plan", {
        disposition: "needs_input",
        campaign_mode: "unspecified",
        questions: [{ key: "technical-basis", prompt: "Provide an advisory or patch", reason: "An identifier alone is insufficient", type: "reference_or_attachment", blocking: true, resolves: ["vulnerability-details"] }],
        claims: [{ id: "claim-objective", type: "input_fact", text: "The objective names CVE-2099-1234", status: "supported", confidence: "high", scope: "unspecified", sources: [{ type: "campaign_input", id: "objective" }] }],
        assumptions: [], limitations: ["Affected product and vulnerability class are unknown"], campaign_success_criteria: [], tasks: [],
      });
    },
  });
  const output = await orchestrator.plan({
    apiKey: "key", model: "model", objective: "Develop a sample PoC for CVE-2099-1234",
    campaignMode: "unspecified", targetOutcome: "crash_reproducer",
    researchMaterial: { references: [] }, deviceSnapshot: { id: "vm-1", osVersion: "18" },
    instanceSummary: "Device one", toolDefs: [{ name: "kdebug_attach", description: "Attach debugger." }],
  });
  assert.equal(output.plan.disposition, "needs_input");
  assert.deepEqual(output.plan.tasks, []);
  assert.match(calls[0].system, /Never infer a product, component.*vulnerability class/i);
  assert.match(calls[0].system, /synthetic exercises explicitly synthetic/i);
  assert.match(calls[0].messages[0].content, /"targetOutcome":"crash_reproducer"/);
  assert.match(calls[0].messages[0].content, /"osVersion":"18"/);
});

test("planning corrects invented claim source ids before persistence", async () => {
  const calls = [];
  const claim = (id) => ({
    id: "claim-cve-unresolvable", type: "input_fact", text: "The objective names a CVE without technical details",
    status: "supported", confidence: "high", scope: "unspecified", sources: [{ type: "campaign_input", id }],
  });
  const responses = [
    submission("submit_campaign_plan", {
      disposition: "needs_input", campaign_mode: "unspecified",
      questions: [{ key: "technical-basis", prompt: "Provide an advisory", blocking: true }],
      claims: [claim("campaign-intake")], assumptions: [], limitations: [], campaign_success_criteria: [], tasks: [],
    }),
    submission("submit_campaign_plan", {
      disposition: "needs_input", campaign_mode: "unspecified",
      questions: [{ key: "technical-basis", prompt: "Provide an advisory", blocking: true }],
      claims: [claim("objective")], assumptions: [], limitations: [], campaign_success_criteria: [], tasks: [],
    }, "tool-2"),
  ];
  const orchestrator = new CampaignOrchestrator({
    callModel: async (options) => {
      calls.push(options);
      return responses.shift();
    },
  });
  const events = [];
  const output = await orchestrator.plan({
    apiKey: "key", model: "model", objective: "Develop a sample PoC for CVE-2099-1234",
    researchMaterial: { sourceMaterial: "user-supplied note", references: [] },
    externalSources: [
      { id: "ext-ready", status: "resolved", extractionStatus: "extracted", contentSha256: "a".repeat(64) },
      { id: "ext-blocked", status: "blocked", extractionStatus: "blocked" },
    ],
    deviceSnapshot: { id: "vm-1", osVersion: "18" }, instanceSummary: "Device one",
    onEvent: (event) => events.push(event),
  });

  assert.equal(calls.length, 2);
  const packet = calls[0].messages[0].content;
  assert.match(packet, /"campaign_input":\["objective","sourceMaterial","research_material"\]/);
  assert.match(packet, /"device_snapshot":\["id","osVersion"\]/);
  assert.match(packet, /"external_source":\["ext-ready"\]/);
  assert.doesNotMatch(packet, /"external_source":\[[^\]]*ext-blocked/);
  assert.match(calls[0].system, /Never invent aliases or aggregate IDs such as campaign-intake/);
  const correction = calls[1].messages.find((message) =>
    Array.isArray(message.content) && message.content.some((block) => block.type === "tool_result" && block.is_error)
  );
  assert.match(correction.content[0].content, /unknown campaign_input source campaign-intake/);
  assert.equal(output.plan.claims[0].sources[0].id, "objective");
  assert.ok(events.some((event) => event.type === "orchestrator_validation_error"));
});

test("replanning includes prior questions and active answer versions", async () => {
  const calls = [];
  const orchestrator = new CampaignOrchestrator({
    callModel: async (options) => {
      calls.push(options);
      return submission("submit_campaign_plan", {
        disposition: "needs_input", campaign_mode: "real",
        questions: [{ key: "version", prompt: "Clarify the build", blocking: true }],
        claims: [], assumptions: [], limitations: [], campaign_success_criteria: [], tasks: [],
      });
    },
  });
  await orchestrator.plan({
    apiKey: "key", model: "model", objective: "Assess",
    questions: [{ key: "source", prompt: "Provide a source", blocking: true }],
    answers: [
      { id: "ans-old", questionKey: "source", value: "old", version: 1, active: false },
      { id: "ans-current", questionKey: "source", value: "artifact-1", version: 2, active: true },
    ],
    instanceSummary: "Device",
  });
  const packet = calls[0].messages[0].content;
  assert.match(packet, /"priorQuestions"/);
  assert.match(packet, /"id":"ans-current","questionKey":"source","value":"artifact-1","version":2,"sourceType":"user"/);
  assert.doesNotMatch(packet, /"value":"old"/);
  assert.match(calls[0].system, /Do not repeat an answered question/);
});

test("planning failure is bounded and visible to caller", async () => {
  let calls = 0;
  const orchestrator = new CampaignOrchestrator({
    maxCorrections: 1,
    callModel: async () => {
      calls++;
      return { content: [{ type: "text", text: "I will plan." }], stopReason: "end_turn" };
    },
  });
  await assert.rejects(
    orchestrator.plan({ apiKey: "k", model: "m", objective: "x", instanceSummary: "d" }),
    /submit_campaign_plan exactly once/
  );
  assert.equal(calls, 2);
});

test("missing or duplicate submission tools use a valid text correction", async () => {
  const calls = [];
  const orchestrator = new CampaignOrchestrator({
    maxCorrections: 1,
    callModel: async (options) => {
      calls.push(options);
      if (calls.length === 1) {
        return { content: [{ type: "text", text: "planning" }], stopReason: "end_turn" };
      }
      return submission("submit_campaign_plan", { disposition: "ready", campaign_mode: "unspecified", questions: [], claims: [], assumptions: [], limitations: [], campaign_success_criteria: [], tasks: [{ key: "good" }] });
    },
    validatePlan: (plan) => plan,
  });
  await orchestrator.plan({ apiKey: "k", model: "m", objective: "x", instanceSummary: "d" });
  const correction = calls[1].messages.find((message) => typeof message.content === "string" && /exactly once/.test(message.content));
  assert.ok(correction);
  assert.match(correction.content, /exactly once/);
  assert.doesNotMatch(JSON.stringify(correction), /invalid-0/);
});

test("checkpoint snapshot is deterministic, capped, and records truncation", () => {
  const tasks = [];
  for (let i = 10; i >= 1; i--) {
    tasks.push({
      key: `task-${i.toString().padStart(2, "0")}`,
      title: "x".repeat(200),
      status: "succeeded",
      dependencies: [],
      resources: [{ key: "device:d", mode: "shared" }],
      result: { outcome: "inconclusive", acceptanceChecks: [{ criterionId: "observed", status: "not_evaluated", reason: "bounded", evidence: [] }], recommendedDisposition: "checkpoint", completionMode: "fallback", summary: "r".repeat(300), findings: [{ claim: "finding", type: "observation", confidence: "high", status: "supported", scope: "real_target", evidence: [{ type: "task_result", id: "result-1" }] }], artifacts: [], limitations: ["bounded observation"] },
    });
  }
  const first = buildCheckpointSnapshot(
    { campaign: { id: "c", objective: "objective", revision: 2 }, tasks },
    { maxTasks: 4, maxResults: 2, maxChars: 5000 }
  );
  const second = buildCheckpointSnapshot(
    { campaign: { id: "c", objective: "objective", revision: 2 }, tasks: [...tasks].reverse() },
    { maxTasks: 4, maxResults: 2, maxChars: 5000 }
  );
  assert.equal(first.serialized, second.serialized);
  assert.deepEqual(first.snapshot.tasks.map((task) => task.key), ["task-01", "task-02", "task-03", "task-04"]);
  assert.equal(first.snapshot.truncation.tasksOmitted, 6);
  assert.equal(first.snapshot.truncation.resultsOmitted, 8);
  assert.equal(first.snapshot.tasks[0].result.findings[0].claim, "finding");
  assert.deepEqual(first.snapshot.tasks[0].result.findings[0].evidence, [{ type: "task_result", id: "result-1" }]);
  assert.deepEqual(first.snapshot.tasks[0].result.limitations, ["bounded observation"]);
  assert.equal(first.snapshot.tasks[0].result.outcome, "inconclusive");
  assert.equal(first.snapshot.tasks[0].result.completionMode, "fallback");
  assert.equal(first.snapshot.tasks[0].acceptanceChecks[0].status, "not_evaluated");
});

test("checkpoint rejects model attempts to rewrite terminal work", async () => {
  const orchestrator = new CampaignOrchestrator({
    maxCorrections: 0,
    callModel: async () => submission("submit_campaign_checkpoint", {
      action: "revise",
      update_tasks: [{ key: "done", title: "rewrite" }],
    }),
  });
  await assert.rejects(orchestrator.checkpoint({
    apiKey: "k",
    model: "m",
    campaign: { id: "c", objective: "x", revision: 1 },
    tasks: [{ key: "done", status: "succeeded", dependencies: [], resources: [] }],
    trigger: "threshold",
  }), /cannot update succeeded task done/);
});

test("valid checkpoint decisions flow through injected graph validation", async () => {
  const orchestrator = new CampaignOrchestrator({
    callModel: async () => submission("submit_campaign_checkpoint", {
      action: "revise",
      add_tasks: [{ key: "follow-up" }],
    }),
    validateCheckpoint(decision, context) {
      assert.equal(context.snapshot.campaign.revision, 7);
      return { ...decision, validated: true };
    },
  });
  const output = await orchestrator.checkpoint({
    apiKey: "k",
    model: "m",
    campaign: { id: "c", objective: "x", revision: 7 },
    tasks: [{ key: "pending", status: "pending", dependencies: [], resources: [] }],
    trigger: "blocked",
  });
  assert.equal(output.decision.validated, true);
  assert.equal(output.snapshot.trigger, "blocked");
});
