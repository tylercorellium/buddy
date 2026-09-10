// Planning-only campaign orchestration. The model may submit a task graph or a
// checkpoint decision, but it never receives a device dispatch surface.

import { callAnthropicOnce } from "./anthropic.mjs";

const DEFAULT_CORRECTIONS = 2;
const DEFAULT_SNAPSHOT_LIMITS = {
  maxTasks: 80,
  maxResults: 30,
  maxFindings: 80,
  maxErrors: 30,
  maxBlockedReasons: 30,
  maxFieldChars: 1800,
  maxChars: 24_000,
};
const TERMINAL_TASKS = new Set(["succeeded", "failed", "rejected", "cancelled"]);

function text(value, maxChars) {
  const out = typeof value === "string" ? value.trim() : "";
  return out.length > maxChars ? `${out.slice(0, maxChars)}…` : out;
}

function strings(values, maxItems, maxChars) {
  return (Array.isArray(values) ? values : [])
    .filter((value) => typeof value === "string" && value.trim())
    .slice(0, maxItems)
    .map((value) => text(value, maxChars));
}

function addUsage(total, usage) {
  if (!usage) return;
  total.input += usage.input_tokens || usage.input || 0;
  total.output += usage.output_tokens || usage.output || 0;
  total.cacheRead += usage.cache_read_input_tokens || usage.cacheRead || 0;
  total.cacheCreate += usage.cache_creation_input_tokens || usage.cacheCreate || 0;
  total.total = total.input + total.output + total.cacheRead + total.cacheCreate;
}

function usageRecord() {
  return { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, total: 0 };
}

function toolResult(id, message, isError) {
  return {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: id, content: message, is_error: isError }],
  };
}

function validationMessage(error) {
  if (Array.isArray(error?.errors)) return error.errors.join("; ").slice(0, 4000);
  return (error?.message || String(error)).slice(0, 4000);
}

function findSubmission(content, toolName) {
  const uses = (Array.isArray(content) ? content : []).filter(
    (block) => block?.type === "tool_use" && block.name === toolName
  );
  if (uses.length !== 1) {
    throw new Error(`Orchestrator must call ${toolName} exactly once`);
  }
  return uses[0];
}

function planTool(toolNames) {
  return {
    name: "submit_campaign_plan",
    description: "Submit the complete campaign task graph for validation and human review. This only creates a plan; it does not execute tasks.",
    input_schema: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              key: { type: "string" },
              title: { type: "string" },
              instructions: { type: "string" },
              context: { type: "string" },
              dependencies: { type: "array", items: { type: "string" } },
              allowed_tools: { type: "array", items: { type: "string", enum: toolNames } },
              resources: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    key: { type: "string" },
                    mode: { type: "string", enum: ["shared", "exclusive"] },
                  },
                  required: ["key", "mode"],
                  additionalProperties: false,
                },
              },
              priority: { type: "integer", minimum: -100, maximum: 100 },
              max_attempts: { type: "integer", minimum: 1, maximum: 10 },
            },
            required: ["key", "title", "instructions", "dependencies", "allowed_tools", "resources"],
            additionalProperties: false,
          },
        },
      },
      required: ["tasks"],
      additionalProperties: false,
    },
  };
}

const CHECKPOINT_TOOL = {
  name: "submit_campaign_checkpoint",
  description: "Submit either a declarative mutation of future campaign work or the terminal campaign result. This never executes tasks.",
  input_schema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["revise", "complete", "fail"] },
      add_tasks: { type: "array", items: { type: "object" } },
      update_tasks: { type: "array", items: { type: "object" } },
      cancel_tasks: { type: "array", items: { type: "string" } },
      summary: { type: "string" },
      key_findings: { type: "array", items: { type: "string" } },
      reason: { type: "string" },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

function toolCatalog(toolDefs) {
  return toolDefs.map((tool) => {
    const first = String(tool.description || "").split(".")[0];
    return `- ${tool.name}${first ? `: ${first}` : ""}`;
  }).join("\n") || "(no tools available)";
}

function planningSystem(instanceSummary, toolDefs) {
  return `You are Buddy's campaign planner. Convert the user's objective into the smallest useful directed acyclic graph of focused specialist tasks.

You are planning only. You cannot call device tools, spawn agents, or execute any task. Your sole tool submits a persistent graph for validation and human approval.

# Device
${instanceSummary}

# Tools tasks may be granted
${toolCatalog(toolDefs)}

# Planning rules
- Use stable, short kebab-case task keys.
- Express information ordering with dependencies; independent tasks may run concurrently.
- Give each task precise instructions and the minimal allowed tool subset.
- Declare every contended resource. Use device:<instance-id> with exclusive mode for UI/input/kernel-debugger work and shared mode for passive reads.
- Prefer one coherent task over several overlapping tasks.
- Do not include execution results or claim work has already happened.
- Call submit_campaign_plan exactly once.`;
}

