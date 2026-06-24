---
name: UI Automation & Exploration
keywords: [ui, screen, tap, swipe, button, click, navigate, login, flow, gesture, screenshot, interface, view, activity, viewcontroller, accessibility, automation, walkthrough, demo, interact, open, launch]
---

Always capture a screenshot first to ground coordinates — never tap blind.

## Recommended agent decomposition

1. **screen-observer** — `device_screenshot` (scale=2) to capture current state. Report: what is on screen, visible UI elements, any error states.
2. **app-launcher** — `list_apps` to confirm bundle ID, then `app_action` with action=run. Follow with another `device_screenshot` to confirm launch. Report: launch success, initial screen state.
3. **flow-navigator** — `device_screenshot` before each interaction, then `device_tap` / `device_swipe` / `device_press_button` / `device_type_text` to advance the flow. Report: each step taken and resulting screen state.
4. **crash-watcher** — `get_console_log` after each significant interaction to detect crashes or assertion failures. Report: any anomalies.

## Tool priorities

- Always call `device_screenshot` before any `device_tap` or `device_swipe` — coordinates must be calculated from the current screen.
- `device_tap` and `device_swipe` require NATIVE pixel coordinates — multiply image pixel coords by the scale factor reported in the screenshot.
- `list_apps` once at the start to resolve bundle IDs; don't repeat.
- `get_console_log` is cheap — call it after flows that might crash.
- Avoid Frida tools unless instrumenting a specific UI-triggered code path.

## Key questions to answer

- Does the app launch cleanly and reach the expected initial screen?
- Are there input validation issues (crash on long input, special characters)?
- Does the UI flow match expected behavior end-to-end?
- Are there UI-triggered crashes or freezes?
