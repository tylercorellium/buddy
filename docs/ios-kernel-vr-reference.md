# iOS Kernel Vulnerability Research — A Deep Technical Reference

> Canonical source for Buddy's kernel methodology. The working guidance buddy
> actually receives is the distilled `KERNEL_VR_GUIDANCE` / `KERNEL_RE_GUIDANCE`
> blocks in `lib/persona.mjs` and the `kernel_debugging.md` methodology; this
> document is the full reference they were distilled from. Keep this file as the
> source of truth and re-distill the prompts from it when it changes.

A practitioner's reference in the Project Zero idiom. This goes as deep as a single document usefully can across the whole XNU exploitation stack: the IPC and object models, the heap, the VM subsystem, the hardware mitigation lattice (PAC / KTRR / PPL / SPTM / MIE), primitive engineering, tooling, fuzzing, and variant analysis. It is a methodology and systems-comprehension document — the durable knowledge that outlives any individual patched bug, which is exactly the part worth writing down.

---

## Part I — Mach IPC: the capability system at the heart of XNU

If you learn one subsystem completely, make it this one. Mach IPC is the substrate everything else stands on, it is the richest historical source of bugs, and — critically — it provides the objects most often weaponized into a kernel read/write primitive. You must hold its data model in your head as clearly as the people who maintain it.

### I.1 The object model

- **ipc_space** — a task's port-name namespace. Every process has one. It owns a table mapping port names (the integer handles userspace sees, e.g. what `mach_task_self()` returns) to entries.
- **ipc_entry** — one slot in that table. It records which ipc_object the name refers to and the rights bits the task holds for it. Names are per-space; the same port has different names in different tasks.
- **ipc_object** — the common header shared by ports and port-sets. Two fields dominate your thinking:
  - **io_references** — the reference count. This 32-bit integer is the single most exploited field in the kernel. An over-release drives it to zero early and frees a live object → use-after-free. An over-retain leaks it, which is sometimes itself wrappable into a controlled free later.
  - **io_lock_data** — the object lock.
- **ipc_port** — the port proper. Key fields: `ip_messages` (the queue), `ip_receiver` (the space holding the receive right), `ip_kobject` (when the port represents a kernel object), `ip_bits` (active flag + the kobject type, the IKOT_* enum), `ip_srights`/`ip_sorights` (send / send-once right counts), `ip_nsrequest`, `ip_pdrequest`.

### I.2 Port rights — the capabilities

A right is a capability. The kinds:

- **Receive right** — exactly one holder; the "server" end. Holding it lets you dequeue messages. Moving a receive right moves the port's identity.
- **Send right** — many holders; lets you enqueue messages. Reference-counted via `ip_srights`.
- **Send-once right** — a one-shot send, consumed on use; the canonical reply-port mechanism.
- **Port-set** — a receive-side aggregation so one `mach_msg` can service many ports.
- **Dead name** — what a right degrades to when its port is destroyed; a tombstone that still occupies a name.

The bug-density insight: rights are reference-counted, transferable capabilities, and the bookkeeping for transfer-on-message and destroy-on-error is subtle. Almost every classic Mach bug is a miscount somewhere in that bookkeeping.

### I.3 Messages: ipc_kmsg, descriptors, and the complex-message machinery

A Mach message is `mach_msg_header_t` + optional body + trailer:

- **msgh_bits** — encodes the right types for the remote and local ports (e.g. `MACH_MSG_TYPE_COPY_SEND`, `MAKE_SEND_ONCE`) and the all-important `MACH_MSGH_BITS_COMPLEX` flag.
- **msgh_size, msgh_remote_port, msgh_local_port, msgh_voucher_port, msgh_id.**

When COMPLEX is set, a body of descriptors follows. Each descriptor is a typed transfer:

- **Port descriptor** — moves/copies a port right named in the sender's space into the receiver's space.
- **OOL (out-of-line) descriptor** — transfers a region of memory. In the kernel this becomes a `vm_map_copy` (see Part IV); the data is copied in on send and mapped into the receiver on receive. OOL memory is a first-class heap-spray and grooming primitive because you control its size and contents and its lifetime.
- **OOL ports descriptor** — an array of port rights transferred together.

On send, `ipc_kmsg_copyin` allocates an ipc_kmsg, validates and copies the header and every descriptor, and acquires the named rights. On receive, `ipc_kmsg_copyout` reverses it into the receiver's space. Every step is a place where a right can be acquired but not released on an error path, or released twice — i.e. the exact preconditions for a UAF or double-free on an ipc_port.

