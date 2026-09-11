// Execute one persisted campaign task. Dependency/resource scheduling belongs to
// Scheduler; this module enforces the task's tool grant and returns one structured
// result suitable for durable storage.

import { runTurn } from "./anthropic.mjs";
import { normalizeRunEvidenceList } from "./campaignControls.mjs";
import { SCREEN_GUIDANCE, KERNEL_RE_GUIDANCE, KERNEL_VR_GUIDANCE } from "./persona.mjs";

const DEFAULT_MAX_ROUNDS = 20;
const DEFAULT_MAX_CONCURRENT_CALLS = 6;
const MAX_SUMMARY_CHARS = 12_000;
const MAX_FINDINGS = 100;
const MAX_FINDING_CHARS = 2_000;
const MAX_ARTIFACTS = 50;
const MAX_ARTIFACT_CHARS = 2_000;
const MAX_CONTEXT_ITEMS = 30;
const MAX_CONTEXT_CHARS = 12_000;
const FINDING_TYPES = new Set(["observation", "inference", "hypothesis", "assumption"]);
const FINDING_STATUSES = new Set(["supported", "contested", "refuted", "unverified"]);
const FINDING_SCOPES = new Set(["real_target", "synthetic_scenario", "unspecified"]);
const EVIDENCE_TYPES = new Set(["campaign_input", "answer", "device_snapshot", "artifact", "task_result", "external_source", "legacy_unknown"]);
const CONFIDENCE_LEVELS = new Set(["low", "medium", "high"]);
const TASK_OUTCOMES = new Set(["satisfied", "inconclusive", "blocked", "failed"]);
const CHECK_STATUSES = new Set(["satisfied", "not_satisfied", "not_evaluated"]);
const DISPOSITIONS = new Set(["continue", "checkpoint", "stop"]);

export const MUTATING_TASK_TOOLS = new Set([
  "app_action", "write_file", "write_frida_script", "frida_attach", "frida_kill",
  "create_hook", "device_tap", "device_swipe", "device_press_button", "device_type_text",
  "kdebug_attach", "kdebug_detach", "kdebug_continue", "kdebug_step", "kdebug_interrupt",
  "kdebug_write_register", "kdebug_write_memory", "kdebug_set_breakpoint", "kdebug_remove_breakpoint",
  "kdebug_monitor",
]);

export const FOREGROUND_EXCLUSIVE_TASK_TOOLS = new Set([
  "app_action", "device_tap", "device_swipe", "device_press_button", "device_type_text",
  "kdebug_attach", "kdebug_detach", "kdebug_status", "kdebug_read_registers", "kdebug_write_register",
  "kdebug_read_memory", "kdebug_write_memory", "kdebug_continue", "kdebug_step", "kdebug_interrupt",
  "kdebug_set_breakpoint", "kdebug_remove_breakpoint", "kdebug_monitor",
]);

export function taskNeedsExclusiveDevice(toolNames = []) {
  return toolNames.some((name) => FOREGROUND_EXCLUSIVE_TASK_TOOLS.has(name));
}

class Semaphore {
  constructor(max) {
    this.max = max;
    this.count = 0;
    this.queue = [];
  }

  acquire() {
    if (this.count < this.max) {
      this.count++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.queue.push(resolve));
  }

  release() {
    this.count--;
    const next = this.queue.shift();
    if (next) {
      this.count++;
      next();
    }
  }
}

function limitText(value, max) {
  const output = typeof value === "string" ? value.trim() : "";
  return output.length > max ? `${output.slice(0, max)}…` : output;
}

function limitStrings(values, maxItems, maxChars) {
  return (Array.isArray(values) ? values : [])
    .filter((value) => typeof value === "string" && value.trim())
    .slice(0, maxItems)
    .map((value) => limitText(value, maxChars));
}

function addUsage(total, usage) {
  if (!usage) return;
  total.input += usage.input_tokens || usage.input || 0;
  total.output += usage.output_tokens || usage.output || 0;
  total.cacheRead += usage.cache_read_input_tokens || usage.cacheRead || 0;
  total.cacheCreate += usage.cache_creation_input_tokens || usage.cacheCreate || 0;
  total.total = total.input + total.output + total.cacheRead + total.cacheCreate;
}

