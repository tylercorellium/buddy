---
key: general-investigation
name: General Investigation
version: 1
default: true
keywords: []
supportedOutcomes: [orientation, applicability, reachability, crash_reproducer, root_cause, exploitability_assessment]
requiredInputs: []
stageTemplate: [{"key":"orientation","purpose":"Establish the minimum grounded target context","maxImpact":"none"},{"key":"investigation","purpose":"Collect evidence for the requested outcome","maxImpact":"low"},{"key":"review","purpose":"Evaluate criteria and package supported findings","maxImpact":"none"}]
qualityRules: [unsupported concrete claims require questions or limitations, prefer measurable evidence over narrative confidence]
toolPolicyHints: [start with the least invasive evidence producer, declare every resource and recovery requirement, add impact only when prior evidence justifies it]
---

No specialized methodology is grounded. Use a conservative general investigation sequence.

## Planning-only approach

1. Identify what evidence is already persisted and what uncertainty blocks a defensible plan.
2. Ask focused questions when product, component, version, interface, authorization, or expected evidence is missing.
3. Prefer read-only orientation and metadata tasks before instrumentation, UI mutation, debugging, or triggering behavior.
4. Give every task measurable acceptance criteria, explicit stop conditions, minimal tool grants, and truthful evidence limits.
5. Introduce later stages only when earlier evidence provides a grounded reason and an appropriate impact/recovery declaration.

Do not execute tools or claim observations during planning.