Historical anchor: Ian Beer's async_wake (iOS 11) turned a Mach voucher lifetime bug (ipc_voucher over-release reachable via `mach_msg`) into a dangling port and then a full kernel compromise. The shape — a refcount mistake on an IPC object, converted into a UAF on a port, converted into a fake port, converted into kernel R/W — is the archetype you will see again and again.

### I.4 Kobject ports — the bridge from "a port" to "a kernel primitive"

Some ports don't represent a queue; they represent a kernel object. `ip_bits` carries an IKOT_* type and `ip_kobject` points at the object:

- **IKOT_TASK / IKOT_TASK_CONTROL** — a task port. A send right to the kernel's task port is tfp0 and is equivalent to arbitrary kernel memory access via `mach_vm_read`/`mach_vm_write`.
- **IKOT_IOKIT_CONNECT / IKOT_IOKIT_OBJECT** — an IOKit user-client / object port.
- **IKOT_CLOCK, IKOT_HOST, IKOT_HOST_PRIV, IKOT_VOUCHER**, etc.

The "fake port" technique. If you can place controlled bytes where the kernel will interpret them as an ipc_port (e.g. you reallocated a freed port slot with attacker data, or you point a dangling name at memory you control), you can manufacture a port with a chosen IKOT type and `ip_kobject`. The classic targets:

- Forge an IKOT_TASK port whose `ip_kobject` is a fake task whose map/pmap you control → arbitrary R/W.
- Forge an IKOT_CLOCK and abuse `clock_sleep_trap` semantics, or use `pid_for_task`/`mach_port_kobject` as a read oracle against `ip_kobject`.

Apple has spent years making this harder: `ip_kobject` is now itself PAC-signed in places, `zone_require` validates that an alleged port actually lives in the ipc_ports zone, and `convert_port_to_task`/`convert_port_to_map` gained hardening (and tfp0 was effectively removed for third-party use). The technique still drives modern exploitation; it just requires defeating those checks rather than naively dropping a forged struct in place.

---

## Part II — MIG: where serialization meets ownership bugs

MIG (Mach Interface Generator) compiles `.defs` interface files into server-side demux + dispatch glue and client stubs. Most reachable kernel "API" you'll audit on the Mach side is MIG-generated.

### II.1 What MIG generates and how dispatch works

- A subsystem is a numbered routine table. The demultiplexer (`mach_msg_server`-style) reads `msgh_id`, indexes the table, and calls the generated `_X<routine>` wrapper.
- `_X<routine>` deserializes scalar args from the message body, validates the NDR record (the type/endianness descriptor) and each `msgh_descriptor`, then calls the hand-written kernel routine, then serializes the reply (reply `msgh_id` = request id + 100).

### II.2 The ownership-transfer footgun (the canonical MIG bug)

MIG's resource-cleanup convention is the thing to internalize:

> If a routine that received a port right or OOL memory returns `KERN_SUCCESS`, MIG assumes the routine consumed/took ownership of those resources and does not free them. If the routine returns an error, MIG assumes the routine did not consume them and frees/deallocates them itself.

The bug patterns fall straight out of that contract:

- **Consume-then-fail**: the routine stores or releases the passed-in port, then returns an error. MIG, seeing the error, releases it again → double free / UAF on an ipc_port — the most directly weaponizable outcome possible.
- **Succeed-without-consume**: the routine returns success but never took ownership → leak (over-retain), occasionally chainable.
- **Partial consume on multi-resource routines**: consumes one descriptor, fails before another, returns error → mismatched frees.

When auditing any MIG-dispatched routine, your first pass is mechanical: enumerate every port/OOL input, then trace every return path and ask "does the consumed/not-consumed state match the success/error code on this exact path?" The bugs are almost always on a rare error branch three levels down.

---

## Part III — IOKit: the largest attack surface

IOKit is C++ in the kernel, driver families exposing methods to userspace. It is enormous and unevenly audited, which makes it the most productive surface by raw bug count.

### III.1 The object model: OSObject / OSMetaClass

- **OSObject** — base class; reference-counted (retain/release, last release frees).
- **OSMetaClass** — per-class runtime metadata: class name (as a string), instance size, superclass link, and an allocator. Registered at kext load. This metadata is what makes `OSDynamicCast` work — it walks the superclass chain to validate a downcast at runtime.