function extractAssistantText(history) {
  const assistant = [...history].reverse().find((message) => message.role === "assistant");
  const content = assistant?.content;
  if (typeof content === "string") return content.trim();
  return (Array.isArray(content) ? content : [])
    .filter((block) => block?.type === "text")
    .map((block) => block.text || "")
    .join("\n")
    .trim();
}

function normalizeArtifacts(values) {
  if (!Array.isArray(values)) return [];
  return values.slice(0, MAX_ARTIFACTS).flatMap((value) => {
    if (typeof value === "string" && value.trim()) return [limitText(value, MAX_ARTIFACT_CHARS)];
    if (!value || typeof value !== "object") return [];
    const output = {};
    for (const key of ["id", "type", "label", "url", "path"]) {
      if (typeof value[key] === "string" && value[key].trim()) {
        output[key] = limitText(value[key], MAX_ARTIFACT_CHARS);
      }
    }
    return Object.keys(output).length ? [output] : [];
  });
}

function normalizeEvidenceRef(value, index, findingIndex) {
  if (typeof value === "string") {
    const reference = limitText(value, 256);
    const separator = reference.indexOf(":");
    const rawType = separator > 0 ? reference.slice(0, separator) : "";
    const type = rawType === "task-result" ? "task_result" : rawType;
    const id = separator > 0 ? reference.slice(separator + 1).trim() : "";
    if (!EVIDENCE_TYPES.has(type) || !id) throw new Error(`findings[${findingIndex}].evidence[${index}] is invalid`);
    return { type, id };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`findings[${findingIndex}].evidence[${index}] is invalid`);
  const type = value.type;
  const id = limitText(value.id, 256);
  if (!EVIDENCE_TYPES.has(type) || !id) throw new Error(`findings[${findingIndex}].evidence[${index}] is invalid`);
  return { type, id };
}

