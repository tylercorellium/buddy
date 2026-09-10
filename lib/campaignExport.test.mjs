import assert from "node:assert/strict";
import test from "node:test";

import { buildCampaignExport, serializeCampaignExport } from "./campaignExport.mjs";

function campaign() {
  return {
    id: "cmp-review",
    instanceId: "vm-1",
    ownerIdentity: "owner-secret",
    objective: "Review the target",
    status: "completed",
    revision: 7,
    checkpointThreshold: 2,
    completionsSinceCheckpoint: 0,
    summary: "Campaign complete",
    keyFindings: ["finding one"],
    validationErrors: [],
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
      priority: 5,
      status: "succeeded",
      dependencies: [],
      resources: [{ key: "device:vm-1", mode: "shared" }],
      allowedTools: ["read_file"],
      maxAttempts: 2,
      attemptCount: 1,
      attempts: [{ id: "att-1", campaignId: "cmp-review", taskId: "tsk-1", number: 1, status: "succeeded", model: "model", usage: { input_tokens: 12 }, createdAt: 3, startedAt: 4, endedAt: 5, token: "secret" }],
      result: {
        id: "res-1",
        campaignId: "cmp-review",
        taskId: "tsk-1",
        attemptId: "att-1",
        summary: "Inspected",
        findings: ["fact"],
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
  const exported = buildCampaignExport(campaign(), { exportedAt: 1000 });
  assert.equal(exported.schema, "corellium-buddy/campaign-export@1");
  assert.equal(exported.exportedAt, "1970-01-01T00:00:01.000Z");
  assert.equal(exported.campaign.objective, "Review the target");
  assert.deepEqual(exported.campaign.tasks[0].allowedTools, ["read_file"]);
  assert.deepEqual(exported.campaign.tasks[0].resources, [{ key: "device:vm-1", mode: "shared" }]);
  assert.equal(exported.campaign.tasks[0].result.summary, "Inspected");
  assert.equal(exported.campaign.tasks[0].result.details.nested.safe, true);
  assert.equal(exported.campaign.checkpoints[0].output.summary, "Done");
  assert.doesNotThrow(() => JSON.parse(serializeCampaignExport(campaign(), { exportedAt: 1000 })));
});

test("campaign export excludes credentials, identity, events, and live leases", () => {
  const exported = buildCampaignExport(campaign(), { exportedAt: 1000 });
  const keys = allKeys(exported);
  for (const key of ["apikey", "authorization", "credential", "owneridentity", "token", "accesstoken", "events", "resourceleases"]) {
    assert.equal(keys.includes(key), false, `export contained ${key}`);
  }
  assert.equal(JSON.stringify(exported).includes("top-secret"), false);
  assert.equal(JSON.stringify(exported).includes("owner-secret"), false);
});
