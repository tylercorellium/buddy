---
name: General Investigation
keywords: []
---

No specific methodology matched. Apply general best practices.

## Recommended approach

1. Start with cheap, read-only tools to orient yourself: `get_instance_info`, `get_console_log`, `list_apps`.
2. Decompose the objective into independent sub-tasks and spawn agents in parallel.
3. Use `frida_ps` to enumerate running processes before attaching.
4. Prefer `frida_attach` + `write_frida_script` for dynamic analysis over UI interaction.
5. Use `device_screenshot` only when you need to confirm or interact with a visual state.
6. Save long-form output (scripts, reports, dumps) with `create_artifact`.
7. After gathering initial findings, spawn targeted follow-up agents for any gaps.

## Tool selection heuristics

- Binary / dynamic analysis → `frida_ps`, `frida_attach`, `write_frida_script`, `read_file`
- Crypto / key material → `read_file`, `write_frida_script` (API hooks), `get_console_log`
- Network traffic → `write_frida_script` (socket hooks), `read_file` (manifests/plists)
- UI / visual state → `device_screenshot`, `device_tap`, `device_swipe`, `list_apps`
- System state → `get_instance_info`, `get_console_log`, `get_system_prop`
