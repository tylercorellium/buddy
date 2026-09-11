---
key: cve-reproduction
name: CVE Reproduction
version: 1
keywords: [cve, advisory, vulnerable, fixed build, patch, reproducer]
supportedOutcomes: [applicability, reachability, crash_reproducer, root_cause, exploitability_assessment]
requiredInputs: [authoritative technical source, affected product or component, affected or fixed version evidence]
requiredControls: [{"key":"vulnerable-reproduction","label":"Vulnerable-build reproduction","description":"Reproduce the stable fault on the vulnerable build using the minimized input.","controlRole":"vulnerable_reproduction","requiredForOutcomes":["crash_reproducer","root_cause","exploitability_assessment"],"minimumDistinctRuns":2,"minimumPassingRuns":2,"requireSameEnvironment":true,"requireSameInput":true,"requireStableSignature":true,"claimLimitation":"A repeatable vulnerable-build fault was not established."},{"key":"fixed-negative-control","label":"Fixed-build negative control","description":"Use the identical minimized input against an equivalent fixed build or mitigation and retain its non-reproduction result.","controlRole":"negative_control","requiredForOutcomes":["crash_reproducer","root_cause","exploitability_assessment"],"minimumDistinctRuns":1,"minimumPassingRuns":1,"requireSameEnvironment":true,"requireSameInput":true,"requireStableSignature":false,"compareInputWith":"vulnerable-reproduction","claimLimitation":"No equivalent fixed-build or mitigation negative control was completed; differential vulnerability claims are unsupported."},{"key":"instrumentation-off-confirmation","label":"Instrumentation-off confirmation","description":"Confirm the stable fault with instrumentation disabled.","controlRole":"instrumentation_off","requiredForOutcomes":["crash_reproducer","root_cause","exploitability_assessment"],"minimumDistinctRuns":1,"minimumPassingRuns":1,"requireSameEnvironment":true,"requireSameInput":true,"requireStableSignature":true,"compareInputWith":"vulnerable-reproduction","compareSignatureWith":"vulnerable-reproduction","instrumentationEnabled":false,"claimLimitation":"The result was not confirmed without instrumentation and may depend on the observation setup."}]
stageTemplate: [{"key":"source-ingestion","purpose":"Ground the campaign in authoritative technical material","maxImpact":"none"},{"key":"applicability","purpose":"Establish target and version applicability","maxImpact":"low"},{"key":"differential","purpose":"Compare patch or binary states","maxImpact":"low"},{"key":"reachability","purpose":"Establish the relevant entry point is reachable","maxImpact":"low"},{"key":"instrumentation","purpose":"Apply the narrowest necessary instrumentation","maxImpact":"medium"},{"key":"trigger","purpose":"Run a deterministic bounded trigger","maxImpact":"high"},{"key":"vulnerable-fixed-confirmation","purpose":"Confirm a vulnerable and fixed or mitigated differential","maxImpact":"high"},{"key":"instrumentation-off-confirmation","purpose":"Confirm the result with instrumentation disabled","maxImpact":"high"},{"key":"evidence-package","purpose":"Package claims, controls, limitations, and evidence","maxImpact":"none"}]
qualityRules: [authoritative source required before executable real-target reproduction, synthetic evidence cannot validate a real CVE, vulnerable/fixed or equivalent differential required for reproduction claims, instrumentation-off confirmation required for final reproduction claims]
toolPolicyHints: [begin with source and metadata evidence, use read-only applicability and reachability probes before instrumentation, never select kernel debugging from a CVE identifier alone, require recovery before controlled crashes]
---

Use this methodology only when persisted technical evidence supports classifying the objective as CVE reproduction. A CVE identifier alone is not a technical basis.

## Planning-only sequence

1. Ingest and cite authoritative source material.
2. Establish affected product, component, versions, and target applicability.
3. Identify a patch, binary, fixed-build, or mitigation differential.
4. Establish entry-point reachability using the least invasive evidence producer.
5. Add narrow instrumentation only when earlier evidence identifies a relevant surface.
6. Define a deterministic, budgeted trigger and explicit stop conditions.
7. Compare vulnerable and fixed or mitigated states with stable inputs and signatures.
8. Confirm the result with instrumentation disabled where the claim requires it.
9. Produce an evidence package that records controls, environment identity, limitations, and scoped claims.

Do not execute tools or claim observations during planning. If required technical inputs are missing, return `needs_input` with focused questions and no executable tasks. Synthetic exercises must remain explicitly synthetic and cannot establish reproduction of a real CVE.
