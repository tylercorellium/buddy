---
key: kernel-debugging
name: Kernel Debugging & Security Research
version: 1
keywords: [kernel, kdebug, gdb stub, kaslr, slide, panic, vulnerability, privilege escalation, syscall, sysent, kalloc, zone, heap, ipc, mach port, pmap, ppl, pac, ptrauth, kernelcache, memory corruption, kernel struct, kernel memory, breakpoint, register, ttbr, vbar, iokit, mig]
supportedOutcomes: [orientation, applicability, reachability, root_cause, exploitability_assessment]
requiredInputs: [specific kernel subsystem or grounded technical target]
stageTemplate: [{"key":"grounding","purpose":"Establish target subsystem build and technical basis","maxImpact":"none"},{"key":"anchors","purpose":"Establish kernel base slide registers and trusted anchors","maxImpact":"medium"},{"key":"derive","purpose":"Derive structures and relevant control flow","maxImpact":"medium"},{"key":"confirm","purpose":"Confirm inferences with independent evidence","maxImpact":"high"},{"key":"review","purpose":"Package unslid addresses confidence controls and limitations","maxImpact":"none"}]
qualityRules: [a vulnerability keyword alone never justifies kernel debugging, every inferred address or offset requires independent confirmation, debugger ownership must remain exclusive, detach or recovery steps are mandatory]
toolPolicyHints: [declare exclusive device and debugger resources, establish anchors before breakpoints or memory interpretation, record addresses unslid, account for target mitigations]
---

Kernel debugging drives a live kernel through a single GDB-stub connection and freezes the device while attached. Plan it as a sequential, exclusive workflow only when persisted evidence identifies a specific subsystem or technical target.

## Planning-only sequence

1. Establish the exact build, architecture, target subsystem, entry point, authorization, and recovery expectations.
2. Define trusted anchors such as kernel base, slide, relevant EL1 registers, and current execution context before interpreting memory.
3. Derive structures or control flow incrementally, attaching confidence and provenance to each inferred offset or address.
4. Require independent confirmation before a derived value becomes an input to higher-impact work.
5. Account explicitly for active mitigations and distinguish primitive discovery, code execution, and persistence.
6. Include detach, resume, timeout, and clean-state recovery steps for every debugger stage.

Do not execute tools, fan out debugger ownership, or claim observations during planning. If the technical target is not grounded, return `needs_input` rather than selecting kernel debugging from generic vulnerability terms.
