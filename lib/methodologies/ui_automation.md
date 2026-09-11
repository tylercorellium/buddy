---
key: ui-automation
name: UI Automation & Exploration
version: 1
keywords: [ui, screen, tap, swipe, button, click, navigate, login, flow, gesture, screenshot, interface, view, accessibility, automation, walkthrough, interact, launch]
supportedOutcomes: [orientation, reachability, crash_reproducer]
requiredInputs: []
stageTemplate: [{"key":"observe","purpose":"Capture and identify the current UI state","maxImpact":"none"},{"key":"navigate","purpose":"Perform a bounded evidence-producing interaction flow","maxImpact":"medium"},{"key":"review","purpose":"Correlate screens logs and outcomes","maxImpact":"none"}]
qualityRules: [capture current screen evidence before coordinate interactions, require explicit bounded flow steps, do not treat visual similarity alone as functional validation]
toolPolicyHints: [resolve bundle identity before launch, use exclusive device access for input, collect console evidence after potentially faulting interactions]
---

Ground every proposed coordinate interaction in a current screenshot. Never plan blind taps or swipes.

## Planning-only sequence

1. Capture the current screen and identify visible controls, state, and error conditions.
2. Resolve the intended application identity before proposing launch or navigation.
3. Define a bounded flow with a screenshot before each coordinate-dependent interaction.
4. Declare exclusive device access for UI input and include explicit stop conditions for unexpected state, freezes, or destructive dialogs.
5. Correlate resulting screen state with console or structured evidence where the requested outcome requires more than visual confirmation.

Do not execute tools or claim observations during planning. Ask for missing application identity, expected flow, credentials handling boundaries, or success evidence before making the graph executable.
