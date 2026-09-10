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
    submission("submit_campaign_plan", { tasks: [{ key: "bad" }] }),
    submission("submit_campaign_plan", { tasks: [{ key: "good" }] }, "tool-2"),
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
  const correction = calls[1].messages.find((message) =>
    Array.isArray(message.content) && message.content.some((block) => block.type === "tool_result" && block.is_error)
  );
  assert.ok(correction);
  assert.match(correction.content[0].content, /missing dependency target/);
  assert.equal(output.plan.normalized, true);
  assert.equal(output.usage.total, 30);
  assert.ok(events.some((event) => event.type === "orchestrator_validation_error"));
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
      return submission("submit_campaign_plan", { tasks: [{ key: "good" }] });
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
      result: { summary: "r".repeat(300), findings: ["finding"], artifacts: [] },
    });
  }
  const first = buildCheckpointSnapshot(
    { campaign: { id: "c", objective: "objective", revision: 2 }, tasks },
    { maxTasks: 4, maxResults: 2, maxChars: 4500 }
  );
  const second = buildCheckpointSnapshot(
    { campaign: { id: "c", objective: "objective", revision: 2 }, tasks: [...tasks].reverse() },
    { maxTasks: 4, maxResults: 2, maxChars: 4500 }
  );
  assert.equal(first.serialized, second.serialized);
  assert.deepEqual(first.snapshot.tasks.map((task) => task.key), ["task-01", "task-02", "task-03", "task-04"]);
  assert.equal(first.snapshot.truncation.tasksOmitted, 6);
  assert.equal(first.snapshot.truncation.resultsOmitted, 8);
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