Type confusion is the dominant IOKit memory-safety class precisely here: anywhere a `OSObject *` is downcast without `OSDynamicCast` (a raw C++ cast, or a missing check), an attacker who can substitute an object of a different class gets a type confusion — and because OSMetaClass registers the class name string, you can also recover the entire object graph for free during reversing (see Part XI).

### III.2 The user-client call path — audit this cold

Userspace: `IOServiceOpen` → `IOConnectCallMethod(conn, selector, scalarIn[], scalarInCnt, structIn, structInSize, scalarOut[], &scalarOutCnt, structOut, &structOutSize)`.

Kernel: the connection is an IOUserClient subclass. Dispatch arrives at `externalMethod(selector, IOExternalMethodArguments *args, ...)`. Two dispatch styles:

- **Modern**: an `IOExternalMethodDispatch` table indexed by selector, each entry declaring the expected `checkScalarInputCount`, `checkStructureInputSize`, `checkScalarOutputCount`, `checkStructureOutputSize`. The framework is supposed to validate counts/sizes against the table before calling your function.
- **Legacy**: `getTargetAndMethodForIndex` / `getExternalMethodForIndex` returning a method pointer.

`IOExternalMethodArguments` carries `scalarInput`/`scalarInputCount`, `structureInput`/`structureInputSize`, `scalarOutput`, `structureOutput`, `structureOutputDescriptor`, and the `asyncReference` array.

### III.3 The IOKit bug clusters

- **Selector OOB** — the selector index isn't bounds-checked against the dispatch table size (or a subclass overrides `externalMethod` and forgets the check) → OOB read of a function pointer / dispatch entry. The textbook first thing to check on any user client.
- **Count/size confusion** — a method declares it takes N scalars or an S-byte struct but the override reads beyond what was validated, or the override is reached on a path that skips the dispatch-table validation. Mismatch between declared and consumed shape.
- **Attacker-controlled structureInputSize** used directly as an allocation size or copyin length → integer overflow into kalloc, or OOB copy.
- **Object lifetime across calls** — method A caches a pointer (an IOMemoryDescriptor, a mapped buffer, a retained object); method B frees it; method A (or clientClose) dereferences the stale pointer → UAF. Async methods widen the race surface.
- **IOMemoryDescriptor / IOMemoryMap misuse** — prepare/complete imbalance, wiring bugs, double-prepare, mapping memory the client shouldn't reach.

### III.4 IOSurface — your favorite grooming and info-leak primitive

`IOSurfaceRootUserClient` deserves its own section because it is the most-used utility object in iOS kernel exploitation:

The property dictionary (`set_value` / `get_value` / `delete_value`) lets you store and retrieve arbitrary OSData/OSArray blobs of controlled size and content, persisted in kernel kalloc zones. That makes IOSurface simultaneously:

- a heap spray that lands controlled bytes in a chosen zone (pick the blob size to target a zone),
- an info-leak read-back primitive (write structured data, corrupt an adjacent length/pointer, read it back to leak kernel memory),
- a reallocation target to fill a freed slot with controlled contents.

Historic use-count and property-handling bugs in IOSurface itself have been direct exploitation entry points. When you read "the exploit sprays IOSurface properties to groom the heap," this is the machinery.

---

## Part IV — The VM subsystem and the rise of physical-UAF

Lower bug volume than IOKit, but VM bugs are devastating because they hand you address-space control directly, and the modern data-only exploitation frontier lives here.

### IV.1 The data model

- **vm_map** — a task's address space; an ordered set of vm_map_entry.
- **vm_map_entry** — one mapped region: address range, protection, and a reference to a backing object.
- **vm_object** — the backing store (anonymous, file-backed, etc.); owns vm_pages.
- **pmap** — the hardware page-table abstraction (the actual translation tables). On modern devices the pmap is guarded by PPL/SPTM (Part VIII), which is why kernel R/W alone no longer grants you the ability to map executable pages.

### IV.2 vm_map_copy — a primitive in its own right

`vm_map_copy_t` is the kernel's representation of memory in transit through copyio (and through OOL Mach descriptors). `copyin`/`vm_map_copyin` produces one; `copyout`/`vm_map_copyout` consumes it. It has recurred as an exploitation primitive for two decades because:

- it's an attacker-sized, attacker-filled kernel buffer with a controllable lifetime, and
- confusions between the inline (KERNEL_BUFFER) and entry-list representations have repeatedly produced powerful overwrites.

### IV.3 COW and memory-entry bugs

Copy-on-write correctness is subtle and has produced multiple high-impact iOS bugs where a region that should have been privately copied stayed shared, letting a writer modify pages another security domain relied on (the family of "unexpected CoW behavior" bugs). `mach_make_memory_entry` and named-entry handling are the adjacent surface.

### IV.4 Physical use-after-free (PUAF) — the post-PAC workhorse

This is the most important shift in modern iOS exploitation and worth understanding precisely.

A PUAF is a VM bug that leaves a physical page mapped into your user address space after the kernel has freed and recycled it — a dangling PTE. The kernel then reallocates that physical page for some kernel object, and now you have a userspace virtual mapping that aliases live kernel memory. You read and write kernel state through ordinary user loads/stores. Crucially:

- It never corrupts a pointer, so PAC is irrelevant to the core step.
- It is data-only, so KTRR/control-flow defenses don't apply to obtaining R/W.

The public reference body of work is the kfd ("kernel file descriptor") project, which packages several PUAF primitives:

- PhysPuppet (CVE-2023-23536),
- Smith (CVE-2023-32434 — a vm_object/vm_map_copy-class issue),
- Landa.

The generic recipe: trigger the VM bug to obtain dangling physical pages → spray a kernel object you can also influence/observe so it lands on a dangling page → read/write that object's fields directly (commonly building a self-referential kread/kwrite by aliasing something like a fileproc, a kqueue, a pipe buffer, or another vm_map_copy). This is the template most modern public chains follow because it sidesteps the entire pointer-integrity mitigation stack to get R/W — leaving only PPL/SPTM (and now MIE) between you and your objective.

---

## Part V — The kernel heap: zalloc, kalloc_type, and grooming

Heap grooming is the single most important practical skill in the discipline, and it is almost entirely understanding allocator behavior rather than trickery.

### V.1 Zones

- **zone_t** — each zone serves fixed-size elements. General allocations route by size into kalloc.16/32/48/.../ zones; many structs (ports, tasks, etc.) get dedicated zones.
- **Per-CPU caches** (the magazine/depot layer) sit in front of the zone for speed; they affect allocation order and therefore grooming determinism.
- **Freelist** — free elements chain through an embedded "next" pointer.

### V.2 The hardening you must model (because each one breaks a classic technique)

