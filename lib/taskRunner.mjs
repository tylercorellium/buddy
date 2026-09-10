// Execute one persisted campaign task. Dependency/resource scheduling belongs to
// Scheduler; this module enforces the task's tool grant and returns one structured
// result suitable for durable storage.

import { runTurn } from "./anthropic.mjs";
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

export function normalizeTaskResult(value) {
  if (!value || typeof value !== "object") throw new Error("complete_task requires an object result");
  const summary = limitText(value.summary, MAX_SUMMARY_CHARS);
  if (!summary) throw new Error("complete_task requires a non-empty summary");
  return {
    summary,
    findings: limitStrings(value.findings, MAX_FINDINGS, MAX_FINDING_CHARS),
    artifacts: normalizeArtifacts(value.artifacts),
    details: value.details && typeof value.details === "object" ? value.details : null,
  };
}

const COMPLETE_TASK_TOOL = {
  name: "complete_task",
  description: "Finish this task and return its structured durable result. Call exactly once when no further tool work is useful.",
  input_schema: {
    type: "object",
    properties: {
      summary: { type: "string", description: "Concise but complete summary of what this task established." },
      findings: { type: "array", items: { type: "string" }, description: "New, self-contained facts established by this task." },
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
      details: { type: "object", description: "Optional small structured details needed by dependent tasks." },
    },
    required: ["summary", "findings", "artifacts"],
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
  const usesScreen = toolDefs.some((tool) => ["device_tap", "device_swipe", "device_screenshot"].includes(tool.name));
  const usesKernel = toolDefs.some((tool) => tool.name.startsWith("kdebug_"));

  return `You are a specialist agent executing one approved task in a persistent Buddy campaign.

# Campaign objective
${campaignObjective}

# Your task: ${task.title || task.key || task.id}
${task.instructions || task.description || ""}
${context ? `\n# Task-specific context\n${context}` : ""}

# Device
${instanceSummary}

# Completed dependency results
${dependencies.length ? dependencies.map((item, i) => `${i + 1}. ${item}`).join("\n") : "(none)"}

# Established campaign findings
${findings.length ? findings.map((item, i) => `${i + 1}. ${item}`).join("\n") : "(none)"}

# Assigned device tools
${tools}

# Instructions
- Execute only this task. Build on dependency results and do not repeat completed work.
- Use assigned tools proactively and choose the shortest reliable path.
- Never call an identical read tool with identical arguments twice; repeated reads are cached.
- Keep findings self-contained so later tasks can consume them.
- When finished, call complete_task exactly once with a summary, findings, and artifact references.
- If the evidence is inconclusive, say so clearly in the structured result rather than inventing facts.${usesScreen ? `\n\n${SCREEN_GUIDANCE}` : ""}${usesKernel ? `\n\n${KERNEL_RE_GUIDANCE}\n\n${KERNEL_VR_GUIDANCE}` : ""}`;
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
          completed = normalizeTaskResult(input);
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
        summary: extractAssistantText(history) || "Task ended without a report.",
        findings: [],
        artifacts: [],
      });
      onEvent({ type: "task_result", result: completed, fallback: true });
    }
    return { result: completed, usage, history };
  }
}
