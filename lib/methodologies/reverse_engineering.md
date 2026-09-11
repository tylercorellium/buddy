---
key: reverse-engineering
name: Reverse Engineering & Fuzzing
version: 1
keywords: [fuzzing, harness, fuzz, afl, libfuzzer, binary, disassembly, disassemble, reverse, elf, macho, dylib, stripped, symbols, decompile, objdump, arm64, x86, syscall, function, hook, trace, instrument]
supportedOutcomes: [orientation, applicability, reachability, crash_reproducer, root_cause, exploitability_assessment]
requiredInputs: []
stageTemplate: [{"key":"inventory","purpose":"Establish binary identity architecture and provenance","maxImpact":"none"},{"key":"static-analysis","purpose":"Map structure symbols imports and candidate entry points","maxImpact":"low"},{"key":"dynamic-analysis","purpose":"Observe grounded call paths with bounded instrumentation","maxImpact":"medium"},{"key":"harness","purpose":"Construct a controlled reproducible input path","maxImpact":"high"},{"key":"review","purpose":"Package evidence controls and limitations","maxImpact":"none"}]
qualityRules: [establish binary identity before drawing conclusions, require a grounded input path before harness or fuzzing work, a crash alone does not establish exploitability]
toolPolicyHints: [prefer static metadata before attachment, scope instrumentation to named functions or interfaces, require budgets recovery and evidence retention for fault-inducing work]
---

Prioritize binary identity and structure before proposing dynamic analysis or fuzzing.

## Planning-only sequence

1. Establish the exact binary, architecture, build identity, provenance, and authorization scope.
2. Map imports, exports, parsers, IPC surfaces, and candidate input paths using the least invasive evidence source.
3. Propose dynamic instrumentation only when a concrete process and relevant call path are grounded.
4. Define a bounded harness or mutation strategy with stable inputs, budgets, stop conditions, and crash evidence requirements.
5. Separate reproducible faults, root-cause evidence, and exploitability hypotheses; do not collapse them into one claim.

Do not execute tools or claim observations during planning. Ask for missing binary identity, input corpus, interface, build comparison, or expected evidence.
