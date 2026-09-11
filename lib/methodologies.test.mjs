import assert from "node:assert/strict";
import test from "node:test";

import { classify, classifyCampaign, getMethodology, listMethodologies, methodologyGuidance } from "./methodologies.mjs";

test("methodology catalog exposes versioned structured metadata", () => {
  const cve = getMethodology("cve-reproduction");
  assert.equal(cve.name, "CVE Reproduction");
  assert.equal(cve.version, "1");
  assert.ok(cve.supportedOutcomes.includes("crash_reproducer"));
  assert.ok(cve.requiredInputs.length > 0);
  assert.equal(cve.stageTemplate[0].key, "source-ingestion");
  assert.deepEqual(cve.requiredControls.map((control) => control.key), [
    "vulnerable-reproduction", "fixed-negative-control", "instrumentation-off-confirmation",
  ]);
  assert.equal(cve.requiredControls[0].minimumDistinctRuns, 2);
  assert.ok(cve.qualityRules.length > 0);
  assert.ok(cve.toolPolicyHints.length > 0);
  assert.ok(listMethodologies().some((item) => item.key === "general-investigation"));
});

test("CVE methodology selection requires supplied technical evidence", () => {
  const ambiguous = classifyCampaign({ objective: "Develop a PoC for CVE-2099-1234" });
  assert.equal(ambiguous.key, "general-investigation");
  assert.equal(ambiguous.candidateKey, "cve-reproduction");
  assert.match(ambiguous.classificationReason, /withheld/i);

  const grounded = classifyCampaign({
    objective: "Develop a PoC for CVE-2099-1234",
    researchMaterial: { references: ["https://example.test/advisory"] },
  });
  assert.equal(grounded.key, "cve-reproduction");
  assert.equal(grounded.version, "1");
});

test("reviewer selection and compatibility classification remain available", () => {
  const selected = classifyCampaign({ objective: "inspect", requestedKey: "network-analysis" });
  assert.equal(selected.key, "network-analysis");
  assert.equal(selected.selection, "reviewer");
  assert.throws(() => classifyCampaign({ objective: "inspect", requestedKey: "missing" }), /Unknown campaign methodology/);
  assert.throws(() => classifyCampaign({ objective: "Assess CVE-2099-1234", requestedKey: "cve-reproduction" }), /technical source material/);
  assert.equal(typeof classify("inspect network traffic").body, "string");
  assert.doesNotMatch(methodologyGuidance(selected).body, /spawn agents/i);
});