function checkpointSystem(toolDefs) {
  return `You are Buddy's campaign checkpoint planner. Review the bounded persisted campaign snapshot and decide whether future work should change or the campaign should end.

You are planning only. You cannot execute tools or tasks. Your sole tool submits a declarative decision.

# Currently available task tools
${toolCatalog(toolDefs)}

# Checkpoint rules
- Build only on facts in the snapshot; do not claim omitted context was observed.
- action=revise may add tasks, update only non-running/non-terminal tasks, or cancel future tasks.
- Never rewrite completed results, attempts, running tasks, or terminal tasks.
- Added tasks inherit campaign approval but still require minimal allowed tools, dependencies, retries, and resource declarations.
- Use action=complete when the objective is satisfied; action=fail only when no valid path remains.
- Call submit_campaign_checkpoint exactly once.`;
}

function compactResult(result, limits) {
  if (!result || typeof result !== "object") return null;
  return {
    summary: text(result.summary, limits.maxFieldChars),
    findings: strings(result.findings, limits.maxFindings, limits.maxFieldChars),
    artifacts: (Array.isArray(result.artifacts) ? result.artifacts : [])
      .slice(0, 20)
      .map((item) => typeof item === "string" ? text(item, limits.maxFieldChars) : item),
  };
}

function serializeWithCap(snapshot, maxChars) {
  let serialized = JSON.stringify(snapshot);
  if (serialized.length <= maxChars) return { snapshot, serialized };

  snapshot.truncation.characterLimitReached = true;
  for (const task of [...snapshot.tasks].reverse()) {
    if (task.result) {
      task.result = { summary: text(task.result.summary, 300), findings: [], artifacts: [] };
      snapshot.truncation.resultsCompacted++;
      serialized = JSON.stringify(snapshot);
      if (serialized.length <= maxChars) return { snapshot, serialized };
    }
  }
  while (snapshot.tasks.length && serialized.length > maxChars) {
    snapshot.tasks.pop();
    snapshot.truncation.tasksOmitted++;
    serialized = JSON.stringify(snapshot);
  }
  if (serialized.length > maxChars) {
    snapshot.findings = [];
    snapshot.blockedReasons = [];
    serialized = JSON.stringify(snapshot);
  }
  if (serialized.length > maxChars) throw new Error("Checkpoint metadata exceeds the snapshot character limit");
  return { snapshot, serialized };
}

// Produces a deterministic, bounded copy suitable for persistence and prompting.
export function buildCheckpointSnapshot(input, overrides = {}) {
  const limits = { ...DEFAULT_SNAPSHOT_LIMITS, ...overrides };
  const campaign = input?.campaign || input || {};
  const allTasks = Array.isArray(input?.tasks) ? input.tasks : Array.isArray(campaign.tasks) ? campaign.tasks : [];
  const sortedTasks = [...allTasks].sort((a, b) => String(a.key || a.id).localeCompare(String(b.key || b.id)));
  let resultCount = 0;
  let errorCount = 0;
  const tasks = sortedTasks.slice(0, limits.maxTasks).map((task) => {
    const result = resultCount < limits.maxResults ? compactResult(task.result || task.latestResult, limits) : null;
    if (result) resultCount++;
    const error = errorCount < limits.maxErrors ? text(task.error || task.latestError, limits.maxFieldChars) : "";
    if (error) errorCount++;
    return {
      key: task.key || task.id,
      title: text(task.title, 300),
      status: task.status,
      dependencies: [...(task.dependencies || [])].sort(),
      resources: [...(task.resources || [])]
        .map((resource) => ({ key: resource.key, mode: resource.mode }))
        .sort((a, b) => a.key.localeCompare(b.key)),
      attempts: task.attemptCount ?? task.attempt_count ?? 0,
      maxAttempts: task.maxAttempts ?? task.max_attempts ?? 1,
      result,
      error: error || null,
    };
  });
  const allFindings = input?.findings || campaign.keyFindings || [];
  const allBlocked = input?.blockedReasons || campaign.blockedReasons || [];
  const snapshot = {
    campaign: {
      id: campaign.id,
      objective: text(campaign.objective, 4000),
      revision: campaign.revision,
      status: campaign.status,
      completedSinceCheckpoint: campaign.completedSinceCheckpoint ?? campaign.completed_since_checkpoint ?? 0,
    },
    tasks,
    findings: strings(allFindings, limits.maxFindings, limits.maxFieldChars),
    blockedReasons: strings(allBlocked, limits.maxBlockedReasons, limits.maxFieldChars),
    trigger: input?.trigger || null,
    truncation: {
      tasksOmitted: Math.max(0, sortedTasks.length - tasks.length),
      findingsOmitted: Math.max(0, (Array.isArray(allFindings) ? allFindings.length : 0) - Math.min(limits.maxFindings, allFindings.length || 0)),
      blockedReasonsOmitted: Math.max(0, (Array.isArray(allBlocked) ? allBlocked.length : 0) - Math.min(limits.maxBlockedReasons, allBlocked.length || 0)),
      resultsOmitted: Math.max(0, sortedTasks.filter((task) => task.result || task.latestResult).length - resultCount),
      errorsOmitted: Math.max(0, sortedTasks.filter((task) => task.error || task.latestError).length - errorCount),
      resultsCompacted: 0,
      characterLimitReached: false,
    },
  };
  return serializeWithCap(snapshot, limits.maxChars);
}

