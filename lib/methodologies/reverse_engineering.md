---
name: Reverse Engineering & Fuzzing
keywords: [fuzzing, harness, fuzz, afl, libfuzzer, binary, disassembly, disassemble, reverse, elf, macho, dylib, so, stripped, symbols, decompile, decompiler, objdump, arm64, x86, syscall, function, hook, trace, instrument]
---

Prioritise understanding binary structure before attempting any dynamic analysis.

## Recommended agent decomposition

1. **binary-inspector** — `read_file` the target binary path, `frida_ps` to confirm the process is live. Report: file size, magic bytes, architecture, linked libraries if readable.
2. **symbol-tracer** — `frida_attach` to the target process, `write_frida_script` with an `Interceptor.attach` hook on the function(s) of interest. Report: observed argument types, return values, call frequency.
3. **crash-log-reviewer** — `get_console_log` to capture any panics or assertion failures. Report: faulting address, register state, backtrace if present.
4. **harness-writer** — using findings from agents 1–3, `write_frida_script` (or `create_artifact` for a standalone C harness) that reproduces the target call with mutated inputs. Report: script path and how to trigger it.

## Tool priorities

- Prefer `frida_ps` → `frida_attach` → `write_frida_script` over screenshot-based inspection.
- Use `read_file` for binaries at known paths (e.g. `/usr/lib/`, `/data/app/`).
- `get_console_log` is cheap — call it after any crash-inducing action.
- Avoid `device_screenshot` unless you need to confirm a UI crash state.
- Save large disassembly or harness code with `create_artifact` instead of pasting into chat.

## Key questions to answer

- What is the attack surface? (exported symbols, IPC endpoints, file parsers)
- Are there existing crash logs or sanitizer output?
- Which input paths reach the target function?