function normalizeFinding(value, index) {
  if (typeof value === "string") {
    const claim = limitText(value, MAX_FINDING_CHARS);
    return claim ? { claim, type: "observation", confidence: "medium", status: "unverified", scope: "unspecified", evidence: [] } : null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const claim = limitText(value.claim ?? value.text, MAX_FINDING_CHARS);
  if (!claim) throw new Error(`findings[${index}] requires a claim`);
  const type = value.type || "observation";
  const confidence = value.confidence || "medium";
  const status = value.status || "unverified";
  const scope = value.scope || "unspecified";
  if (!FINDING_TYPES.has(type)) throw new Error(`findings[${index}].type is invalid`);
  if (!CONFIDENCE_LEVELS.has(confidence)) throw new Error(`findings[${index}].confidence is invalid`);
  if (!FINDING_STATUSES.has(status)) throw new Error(`findings[${index}].status is invalid`);
  if (!FINDING_SCOPES.has(scope)) throw new Error(`findings[${index}].scope is invalid`);
  const evidence = (Array.isArray(value.evidence) ? value.evidence : []).slice(0, 20)
    .map((reference, evidenceIndex) => normalizeEvidenceRef(reference, evidenceIndex, index));
  if (status === "supported" && evidence.length === 0) throw new Error(`findings[${index}] supported findings require evidence`);
  return { claim, type, confidence, status, scope, evidence };
}

function normalizeAcceptanceChecks(values, criteria) {
  const expected = new Map((criteria || []).map((criterion) => [criterion.id, criterion]));
  const seen = new Set();
  const checks = (Array.isArray(values) ? values : []).map((value, index) => {
    const criterionId = limitText(value?.criterionId ?? value?.criterion_id, 128);
    if (!expected.has(criterionId)) throw new Error(`acceptanceChecks[${index}] references unknown criterion ${criterionId || "(missing)"}`);
    if (seen.has(criterionId)) throw new Error(`acceptanceChecks contains duplicate criterion ${criterionId}`);
    seen.add(criterionId);
    const status = value?.status;
    if (!CHECK_STATUSES.has(status)) throw new Error(`acceptanceChecks[${index}].status is invalid`);
    const reason = limitText(value?.reason, MAX_FINDING_CHARS);
    if (!reason) throw new Error(`acceptanceChecks[${index}] requires a reason`);
    const evidence = (Array.isArray(value?.evidence) ? value.evidence : [])
      .slice(0, 20).map((reference, evidenceIndex) => normalizeEvidenceRef(reference, evidenceIndex, `acceptanceChecks.${index}`));
    return { criterionId, status, reason, evidence };
  });
  for (const criterion of expected.values()) {
    if (criterion.required !== false && !seen.has(criterion.id)) throw new Error(`required acceptance criterion ${criterion.id} was not evaluated`);
  }
  return checks;
}

export function normalizeTaskResult(value, { acceptanceCriteria = [], completionMode = "explicit" } = {}) {
  if (!value || typeof value !== "object") throw new Error("complete_task requires an object result");
  const summary = limitText(value.summary, MAX_SUMMARY_CHARS);
  if (!summary) throw new Error("complete_task requires a non-empty summary");
  if (!TASK_OUTCOMES.has(value.outcome)) throw new Error("complete_task requires a valid outcome");
  const outcome = value.outcome;
  const runEvidence = normalizeRunEvidenceList(value.runEvidence ?? value.run_evidence);
  const acceptanceChecks = normalizeAcceptanceChecks(value.acceptanceChecks ?? value.acceptance_checks, acceptanceCriteria);
  const checks = new Map(acceptanceChecks.map((check) => [check.criterionId, check]));
  if (completionMode === "fallback" && outcome === "satisfied") throw new Error("fallback completion cannot report a satisfied outcome");
  for (const criterion of acceptanceCriteria) {
    const requirement = criterion.reproducibility || {};
    const matchingRuns = runEvidence.filter((run) => requirement.controlKeys?.some((key) => run.controlKeys.includes(key)));
    const passingRuns = matchingRuns.filter((run) => run.controlOutcome === "passed");
    if (checks.get(criterion.id)?.status === "satisfied" && matchingRuns.length < (requirement.minimumDistinctRuns || 1) && requirement.controlKeys?.length) {
      throw new Error(`criterion ${criterion.id} requires ${requirement.minimumDistinctRuns || 1} distinct run ids`);
    }
    if (checks.get(criterion.id)?.status === "satisfied" && passingRuns.length < (requirement.minimumPassingRuns || requirement.minimumDistinctRuns || 1) && requirement.controlKeys?.length) {
      throw new Error(`criterion ${criterion.id} requires ${requirement.minimumPassingRuns || requirement.minimumDistinctRuns || 1} passing runs`);
    }
    if (checks.get(criterion.id)?.status === "satisfied" && requirement.requireSameEnvironment && new Set(matchingRuns.map((run) => run.environmentId)).size > 1) {
      throw new Error(`criterion ${criterion.id} requires one environment identifier`);
    }
    if (checks.get(criterion.id)?.status === "satisfied" && requirement.requireSameInput && new Set(matchingRuns.map((run) => run.inputHash)).size > 1) {
      throw new Error(`criterion ${criterion.id} requires one input hash`);
    }
    if (checks.get(criterion.id)?.status === "satisfied" && requirement.requireStableSignature && new Set(passingRuns.map((run) => run.signature)).size > 1) {
      throw new Error(`criterion ${criterion.id} requires a stable signature`);
    }
  }
  if (outcome === "satisfied") {
    for (const criterion of acceptanceCriteria) {
      if (criterion.required !== false && checks.get(criterion.id)?.status !== "satisfied") {
        throw new Error(`satisfied outcome requires criterion ${criterion.id} to be satisfied`);
      }
    }
  }
  const findings = (Array.isArray(value.findings) ? value.findings : []).slice(0, MAX_FINDINGS)
    .map(normalizeFinding).filter(Boolean);
  return {
    outcome,
    acceptanceChecks,
    recommendedDisposition: DISPOSITIONS.has(value.recommendedDisposition ?? value.recommended_disposition)
      ? value.recommendedDisposition ?? value.recommended_disposition
      : outcome === "satisfied" ? "continue" : "checkpoint",
    completionMode,
    summary,
    findings,
    runEvidence,
    artifacts: normalizeArtifacts(value.artifacts),
    limitations: limitStrings(value.limitations, 50, MAX_FINDING_CHARS),
    details: value.details && typeof value.details === "object" ? value.details : null,
  };
}

const COMPLETE_TASK_TOOL = {
  name: "complete_task",
  description: "Finish this task and return its structured durable result. Call exactly once when no further tool work is useful.",
  input_schema: {
    type: "object",
    properties: {
      outcome: { type: "string", enum: ["satisfied", "inconclusive", "blocked", "failed"] },
      acceptance_checks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            criterion_id: { type: "string" },
            status: { type: "string", enum: ["satisfied", "not_satisfied", "not_evaluated"] },
            reason: { type: "string" },
            evidence: { type: "array", items: { type: "object", properties: { type: { type: "string", enum: ["campaign_input", "answer", "device_snapshot", "artifact", "task_result", "external_source", "legacy_unknown"] }, id: { type: "string" } }, required: ["type", "id"], additionalProperties: false } },
          },
          required: ["criterion_id", "status", "reason", "evidence"], additionalProperties: false,
        },
      },
      recommended_disposition: { type: "string", enum: ["continue", "checkpoint", "stop"] },
      summary: { type: "string", description: "Concise but complete summary of what this task established." },
      run_evidence: {
        type: "array",
        description: "Experimental runs retained for reproducibility controls. Run ids must be distinct.",
        items: {
          type: "object",
          properties: {
            run_id: { type: "string" },
            control_keys: { type: "array", minItems: 1, items: { type: "string" } },
            control_role: { type: "string", enum: ["vulnerable_reproduction", "negative_control", "instrumentation_off", "baseline", "comparator", "other"] },
            control_outcome: { type: "string", enum: ["passed", "failed", "inconclusive"] },
            environment_id: { type: "string" },
            input_hash: { type: "string", description: "SHA-256 of the exact minimized input." },
            timestamp: { type: "string", description: "ISO-8601 run timestamp." },
            signature: { type: "string" },
            instrumentation_enabled: { type: "boolean" },
            evidence: { type: "array", minItems: 1, items: { type: "object", properties: { type: { type: "string", enum: ["campaign_input", "answer", "device_snapshot", "artifact", "task_result", "external_source", "legacy_unknown"] }, id: { type: "string" } }, required: ["type", "id"], additionalProperties: false } },
          },
          required: ["run_id", "control_keys", "control_role", "control_outcome", "environment_id", "input_hash", "timestamp", "signature", "instrumentation_enabled", "evidence"],
          additionalProperties: false,
        },
      },
      findings: {
        type: "array",
        description: "Claims produced by this task. Supported claims require evidence references.",
        items: {
          type: "object",
          properties: {
            claim: { type: "string" },
            type: { type: "string", enum: ["observation", "inference", "hypothesis", "assumption"] },
            confidence: { type: "string", enum: ["low", "medium", "high"] },
            status: { type: "string", enum: ["supported", "contested", "refuted", "unverified"] },
            scope: { type: "string", enum: ["real_target", "synthetic_scenario", "unspecified"] },
            evidence: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  type: { type: "string", enum: ["campaign_input", "answer", "device_snapshot", "artifact", "task_result", "external_source", "legacy_unknown"] },
                  id: { type: "string" },
                },
                required: ["type", "id"], additionalProperties: false,
              },
            },
          },
          required: ["claim", "type", "confidence", "status", "scope", "evidence"],
          additionalProperties: false,
        },
      },
      artifacts: {
        type: "array",
        items: {
          anyOf: [
            { type: "string" },
            {
              type: "object",
              properties: {
                id: { type: "string" },
                type: { type: "string" },
                label: { type: "string" },
                url: { type: "string" },
                path: { type: "string" },
              },
              additionalProperties: false,
            },
          ],
        },
      },
      limitations: { type: "array", items: { type: "string" }, description: "Uncertainties or evidentiary limits that later tasks must retain." },
      details: { type: "object", description: "Optional small structured details needed by dependent tasks." },
    },
    required: ["outcome", "acceptance_checks", "recommended_disposition", "summary", "run_evidence", "findings", "artifacts", "limitations"],
    additionalProperties: false,
  },
};