function validateCheckpointTargets(decision, snapshot) {
  if (!decision || !["revise", "complete", "fail"].includes(decision.action)) {
    throw new Error("Checkpoint action must be revise, complete, or fail");
  }
  if (decision.action !== "revise") {
    if (!text(decision.summary || decision.reason, 1)) throw new Error("Terminal checkpoint requires a summary or reason");
    return;
  }
  const statuses = new Map(snapshot.tasks.map((task) => [task.key, task.status]));
  for (const update of decision.update_tasks || []) {
    if (!statuses.has(update?.key)) throw new Error(`Checkpoint updates unknown task ${update?.key || "(missing key)"}`);
    if (statuses.get(update.key) === "running" || TERMINAL_TASKS.has(statuses.get(update.key))) {
      throw new Error(`Checkpoint cannot update ${statuses.get(update.key)} task ${update.key}`);
    }
  }
  for (const key of decision.cancel_tasks || []) {
    if (!statuses.has(key)) throw new Error(`Checkpoint cancels unknown task ${key}`);
    if (statuses.get(key) === "running" || TERMINAL_TASKS.has(statuses.get(key))) {
      throw new Error(`Checkpoint cannot cancel ${statuses.get(key)} task ${key}`);
    }
  }
}

export class CampaignOrchestrator {
  constructor({
    callModel = callAnthropicOnce,
    validatePlan = (plan) => plan,
    validateCheckpoint = (decision) => decision,
    maxCorrections = DEFAULT_CORRECTIONS,
    snapshotLimits = {},
  } = {}) {
    this.callModel = callModel;
    this.validatePlan = validatePlan;
    this.validateCheckpoint = validateCheckpoint;
    this.maxCorrections = maxCorrections;
    this.snapshotLimits = snapshotLimits;
  }

  async plan({ apiKey, model, baseUrl, objective, instanceSummary, toolDefs = [], signal, onEvent = () => {} }) {
    const tools = [planTool(toolDefs.map((tool) => tool.name))];
    const messages = [{ role: "user", content: objective.trim() }];
    const usage = usageRecord();
    const result = await this._submit({
      apiKey, model, baseUrl, signal, tools, messages, usage, onEvent,
      system: planningSystem(instanceSummary, toolDefs),
      toolName: "submit_campaign_plan",
      validate: (input) => this.validatePlan(input, { objective, instanceSummary, toolDefs }),
    });
    return { plan: result, usage };
  }

  async checkpoint({ apiKey, model, baseUrl, campaign, tasks, findings, blockedReasons, trigger, toolDefs = [], signal, onEvent = () => {} }) {
    const { snapshot, serialized } = buildCheckpointSnapshot(
      { campaign, tasks, findings, blockedReasons, trigger },
      this.snapshotLimits
    );
    const messages = [{ role: "user", content: `Persisted campaign checkpoint:\n${serialized}` }];
    const usage = usageRecord();
    const decision = await this._submit({
      apiKey, model, baseUrl, signal, tools: [CHECKPOINT_TOOL], messages, usage, onEvent,
      system: checkpointSystem(toolDefs),
      toolName: "submit_campaign_checkpoint",
      validate: (input) => {
        validateCheckpointTargets(input, snapshot);
        return this.validateCheckpoint(input, { snapshot, campaign, toolDefs });
      },
    });
    return { decision, snapshot, usage };
  }

  async _submit({ apiKey, model, baseUrl, signal, tools, messages, usage, onEvent, system, toolName, validate }) {
    let lastError;
    for (let attempt = 0; attempt <= this.maxCorrections; attempt++) {
      const response = await this.callModel({
        apiKey, model, baseUrl, signal, system, tools, messages,
        onText: (chunk) => onEvent({ type: "orchestrator_text", text: chunk }),
      });
      addUsage(usage, response.usage);
      onEvent({ type: "orchestrator_usage", usage: { ...usage } });
      messages.push({ role: "assistant", content: response.content || [] });
      let submission;
      try {
        submission = findSubmission(response.content, toolName);
        const normalized = await validate(submission.input || {});
        onEvent({ type: "orchestrator_submission", name: toolName, attempt: attempt + 1 });
        return normalized;
      } catch (error) {
        lastError = error;
        onEvent({ type: "orchestrator_validation_error", error: validationMessage(error), attempt: attempt + 1 });
        if (attempt >= this.maxCorrections) break;
        const correction = `The submission is invalid: ${validationMessage(error)}. Correct it and call ${toolName} exactly once.`;
        const matchingUses = (Array.isArray(response.content) ? response.content : []).filter(
          (block) => block?.type === "tool_use" && block.name === toolName && block.id
        );
        messages.push(matchingUses.length === 1
          ? toolResult(matchingUses[0].id, correction, true)
          : { role: "user", content: correction });
      }
    }
    throw new Error(`Orchestrator failed to produce a valid submission: ${validationMessage(lastError)}`);
  }
}
