---
name: Kernel Debugging & Security Research
keywords: [kernel, kdebug, gdb stub, kaslr, slide, panic, exploit, exploitation, vulnerability, vuln, privilege escalation, syscall, sysent, kalloc, zone, heap, ipc, mach port, pmap, ppl, pac, ptrauth, kernelcache, jailbreak, use-after-free, uaf, memory corruption, kernel struct, kernel memory, breakpoint, register, ttbr, vbar, iokit, mig]
---

Kernel debugging drives the live kernel through the GDB stub (`kdebug_*` tools). Attaching FREEZES the entire device, so this is fundamentally a single-driver task — decompose accordingly.

## Decomposition

- **Do NOT fan out across the debugger.** Only one connection can drive the halted kernel; parallel agents gain nothing and collide. Use ONE focused, exclusive kernel-debug agent that owns the device and runs the full anchor → derive → confirm loop.
- Steps are dependent, not independent: each finding (an address, a struct offset, a breakpoint hit) informs the next target. Spawn sequentially and feed each report into the next agent's task — never spawn the next kernel step before you have the previous one's result.
- The one place a second agent helps is OFF-device static analysis in parallel: have the kernel-debug agent dump memory/regions with `kdebug_read_memory` + `create_artifact`, and a separate `disarm` agent disassemble those dumps. Different backends, no contention.

## The kernel-debug agent

Give it the seasoned reverse-engineer's methodology (it receives the full kernel-RE guidance automatically once granted kdebug tools): assume no symbols, anchor on EL1 system registers and the Mach-O kernel base, derive structs by dumping-and-annotating memory, and CONFIRM every inference with independent evidence before relying on it. Record the KASLR slide and report addresses unslid. Detach when done so the device resumes.

## Target selection (where XNU bugs live)

Point the kernel-debug agent (and any static-analysis helper) at the high-yield surfaces, and choose by what the device's mitigations leave standing:

- **Mach IPC** — refcount/lifetime bugs on `ipc_port`/`ipc_object` (`io_references` is the most-exploited field); the richest source of R/W primitives.
- **MIG** — the consumed-vs-not-consumed ownership contract (success = consumed, error = freed by MIG); "consume then return error" → double-free/UAF on a port.
- **IOKit user clients** — `externalMethod` selector bound checks, scalar/struct count-size confusion, `structureInputSize` used as a length, cross-call object lifetime; `IOSurface` for grooming/leaks.
- **VM** — `vm_map_copy` confusions and copy-on-write bugs; on modern silicon the **physical-UAF (PUAF)** family (dangling PTE → data-only kernel R/W, sidestepping PAC/KTRR) is the workhorse — see the kfd-style template.
- Mitigation-aware framing: PAC pushes you to data-only; PPL/SPTM means kernel R/W ≠ code execution ≠ persistence; on A19/M5+ MIE/EMTE makes linear overflows and UAF fault early, so prefer logic bugs, same-bucket type confusions, and races there.

The kernel-debug sub-agent receives the full strategic VR reference automatically once it has kdebug tools — keep its task focused on a specific subsystem/structure and let it apply the methodology.

## Key questions to answer

- What are the anchors? (kernel base + slide, `vbar_el1`, `ttbr1_el1`, current task via `tpidr_el1`)
- What subsystem is in scope, and where is it reached? (the syscall / IOKit / MIG entry to breakpoint)
- Which structures govern the target, and what are their confirmed offsets and confidence levels?
- Where is the attack surface, and what invariant would an exploit have to violate?
- Which mitigations are live on THIS device, and which bug classes do they leave viable?