function compactContext(items, maxItems = MAX_CONTEXT_ITEMS) {
  const output = [];
  let used = 0;
  for (const item of (Array.isArray(items) ? items : []).slice(0, maxItems)) {
    let rendered;
    if (typeof item === "string") rendered = item;
    else {
      try { rendered = JSON.stringify(item); } catch { continue; }
    }
    rendered = limitText(rendered, 3000);
    if (!rendered || used + rendered.length > MAX_CONTEXT_CHARS) break;
    used += rendered.length;
    output.push(rendered);
  }
  return output;
}

function taskPrompt({ task, campaignObjective, instanceSummary, dependencyResults, campaignFindings, toolDefs }) {
  const tools = toolDefs.length
    ? toolDefs.map((tool) => `- ${tool.name}: ${String(tool.description || "").split(".")[0]}`).join("\n")
    : "(no device tools assigned)";
  const dependencies = compactContext(dependencyResults);
  const findings = compactContext(campaignFindings);
  const context = limitText(task.context, 5000);
  const contract = task.contractVersion ? limitText(JSON.stringify({
    objective: task.objective,
    objectiveType: task.objectiveType,
    inputs: task.inputs,
    expectedOutputs: task.expectedOutputs,
    acceptanceCriteria: task.acceptanceCriteria,
    reproducibilityControls: task.acceptanceCriteria.flatMap((criterion) => criterion.reproducibility?.controlKeys || []),
    stopConditions: task.stopConditions,
    impact: task.impact,
    recovery: task.recovery,
    evidenceRetention: task.evidenceRetention,
    budgets: task.budgets,
    dependencyContracts: task.dependencyContracts,
  }), 12_000) : "";
  const usesScreen = toolDefs.some((tool) => ["device_tap", "device_swipe", "device_screenshot"].includes(tool.name));
  const usesKernel = toolDefs.some((tool) => tool.name.startsWith("kdebug_"));

  return `You are a specialist agent executing one approved task in a persistent Buddy campaign.

# Campaign objective
${campaignObjective}

# Your task: ${task.title || task.key || task.id}
${task.instructions || task.description || ""}
${context ? `\n# Task-specific context\n${context}` : ""}
${contract ? `\n# Approved task contract\n${contract}` : ""}

# Device
${instanceSummary}

# Completed dependency results with provenance and limitations
${dependencies.length ? dependencies.map((item, i) => `${i + 1}. ${item}`).join("\n") : "(none)"}

# Established campaign findings with provenance

${findings.length ? findings.map((item, i) => `${i + 1}. ${item}`).join("\n") : "(none)"}

# Assigned device tools
${tools}

# Instructions
- Execute only this task. Build on dependency results and do not repeat completed work.
- Honor the approved objective, inputs, expected outputs, acceptance measurements, stop conditions, impact, recovery, evidence retention, and budgets.
- Stop rather than exceed a declared budget or stop condition; report the resulting limitation.
- Use assigned tools proactively and choose the shortest reliable path.
- Never call an identical read tool with identical arguments twice; repeated reads are cached.
- Keep findings self-contained and structured so later tasks retain claim type, confidence, support status, scope, and evidence references.
- Supported findings require a typed evidence reference with type and persisted id, such as {"type":"artifact","id":"..."} or {"type":"task_result","id":"..."}.
- Never use a synthetic-scenario finding to claim that a real target or vulnerability was validated.
- For every structured reproducibility control run, retain a distinct run id, control key and role, passed/failed/inconclusive control outcome, environment id, exact SHA-256 input hash, timestamp, stable signature, instrumentation state, and persisted evidence references.
- A failed negative-control run is not a completed negative control. Mark a control run passed only when it produced the result required by that control; use failed or inconclusive truthfully.
- When finished, call complete_task exactly once with an outcome, one evaluation for every required acceptance criterion, a recommended disposition, summary, structured run evidence, findings, artifact references, and limitations.
- Report outcome=satisfied only when every required criterion is satisfied with its reason and evidence, including every required distinct and passing run. Use inconclusive, blocked, or failed truthfully; these outcomes do not automatically satisfy dependent tasks.
- If the evidence is inconclusive, preserve that as an unverified finding or limitation rather than inventing facts.${usesScreen ? `\n\n${SCREEN_GUIDANCE}` : ""}${usesKernel ? `\n\n${KERNEL_RE_GUIDANCE}\n\n${KERNEL_VR_GUIDANCE}` : ""}`;
}

export class TaskRunner {
  constructor({
    runModel = runTurn,
    maxRounds = DEFAULT_MAX_ROUNDS,
    maxConcurrentCalls = DEFAULT_MAX_CONCURRENT_CALLS,
    semaphore,
  } = {}) {
    this.runModel = runModel;
    this.maxRounds = maxRounds;
    this.semaphore = semaphore || new Semaphore(maxConcurrentCalls);
  }

  async run({
    apiKey,
    model,
    baseUrl,
    campaignObjective,
    task,
    instanceSummary,
    allToolDefs = [],
    dependencyResults = [],
    campaignFindings = [],
    dispatch,
    signal,
    onEvent = () => {},
  }) {
    if (!task || typeof task !== "object") throw new TypeError("TaskRunner requires a task");
    if (typeof dispatch !== "function") throw new TypeError("TaskRunner requires dispatch");
    const requested = [...new Set(task.allowedTools || task.allowed_tools || [])];
    const available = new Map(allToolDefs.map((tool) => [tool.name, tool]));
    const missing = requested.filter((name) => !available.has(name));
    if (missing.length) throw new Error(`Task requires unavailable tool(s): ${missing.join(", ")}`);
    const toolDefs = requested.map((name) => available.get(name));
    const resultCache = new Map();
    const usage = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, total: 0 };
    let completed = null;

    const guardedDispatch = async (name, input) => {
      if (name === "complete_task") {
        if (completed) return { ok: false, content: "complete_task was already called" };
        try {
          completed = normalizeTaskResult(input, { acceptanceCriteria: task.acceptanceCriteria || [] });
          onEvent({ type: "task_result", result: completed });
          return { ok: true, content: "Task result recorded. Stop now." };
        } catch (error) {
          return { ok: false, content: error.message };
        }
      }
      if (completed) {
        return { ok: false, content: `Tool ${name} was not executed because the task is already complete` };
      }
      if (!requested.includes(name)) {
        return { ok: false, content: `Tool ${name} is not granted to this task` };
      }
      if (MUTATING_TASK_TOOLS.has(name)) resultCache.clear();
      const cacheKey = `${name}:${JSON.stringify(input || {})}`;
      if (!MUTATING_TASK_TOOLS.has(name) && resultCache.has(cacheKey)) return resultCache.get(cacheKey);
      await this.semaphore.acquire();
      try {
        if (!MUTATING_TASK_TOOLS.has(name) && resultCache.has(cacheKey)) return resultCache.get(cacheKey);
        const result = await dispatch(name, input || {});
        if (!MUTATING_TASK_TOOLS.has(name)) resultCache.set(cacheKey, result);
        return result;
      } finally {
        this.semaphore.release();
      }
    };

    const history = await this.runModel({
      apiKey,
      model,
      baseUrl,
      signal,
      maxRounds: this.maxRounds,
      system: taskPrompt({ task, campaignObjective, instanceSummary, dependencyResults, campaignFindings, toolDefs }),
      messages: [{ role: "user", content: "Begin the approved task." }],
      tools: [...toolDefs, COMPLETE_TASK_TOOL],
      dispatch: guardedDispatch,
      terminalToolName: "complete_task",
      onEvent: (event) => {
        if (event.type === "usage") addUsage(usage, event.usage);
        onEvent(event.type === "text" ? { type: "task_text", text: event.text }
          : event.type === "tool_use" ? { type: "task_tool", name: event.name, input: event.input }
          : event.type === "tool_result" ? { type: "task_tool_result", name: event.name, ok: event.ok }
          : event.type === "usage" ? { type: "task_usage", usage: { ...usage } }
          : event);
      },
    });

    if (!completed) {
      completed = normalizeTaskResult({
        outcome: "inconclusive",
        acceptanceChecks: (task.acceptanceCriteria || []).map((criterion) => ({
          criterionId: criterion.id,
          status: "not_evaluated",
          reason: "Task ended without calling complete_task.",
          evidence: [],
        })),
        recommendedDisposition: "checkpoint",
        summary: extractAssistantText(history) || "Task ended without a report.",
        runEvidence: [],
        findings: [],
        artifacts: [],
        limitations: ["Task ended without calling complete_task; no claims were established."],
      }, { acceptanceCriteria: task.acceptanceCriteria || [], completionMode: "fallback" });
      onEvent({ type: "task_result", result: completed, fallback: true });
    }
    return { result: completed, usage, history };
  }
}