- **Freelist pointer protection** — the embedded next pointer is obfuscated (XORed with a per-boot secret cookie, and typically with the element's own address) so you cannot forge a freelist link without leaking the cookie. Kills naive freelist poisoning.
- **Element poisoning** — freed elements are stamped with a poison pattern; later use of poisoned contents can be detected. Pushes you toward immediate reallocation.
- **zone_require** — validates that a pointer actually belongs to the zone the code expects (e.g. "this had better be a real ipc_port"). Kills "drop a fake object that lives in the wrong zone."
- **Sequestering** — a virtual-address range, once owned by a zone, is never handed to a different zone. A freed slot can therefore only be reallocated by the same zone, which kills cross-zone type confusion via VA reuse — the old "free object A, reallocate the slot with object B of a different type" trick.
- **kalloc_type** — type-segregated allocation. Allocations are bucketed by a type signature describing which offsets are pointers vs data, so a freed object of type A can only be replaced by an object whose pointer/data layout is compatible. This is the big one: it removes a vast swath of type-confusion-via-reallocation by construction. (xzone/libpas is the userspace analog; both are now load-bearing parts of MIE — Part IX.)
- **KHEAP_DATA_BUFFERS** — pure-data allocations are segregated from the pointer-bearing default heap, so attacker-controlled data sprays can't be reallocated on top of pointer-bearing objects.

### V.3 Grooming methodology

1. **Pick a spray primitive that lands in the target zone.** Each primitive fills a different zone: OOL Mach memory and ipc_kmsg (IPC zones), IOSurface property OSData (data zones), user-client structureInput (sized kalloc), pipe buffers (clean, controllable data), vm_map_copy (sized buffers). Choose by matching element size to the victim object's zone.
2. **Defragment / shape.** Mass-allocate to fill partially-used pages, then free in a pattern that creates a predictable hole adjacent to (or coincident with) where the victim will land.
3. **Place the victim, free it, win the slot.** Free the vulnerable object and immediately reallocate its slot with a spray of controlled contents (respecting kalloc_type compatibility).
4. **Maximize determinism.** Fresh boot or VM snapshot restore between attempts removes residual heap state — the difference between a 30%-reliable race and a deterministic primitive. (This is why snapshot-capable virtualization is such a force multiplier for both fuzzing and exploit bring-up.)

---

## Part VI — arm64e execution model and the permission lattice

You cannot reason about the mitigations without the privilege model they live in.

- **Exception levels**: EL0 (userspace), EL1 (kernel), EL2 (hypervisor — Apple uses it selectively), EL3 (not used the way generic ARM does; Apple's secure world is the SEP + SecureROM).
- **GXF (Guarded Execution Feature)**: a sub-domain within EL1 entered by GENTER and exited by GEXIT. This is how PPL/SPTM run at the same exception level as the kernel yet remain protected from it.
- **SPRR / APRR (Shadow/Apple Permission Remap Registers)**: remap page permissions per domain so that, e.g., page-table pages and the `__PPLDATA`/`__PPLTEXT` regions are writable/executable only inside the guarded domain. This is the mechanism that makes "the monitor's memory is untouchable by the kernel" true in hardware.
- **TTBR0_EL1 / TTBR1_EL1**: user vs kernel translation-table base registers. WXN enforces write-xor-execute.

Holding this model lets you state precisely what a given primitive can and cannot reach — which is the whole game once you have kernel R/W.

---

## Part VII — Pointer Authentication (PAC), in depth

PAC is the mitigation that ended naive control-flow hijacking on arm64e and reshaped exploitation toward data-only techniques.

### VII.1 Mechanics

- **Keys** (in EL1+ system registers, not readable from EL0): APIAKey/APIBKey for instruction pointers, APDAKey/APDBKey for data pointers, APGAKey for the generic MAC (PACGA).
- A signed pointer carries a PAC in the unused high bits of the 64-bit value (the non-address bits left over given the VA size / top-byte-ignore). Auth recomputes the MAC; on mismatch the pointer is poisoned so the next use faults.
- Instructions: PACIA/PACIB (sign code ptr), AUTIA/AUTIB (auth), PACDA/PACDB + AUTDA/AUTDB (data), PACIZA (sign, zero context), PACGA (compute a MAC into a register), combined-branch BLRAA/BLRAB/BRAA/BRAB, return RETAA/RETAB, and load-and-auth LDRAA/LDRAB.

### VII.2 The thing that makes it strong: diversified context

The MAC mixes in a modifier (context/salt). The kernel doesn't sign with a constant — it diversifies:

- A vtable/function pointer in a struct is signed with a modifier derived from its storage address combined with a per-type/per-field discriminator (a 16-bit constant, effectively a hash of the type+field name, expressed via the `__ptrauth(key, address_discrimination, discriminator)` qualifier).
- Consequence: a validly signed pointer is only valid at the exact slot it was signed for. You cannot lift a signed vtable pointer out of object A and drop it into object B — the address component of the context differs, so auth fails.
- Return addresses are signed with an SP-derived context (PACIBSP … RETAB), so overwriting a saved return address fails auth → classic stack ROP setup is dead.

### VII.3 How research approaches PAC (all published, conceptual)

- **Signing oracles / gadgets**: find kernel code that will sign an attacker-influenced value with a useful key+context, yielding a forged-but-valid pointer. Apple's aggressive diversification makes useful gadgets scarce.
- **Reuse of validly-signed pointers within the same context**: if two slots share a signing context, a pointer signed for one is valid for the other — so finding context collisions is a research goal.
- **A/B-key or context confusion**: sign in one domain, get the value used where a different key/context is expected — only works where they actually coincide.
- **Speculative brute force ("PACMAN"-style)**: a hardware-side idea that probes PAC validity under speculation without taking the architectural fault that would otherwise kill the process; a research-grade attack on the primitive itself, not a turnkey method.
- **The dominant practical answer — don't fight PAC at all**: use data-only techniques (PUAF for R/W; manipulate non-pointer kernel state; build fake objects whose function pointers are simply never invoked). This is why PUAF-based chains became the norm: they reach arbitrary R/W without ever needing to forge a signed pointer.

---

## Part VIII — KTRR / CTRR / KIP and PPL / SPTM / TXM

Two separate defenses people conflate: one makes kernel code immutable; the other makes page tables and code-signing trust untouchable even by a compromised kernel.

### VIII.1 KTRR / CTRR / KIP — immutable kernel text

The AMCC (Apple memory cache/controller) exposes lockdown registers programmed once at boot that define a physical range (kernel text + read-only data) the memory controller will refuse all writes to, hardware-enforced and irreversible until reset. KTRR (Kernel Text Read-only Region) was the original single-region form; CTRR (Config Text Read-only Region) is the newer per-core successor; KIP (Kernel Integrity Protection) is the umbrella, with the MMU additionally barred from creating writable or out-of-region executable mappings of kernel memory. Net effect: no inline kernel-code patching, no `__const` rewriting — control flow must go through ROP/JOP or, preferably, data-only manipulation.

### VIII.2 PPL — Page Protection Layer

PPL is a small monitor running at EL1 but inside the GXF-guarded domain. Via SPRR/APRR remapping, only PPL code can write the page tables and the `__PPLDATA` region, and PPL owns the code-signing trust caches. The security claim is strong and specific: even with full arbitrary kernel read/write, you cannot (a) modify page tables to map new executable pages, or (b) inject trust-cache entries to run unsigned code — without first defeating PPL itself, which is a separate objective requiring a bug in a PPL routine or a logic flaw in its interface. This is the architectural reason "kernel R/W ≠ code execution ≠ persistence" on modern iOS.

### VIII.3 SPTM + TXM — the successor (A15 / M-series and later)

On newer silicon PPL is superseded by a more privileged, finer split:

- **SPTM (Secure Page Table Monitor)** — exclusively manages page tables (and, on MIE devices, the MTE tag storage backing). The kernel can only request page-table changes; SPTM validates and applies them. It runs more privileged than the kernel.
- **TXM (Trusted Execution Monitor)** — handles policy: code-signing decisions and trust state, moved out of the kernel's reach.

The threat model is explicit: these are designed to protect page tables for both user and kernel mappings even against an attacker who already has kernel write and can bypass control-flow protections. For the researcher, this means the objective ladder now has a hard rung after kernel R/W: reaching unsigned code execution or persistence is its own research problem against SPTM/TXM.

---

## Part IX — MIE / EMTE: the 2025 inflection point

Apple's Memory Integrity Enforcement (MIE) shipped with the A19 / A19 Pro (iPhone 17 / iPhone Air) and M5-class silicon, and it is the most consequential change to iOS exploitation economics in years. Per Apple's security engineering write-up, it is built on three interlocking pillars, and you must reason about all three together.

### IX.1 The three pillars

1. **Secure typed allocators** — kalloc_type in the kernel; xzone malloc / libpas in userspace. Type-aware segregation (Part V) is the software half: it ensures a freed allocation can't be replaced by an arbitrarily-shaped attacker object, which removes a large fraction of type-confusion-via-reallocation before tagging even enters the picture.
2. **EMTE (Enhanced Memory Tagging Extension) in synchronous mode** — ARM MTE, hardened. Every allocation gets a 4-bit tag at 16-byte granule; pointers carry the tag in the top byte (top-byte-ignore). On each access the hardware checks pointer-tag vs memory-tag:
   - Adjacent allocations get different tags, so a linear out-of-bounds write into a neighbor is a tag mismatch → synchronous fault (immediate, no async window an attacker could race).
   - Freed memory is retagged on reallocation, so a stale (use-after-free) pointer carries the old tag → mismatch → fault.
   - EMTE goes beyond baseline MTE in ways that matter to attackers: synchronous-only (the asynchronous/asymmetric modes that left exploitable windows aren't used for the defense), and accessing non-tagged memory from a tagged region requires knowing the region's tag — closing the "overflow from tagged into untagged to escape the check" escape.
3. **Tag Confidentiality Enforcement** — defends the secrecy of the tags themselves against side channels and speculation, explicitly including TikTag-class speculative attacks (the 2024 SNU/Samsung result that leaked MTE tags via speculative side channels at high success rate). The SPTM protects the tag storage and the allocator backing store; kernel accesses made on behalf of userspace are subject to the same tag checks as userspace itself.

### IX.2 What MIE kills, and — more usefully — what survives it

MIE attacks the bread-and-butter steps: linear heap overflows and use-after-free both fault synchronously and early. Apple's own evaluation against real mercenary-spyware chains found the steps it removes couldn't be restored by swapping in fresh bugs.

The residue — i.e. where research goes next — is the set of bug classes MIE does not inherently stop:

- **Intra-allocation overflows** — corruption that stays within a single allocation's own bounds (one field over another field of the same object) never crosses a tag boundary. Rare, but they survive.
- **Type confusion within the same type bucket / same tag** — if the confused objects are allocator-compatible and share a tag, no mismatch occurs.
- **Race windows around retag** — the moment between free and retag-on-reallocation is a target for racing threads.
- **Non-memory-safety logic bugs** — confused-deputy, privilege/entitlement logic, signature/parsing logic, anything that achieves the goal without an illegal memory access. These are entirely untouched.

The strategic read: on MIE hardware, the value of flat memory-corruption bugs collapses and the value of logic bugs, allocator-compatible type confusions, races, and side channels rises sharply. Older (pre-A19) hardware remains a softer target where the classic ladders still apply, which shapes target selection.

---

## Part X — Engineering the kernel R/W primitive

Two ladders dominate, split by era and hardware. Both end at bug-agnostic arbitrary kernel read/write, after which you discard the original bug.

### X.1 The classic IPC ladder (pre-hardening, still instructive)

bug → controlled UAF/OOB on or near an ipc_port → reallocate the freed port slot with controlled bytes (or corrupt an adjacent port) → forge a send right to a fake kobject → forge an IKOT_TASK port whose ip_kobject is a task with an attacker-controlled map/pmap → that is tfp0 → mach_vm_read/mach_vm_write over all of kernel memory.

Apple's countermeasures (zone_require on ports, PAC-signed ip_kobject, convert_port_to_task hardening, removal of third-party tfp0) mean each rung now needs work, but the shape is the canonical teaching example and still underlies many chains on older silicon.

### X.2 The modern data-only ladder (PAC/KTRR-resilient)

bug → PUAF (dangling PTE on a recycled physical page, Part IV.4) → spray a kernel object you can also observe through the dangling user mapping → read/write its fields directly → bootstrap a clean kread/kwrite by aliasing a convenient object (a vm_map_copy, a pipe buffer, a fileproc/kqueue, etc.) → arbitrary R/W with no pointer ever forged and no kernel code ever executed. kfd is the public reference. This is the ladder that matters against PAC + KTRR; what remains above it is PPL/SPTM (for code exec / persistence) and, on the newest hardware, MIE (which attacks the very first memory-corruption rung).

### X.3 Reliability and cleanup as correctness

A research-grade primitive is deterministic (snapshot-validated, race-free or race-won-reliably) and self-repairing: restore the refcounts and freelists it disturbed and fix the object it smashed, so the system survives long after the exploit runs. Cleanup is not polish — an exploit that panics ten seconds later has not actually achieved a stable primitive.

---

## Part XI — Tooling: building the lab and owning the binary

### XI.1 The kernelcache pipeline

- **Acquire & unwrap**: pull from an IPSW; handle img4 and lzfse/lzss. Tools: ipsw (blacktop), img4tool, joker.
- **Split**: carve individual prelinked kexts via the `__PRELINK_INFO`/kext metadata so you analyze one family in isolation.
- **Load** with arm64e awareness in IDA / Ghidra / Binary Ninja so the PAC signing context on calls is visible and vtables resolve.

### XI.2 Symbol recovery (you can name most of a stripped kernelcache)

- Cross-reference open-source XNU to name core functions.
- Mine panic strings and `__assert` paths — they embed function names and source paths; free symbolication.
- Walk OSMetaClass registrations — every OSObject subclass registers its class name string at init; iterate them to name the IOKit object graph and reconstruct vtables/RTTI.
- Diff against a previously-symbolicated build (BinDiff / Diaphora / a structural matcher) to port names forward across versions.

### XI.3 Offset-finding and patchfinders

- **XPF / generic patchfinders** — libraries that locate kernel offsets generically across versions by matching instruction patterns rather than hardcoding, so your tooling survives the next build.
- Binary Ninja / IDA scripts to extract proc/task structure offsets, dispatch tables, and selector arrays programmatically.

### XI.4 Runtime debugging

- **KDK + lldb over KDP** — set a breakpoint in a MIG handler or externalMethod and inspect the live message/args. Ground truth beats inference every time.
- **KTRW** — Ian Beer's own kernel-debugging approach, repurposing the on-chip CoreSight debug interface on checkm8-class devices to get a real kernel debugger where Apple intended none.
- **pongoOS / checkra1n / palera1n** — a controlled pre-boot/early environment on checkm8 silicon (A7–A11), the most stable place to do reproducible research.
- **Frida** for runtime hooking when you have a debuggable context.
- **Virtualized devices with snapshot/restore** — throughput, deterministic heap state, and crash reproduction; restore-to-clean between iterations is the single biggest reliability multiplier for both fuzzing and bring-up.

---

## Part XII — Fuzzing XNU with intent

### XII.1 Make it structure-aware

A dumb byte mutator dies at the first MIG type check or dispatch-table size check. Model the input grammar — the Mach message descriptor layout, the user-client scalarInput/structureInput shapes, the OSUnserializeXML dictionary format — and mutate within valid structure so you reach the interesting handler code.

### XII.2 Coverage and the harness

- syzkaller has XNU support with syscall + Mach-trap + IOKit descriptions; extend the descriptions to cover the user clients you care about.
- Coverage feedback (KCOV-style on a controllable kernel, or a coverage shim under virtualization) is what turns a fuzzer from a random generator into a directed search toward unexplored handlers.
- Split workflows by strength: a fast user-space re-host (Unicorn + AFL++ around an extracted self-contained parser, e.g. a serializer) for raw throughput to surface candidates; the faithful full kernel (device or virtualized) for crash reproduction and for bugs that depend on real heap/IPC state.

### XII.3 Stateful and snapshot fuzzing

Many of the best kernel bugs are sequences: call A, call B, free, call C. Sequence-based fuzzing that mutates the call sequence finds lifetime bugs that single-call fuzzing never will. Snapshot-restore between sequences gives a clean heap each iteration so a crash means your sequence, not residue — which also makes double-fetch / TOCTOU races deterministically hammerable.

### XII.4 Triage

Bucket crashes by faulting-PC + backtrace signature so you don't re-investigate one bug forty times; auto-minimize the triggering sequence; and translate each survivor into a primitive statement ("controlled UAF on a 96-byte object I can reallocate on demand"), not a panic string.

---

## Part XIII — The rest of the reachable surface

Beyond Mach/IOKit/VM, surfaces worth owning:

- **BSD syscalls** — the sysent table, socket option handlers (setsockopt/getsockopt are historically productive), kqueue/kevent (knote objects are excellent reallocation targets and have produced multiple UAFs), NECP, posix_spawn attributes, dyld interfaces.
- **pipe buffers** — clean, attacker-controlled data allocations; a favorite spray and a favorite kread/kwrite aliasing target.
- **OSUnserializeXML / property deserialization** — turning attacker bytes into a kernel OSObject graph; a perennial gift.
- **MACF / kauth** — the policy hooks themselves, and confused-deputy logic around them.

### XIII.1 Sandbox, entitlements, code signing — the surface scoping layer

- **Sandbox.kext** compiles profiles to bytecode (operation nodes + a filter tree). Reverse-engineering "what can the WebContent (or any) sandbox actually reach" scopes every other audit — there is no point in a beautiful user-client bug your target context can't open.
- **AMFI / amfid / trust caches** — CDHash-based code-signing enforcement; the dynamic trust cache is guarded by PPL/TXM, which is why running unsigned code needs a PPL/TXM bypass on top of kernel R/W. This is the concrete link between "I have a kernel" and "I can persist / run my own code," and on modern hardware it's a wall, not a step.

---

## Part XIV — Variant analysis and disclosure

### XIV.1 Variant analysis is the highest-leverage activity

A bug is rarely alone. The moment you understand a root cause, codify the antipattern and scan the whole kernelcache for it — every kext, every similar routine. Techniques: structural/semantic matching (BinDiff / Diaphora), targeted disassembler scripts (Binary Ninja / Ghidra queries) for the specific shape (e.g. "every MIG routine that releases a port on a non-success path," "every externalMethod override missing a selector bound check," "every structureInputSize used as a copyin length without a ceiling"). Project Zero's most durable output is frequently the variant sweep that turns one report into a class-wide fix.

### XIV.2 Disclose so the defender wins

The entire justification for doing this in the open is that the defender benefits. Report to the vendor with the root cause and the variant analysis (the variants are often more valuable than the original bug), give them time to fix under a coordinated timeline, and publish details after the fix lands. The methodology is worth writing down precisely because it makes the platform harder to attack.
