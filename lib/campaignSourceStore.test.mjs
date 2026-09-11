import assert from "node:assert/strict";
import test from "node:test";

import { CampaignStore } from "./campaignStore.mjs";

function resolved(originalUri, text = "persisted source") {
  return {
    status: "resolved",
    originalUri,
    finalUri: originalUri,
    retrievedAt: "2026-09-11T00:00:00.000Z",
    contentSha256: "a".repeat(64),
    contentType: "text/plain",
    byteLength: text.length,
    extractionStatus: "extracted",
    extractedText: text,
    redirects: [],
    redactions: {},
  };
}

test("external sources are opt-in, campaign-scoped, immutable, and durable", () => {
  const previous = process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST;
  process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST = "example.com";
  const store = new CampaignStore(":memory:");
  try {
    const untouched = store.createCampaign({
      id: "cmp-plain", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "inspect",
      researchMaterial: { references: ["https://example.com/plain"] },
    }, 1000);
    assert.equal(untouched.resolveReferences, false);
    assert.deepEqual(untouched.externalSources, []);

    const campaign = store.createCampaign({
      id: "cmp-sources", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "inspect",
      resolveReferences: true,
      researchMaterial: { references: ["https://example.com/advisory"] },
    }, 1001);
    assert.equal(campaign.resolveReferences, true);
    assert.equal(campaign.externalSources.length, 1);
    assert.equal(campaign.externalSources[0].status, "pending");
    assert.deepEqual(store.listExternalSources("owner-b", campaign.id), []);

    const source = campaign.externalSources[0];
    const completed = store.completeExternalSource(campaign.id, source.id, resolved(source.originalUri), 1002);
    assert.equal(completed.status, "resolved");
    assert.equal(store.getCampaign("owner-a", campaign.id).externalSources[0].contentSha256, "a".repeat(64));
    assert.throws(() => store.completeExternalSource(campaign.id, source.id, resolved(source.originalUri), 1003), /already terminal/);
  } finally {
    store.close();
    if (previous == null) delete process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST;
    else process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST = previous;
  }
});

test("blocked and failed source resolution never becomes claim evidence", () => {
  const previous = process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST;
  process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST = "example.com";
  const store = new CampaignStore(":memory:");
  try {
    let campaign = store.createCampaign({
      id: "cmp-source-claims", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "inspect",
      resolveReferences: true,
      researchMaterial: { references: ["https://example.com/good", "http://example.com/blocked"] },
    }, 2000);
    assert.equal(campaign.externalSources.find((source) => source.originalUri.startsWith("http:"))?.status, "blocked");
    const pending = campaign.externalSources.find((source) => source.status === "pending");
    store.failExternalSource(campaign.id, pending.id, Object.assign(new Error("timeout"), { code: "timeout", extractionStatus: "timeout" }), 2001);
    assert.throws(() => store.installPlanningResult("owner-a", campaign.id, {
      disposition: "needs_input",
      questions: [{ key: "more", prompt: "Provide evidence", blocking: true }],
      claims: [{ id: "bad", type: "input_fact", text: "unsupported", status: "supported", confidence: "high", scope: "real_target", sources: [{ type: "external_source", id: pending.id }] }],
      tasks: [],
    }, { expectedRevision: campaign.revision, now: 2002 }), /unknown external_source source/);
  } finally {
    store.close();
    if (previous == null) delete process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST;
    else process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST = previous;
  }
});

test("resolved external source can support a same-campaign claim", () => {
  const previous = process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST;
  process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST = "example.com";
  const store = new CampaignStore(":memory:");
  try {
    let campaign = store.createCampaign({
      id: "cmp-source-supported", ownerIdentity: "owner-a", instanceId: "vm-1", objective: "inspect",
      resolveReferences: true, researchMaterial: { references: ["https://example.com/good"] },
    }, 3000);
    const source = campaign.externalSources[0];
    store.completeExternalSource(campaign.id, source.id, resolved(source.originalUri), 3001);
    campaign = store.installPlanningResult("owner-a", campaign.id, {
      disposition: "needs_input",
      questions: [{ key: "scope", prompt: "Confirm scope", blocking: true }],
      claims: [{ id: "supported", type: "input_fact", text: "source statement", status: "supported", confidence: "medium", scope: "real_target", sources: [{ type: "external_source", id: source.id }] }],
      tasks: [],
    }, { expectedRevision: campaign.revision, now: 3002 });
    assert.equal(campaign.claims[0].sources[0].id, source.id);
  } finally {
    store.close();
    if (previous == null) delete process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST;
    else process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST = previous;
  }
});
