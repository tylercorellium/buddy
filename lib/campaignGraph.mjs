import { normalizeReproducibilityRequirement } from "./campaignControls.mjs";

const TASK_KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const CAMPAIGN_STATUSES = new Set([
  "planning", "needs_input", "unsupported", "awaiting_approval", "running", "checkpointing",
  "completed", "failed", "rejected", "cancelled",
]);
export const TASK_STATUSES = new Set([
  "draft", "pending", "running", "succeeded", "failed", "rejected", "cancelled",
]);
export const TERMINAL_CAMPAIGN_STATUSES = new Set(["completed", "failed", "rejected", "cancelled"]);
export const TERMINAL_TASK_STATUSES = new Set(["succeeded", "failed", "rejected", "cancelled"]);

export const FOREGROUND_EXCLUSIVE_TOOLS = new Set([
  "app_action", "device_tap", "device_swipe", "device_press_button", "device_type_text",
  "kdebug_attach", "kdebug_detach", "kdebug_status", "kdebug_read_registers",
  "kdebug_write_register", "kdebug_read_memory", "kdebug_write_memory", "kdebug_continue",
  "kdebug_step", "kdebug_interrupt", "kdebug_set_breakpoint", "kdebug_remove_breakpoint",
  "kdebug_monitor",
]);

const DEFAULT_LIMITS = Object.freeze({
  maxTasks: 100,
  maxDependencies: 500,
  maxToolsPerTask: 100,
  maxResourcesPerTask: 20,
  maxContractItems: 50,
  maxTitleLength: 200,
  maxInstructionsLength: 20_000,
  maxContextLength: 20_000,
  maxContractFieldLength: 5_000,
  maxAttempts: 10,
});
const OBJECTIVE_TYPES = new Set(["investigation", "validation", "artifact_production", "remediation", "other"]);
export const IMPACT_LEVELS = new Set(["none", "low", "medium", "high", "destructive"]);
export const IMPACT_RANK = Object.freeze({ none: 0, low: 1, medium: 2, high: 3, destructive: 4 });
const DEPENDENCY_STATUSES = new Set(["succeeded"]);
export const TASK_OUTCOMES = new Set(["satisfied", "inconclusive", "blocked", "failed", "legacy_unknown"]);
const DEPENDENCY_OUTCOMES = new Set(["satisfied", "inconclusive", "blocked", "failed"]);
const CONTRACT_FIELDS = [
  "objective", "objectiveType", "objective_type", "inputs", "expectedOutputs", "expected_outputs",
  "acceptanceCriteria", "acceptance_criteria", "stopConditions", "stop_conditions", "impact", "recovery",
  "evidenceRetention", "evidence_retention", "budgets", "dependencyContracts", "dependency_contracts",
];

function cleanString(value, maxLength) {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length <= maxLength ? text : text.slice(0, maxLength);
}

function uniqueStrings(values, maxLength = 256) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.filter((value) => typeof value === "string").map((value) => value.trim()).filter(Boolean))]
    .map((value) => value.slice(0, maxLength));
}

function boundedInteger(value, { minimum = 0, maximum = Number.MAX_SAFE_INTEGER } = {}) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= minimum && number <= maximum ? number : null;
}

function normalizeResource(resource) {
  if (typeof resource === "string") return { key: resource.trim(), mode: "shared" };
  return {
    key: cleanString(resource?.key ?? resource?.resourceKey, 256),
    mode: resource?.mode === "exclusive" ? "exclusive" : "shared",
  };
}

function normalizeAcceptanceCriterion(value, index) {
  if (typeof value === "string") {
    return { id: `criterion-${index + 1}`, description: cleanString(value, 5_000), measurement: "", evidenceTypes: [], required: true };
  }
  const criterion = {
    id: cleanString(value?.id ?? value?.key, 128),
    description: cleanString(value?.description ?? value?.criterion, 5_000),
    measurement: cleanString(value?.measurement ?? value?.measure, 5_000),
    evidenceTypes: uniqueStrings(value?.evidenceTypes ?? value?.evidence_types, 128),
    required: value?.required !== false,
  };
  const reproducibility = normalizeReproducibilityRequirement(value?.reproducibility);
  if (reproducibility) criterion.reproducibility = reproducibility;
  return criterion;
}

function normalizeStopCondition(value, index) {
  if (typeof value === "string") {
    return { id: `stop-${index + 1}`, condition: cleanString(value, 5_000), action: "stop" };
  }
  return {
    id: cleanString(value?.id ?? value?.key, 128),
    condition: cleanString(value?.condition ?? value?.description, 5_000),
    action: cleanString(value?.action, 1_000) || "stop",
  };
}

function normalizeImpact(value) {
  const impact = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    level: IMPACT_LEVELS.has(impact.level) ? impact.level : "low",
    rationale: cleanString(impact.rationale, 5_000),
  };
}

function normalizeRecovery(value) {
  const recovery = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const prerequisites = (Array.isArray(recovery.prerequisites) ? recovery.prerequisites : []).map((item, index) => ({
    id: cleanString(item?.id, 128) || `prerequisite-${index + 1}`,
    type: ["snapshot", "device_state", "app_state", "debugger_detached", "log_baseline", "other"].includes(item?.type) ? item.type : "other",
    description: cleanString(item?.description, 5_000),
    required: item?.required !== false,
  }));
  const finalizers = (Array.isArray(recovery.finalizers) ? recovery.finalizers : []).map((item, index) => ({
    id: cleanString(item?.id, 128) || `finalizer-${index + 1}`,
    tool: cleanString(item?.tool, 256),
    input: item?.input && typeof item.input === "object" && !Array.isArray(item.input) ? item.input : {},
    description: cleanString(item?.description, 5_000),
    mandatory: item?.mandatory !== false,
  }));
  return {
    strategy: cleanString(recovery.strategy, 5_000),
    prerequisites,
    steps: uniqueStrings(recovery.steps, 5_000),
    finalizers,
    irreversibilityAccepted: recovery.irreversibilityAccepted === true || recovery.irreversibility_accepted === true,
    irreversibilityRationale: cleanString(recovery.irreversibilityRationale ?? recovery.irreversibility_rationale, 5_000),
  };
}

function normalizeEvidenceRetention(value) {
  const retention = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    retain: uniqueStrings(retention.retain ?? retention.types, 128),
    rationale: cleanString(retention.rationale, 5_000),
  };
}

function normalizeBudgets(value) {
  const budgets = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    maxToolCalls: boundedInteger(budgets.maxToolCalls ?? budgets.max_tool_calls, { minimum: 1, maximum: 10_000 }),
    maxDurationSeconds: boundedInteger(budgets.maxDurationSeconds ?? budgets.max_duration_seconds, { minimum: 1, maximum: 604_800 }),
    maxArtifacts: boundedInteger(budgets.maxArtifacts ?? budgets.max_artifacts, { minimum: 0, maximum: 10_000 }),
  };
}

function normalizeDependency(value) {
  if (typeof value === "string") {
    return { taskKey: cleanString(value, 64), requiredStatus: "succeeded", acceptedOutcomes: ["satisfied"], requiredEvidenceTypes: [], requiredCriteria: [] };
  }
  const acceptedOutcomes = uniqueStrings(value?.acceptedOutcomes ?? value?.accepted_outcomes, 64)
    .filter((outcome) => DEPENDENCY_OUTCOMES.has(outcome));
  return {
    taskKey: cleanString(value?.taskKey ?? value?.task_key ?? value?.key, 64),
    requiredStatus: DEPENDENCY_STATUSES.has(value?.requiredStatus ?? value?.required_status)
      ? value?.requiredStatus ?? value?.required_status
      : "succeeded",
    acceptedOutcomes: acceptedOutcomes.length ? acceptedOutcomes : ["satisfied"],
    requiredEvidenceTypes: uniqueStrings(value?.requiredEvidenceTypes ?? value?.required_evidence_types, 128),
    requiredCriteria: uniqueStrings(value?.requiredCriteria ?? value?.required_criteria, 128),
  };
}

function hasContractFields(task) {
  return !!task && CONTRACT_FIELDS.some((field) => Object.hasOwn(task, field));
}

export function normalizeTask(task, { instanceId } = {}) {
  const key = cleanString(task?.key ?? task?.taskKey ?? task?.id, 64);
  const allowedTools = uniqueStrings(task?.allowedTools ?? task?.allowed_tools, 256);
  const rawDependencies = task?.dependencyContracts ?? task?.dependency_contracts ?? task?.dependencies ?? task?.dependsOn ?? task?.depends_on;
  const dependencyContracts = (Array.isArray(rawDependencies) ? rawDependencies : [])
    .map(normalizeDependency)
    .filter((dependency) => dependency.taskKey);
  const dependencyMap = new Map();
  for (const dependency of dependencyContracts) {
    const previous = dependencyMap.get(dependency.taskKey);
    dependencyMap.set(dependency.taskKey, previous ? {
      ...dependency,
      acceptedOutcomes: [...new Set([...previous.acceptedOutcomes, ...dependency.acceptedOutcomes])].sort(),
      requiredEvidenceTypes: [...new Set([...previous.requiredEvidenceTypes, ...dependency.requiredEvidenceTypes])].sort(),
      requiredCriteria: [...new Set([...previous.requiredCriteria, ...dependency.requiredCriteria])].sort(),
    } : dependency);
  }
  const dependencies = [...dependencyMap.keys()];
  const resources = (Array.isArray(task?.resources) ? task.resources : [])
    .map(normalizeResource)
    .filter((resource) => resource.key);
  const deviceKey = instanceId ? `device:${instanceId}` : null;
  const foreground = allowedTools.some((name) => FOREGROUND_EXCLUSIVE_TOOLS.has(name));
  if (deviceKey) {
    const existing = resources.find((resource) => resource.key === deviceKey);
    if (!existing) resources.push({ key: deviceKey, mode: foreground ? "exclusive" : "shared" });
    else if (foreground) existing.mode = "exclusive";
  }
  const resourceMap = new Map();
  for (const resource of resources) {
    const previous = resourceMap.get(resource.key);
    resourceMap.set(resource.key, {
      key: resource.key,
      mode: previous?.mode === "exclusive" || resource.mode === "exclusive" ? "exclusive" : "shared",
    });
  }
  const declaredContractVersion = task && (Object.hasOwn(task, "contractVersion") || Object.hasOwn(task, "contract_version"));
  const contractVersion = declaredContractVersion
    ? (Number(task?.contractVersion ?? task?.contract_version) >= 1 ? 1 : 0)
    : (hasContractFields(task) ? 1 : 0);
  const title = cleanString(task?.title || key, 200);
  const instructions = cleanString(task?.instructions ?? task?.taskDescription ?? task?.task_description, 20_000);
  return {
    key,
    title,
    instructions,
    context: cleanString(task?.context, 20_000),
    priority: Number.isSafeInteger(Number(task?.priority)) ? Number(task.priority) : 0,
    status: TASK_STATUSES.has(task?.status) ? task.status : "draft",
    allowedTools,
    dependencies,
    dependencyContracts: [...dependencyMap.values()],
    resources: [...resourceMap.values()].sort((a, b) => a.key.localeCompare(b.key)),
    maxAttempts: Number.isSafeInteger(Number(task?.maxAttempts ?? task?.max_attempts))
      ? Number(task?.maxAttempts ?? task?.max_attempts)
      : 2,
    stageKey: cleanString(task?.stageKey ?? task?.stage_key, 64),
    contractVersion,
    objective: cleanString(task?.objective, 5_000) || (contractVersion ? "" : instructions || title),
    objectiveType: OBJECTIVE_TYPES.has(task?.objectiveType ?? task?.objective_type)
      ? task?.objectiveType ?? task?.objective_type
      : "investigation",
    inputs: uniqueStrings(task?.inputs, 5_000),
    expectedOutputs: uniqueStrings(task?.expectedOutputs ?? task?.expected_outputs, 5_000),
    acceptanceCriteria: (Array.isArray(task?.acceptanceCriteria ?? task?.acceptance_criteria)
      ? task?.acceptanceCriteria ?? task?.acceptance_criteria : []).map(normalizeAcceptanceCriterion),
    stopConditions: (Array.isArray(task?.stopConditions ?? task?.stop_conditions)
      ? task?.stopConditions ?? task?.stop_conditions : []).map(normalizeStopCondition),
    impact: normalizeImpact(task?.impact),
    recovery: normalizeRecovery(task?.recovery),
    evidenceRetention: normalizeEvidenceRetention(task?.evidenceRetention ?? task?.evidence_retention),
    budgets: normalizeBudgets(task?.budgets),
  };
}

function contractErrors(task, limits, required) {
  const errors = [];
  if (!required && task.contractVersion < 1) return errors;
  if (!task.objective) errors.push({ code: "task_objective", taskKey: task.key, message: `task ${task.key} requires an objective` });
  if (!task.expectedOutputs.length) errors.push({ code: "task_expected_outputs", taskKey: task.key, message: `task ${task.key} requires at least one expected output` });
  if (!task.acceptanceCriteria.length) {
    errors.push({ code: "task_acceptance_criteria", taskKey: task.key, message: `task ${task.key} requires measurable acceptance criteria` });
  }
  const criterionIds = new Set();
  for (const criterion of task.acceptanceCriteria) {
    if (!criterion.id || !criterion.description || !criterion.measurement) {
      errors.push({ code: "task_acceptance_measurement", taskKey: task.key, message: `task ${task.key} acceptance criteria require stable ids, descriptions, and measurements` });
      break;
    }
    if (criterionIds.has(criterion.id)) errors.push({ code: "task_acceptance_duplicate", taskKey: task.key, message: `task ${task.key} has duplicate acceptance criterion ${criterion.id}` });
    criterionIds.add(criterion.id);
    const reproducibility = criterion.reproducibility || {};
    if (reproducibility.minimumPassingRuns > reproducibility.minimumDistinctRuns) {
      errors.push({ code: "task_reproducibility_runs", taskKey: task.key, message: `task ${task.key} criterion ${criterion.id} requires more passing runs than distinct runs` });
    }
  }
  const onlyArtifactEvidence = task.acceptanceCriteria.length > 0 && task.acceptanceCriteria.every(
    (criterion) => criterion.evidenceTypes.length > 0 && criterion.evidenceTypes.every((type) => type === "artifact")
  );
  if (onlyArtifactEvidence && task.objectiveType !== "artifact_production") {
    errors.push({ code: "task_artifact_only_criterion", taskKey: task.key, message: `task ${task.key} cannot use artifact creation as its sole acceptance basis` });
  }
  if (["high", "destructive"].includes(task.impact.level)) {
    const recoverable = !!task.recovery.strategy;
    const accepted = task.recovery.irreversibilityAccepted && !!task.recovery.irreversibilityRationale;
    if (!recoverable && !accepted) {
      errors.push({ code: "task_recovery", taskKey: task.key, message: `high-impact task ${task.key} requires recovery or an accepted irreversibility rationale` });
    }
    if (recoverable && (!task.recovery.prerequisites.some((item) => item.required) || !task.recovery.finalizers.some((item) => item.mandatory))) {
      errors.push({ code: "task_clean_state", taskKey: task.key, message: `high-impact task ${task.key} requires a known-state prerequisite and mandatory cleanup finalizer` });
    }
  }
  for (const finalizer of task.recovery.finalizers) {
    if (!finalizer.tool) errors.push({ code: "task_recovery_finalizer", taskKey: task.key, message: `task ${task.key} has a cleanup finalizer without a tool` });
    else if (!task.allowedTools.includes(finalizer.tool)) errors.push({ code: "task_recovery_finalizer_tool", taskKey: task.key, message: `task ${task.key} cleanup tool ${finalizer.tool} is not granted` });
  }
  for (const [field, values] of [["inputs", task.inputs], ["expectedOutputs", task.expectedOutputs], ["acceptanceCriteria", task.acceptanceCriteria], ["stopConditions", task.stopConditions]]) {
    if (values.length > limits.maxContractItems) errors.push({ code: "task_contract_limit", taskKey: task.key, message: `task ${task.key} has too many ${field}` });
  }
  return errors;
}

export function validateTaskGraph(tasks, options = {}) {
  const limits = { ...DEFAULT_LIMITS, ...(options.limits || {}) };
  const knownTools = options.knownTools
    ? new Set([...options.knownTools].map((tool) => typeof tool === "string" ? tool : tool?.name).filter(Boolean))
    : null;
  let normalized = [];
  const errors = [];
  if (Array.isArray(tasks)) {
    for (const task of tasks) {
      try {
        normalized.push(normalizeTask(task, options));
      } catch (error) {
        errors.push({ code: "task_contract", taskKey: cleanString(task?.key ?? task?.taskKey ?? task?.id, 64), message: error.message });
      }
    }
  }
  if (!Array.isArray(tasks)) errors.push({ code: "tasks_type", message: "tasks must be an array" });
  if (Array.isArray(tasks) && !tasks.length) errors.push({ code: "tasks_empty", message: "the graph must contain at least one task" });
  if (normalized.length > limits.maxTasks) errors.push({ code: "tasks_limit", message: `the graph exceeds ${limits.maxTasks} tasks` });

  const byKey = new Map();
  for (const task of normalized) {
    if (!TASK_KEY_RE.test(task.key)) errors.push({ code: "task_key", taskKey: task.key, message: `invalid task key: ${task.key || "(empty)"}` });
    if (byKey.has(task.key)) errors.push({ code: "task_duplicate", taskKey: task.key, message: `duplicate task key: ${task.key}` });
    else byKey.set(task.key, task);
    if (!task.title) errors.push({ code: "task_title", taskKey: task.key, message: "task title is required" });
    if (!task.instructions) errors.push({ code: "task_instructions", taskKey: task.key, message: "task instructions are required" });
    if (task.title.length > limits.maxTitleLength) errors.push({ code: "task_title_limit", taskKey: task.key, message: "task title is too long" });
    if (task.instructions.length > limits.maxInstructionsLength) errors.push({ code: "task_instructions_limit", taskKey: task.key, message: "task instructions are too long" });
    if (task.context.length > limits.maxContextLength) errors.push({ code: "task_context_limit", taskKey: task.key, message: "task context is too long" });
    if (task.maxAttempts < 1 || task.maxAttempts > limits.maxAttempts) errors.push({ code: "task_attempts", taskKey: task.key, message: `maxAttempts must be between 1 and ${limits.maxAttempts}` });
    if (task.allowedTools.length > limits.maxToolsPerTask) errors.push({ code: "task_tools_limit", taskKey: task.key, message: "task has too many allowed tools" });
    if (task.resources.length > limits.maxResourcesPerTask) errors.push({ code: "task_resources_limit", taskKey: task.key, message: "task has too many resources" });
    errors.push(...contractErrors(task, limits, options.requireTaskContracts === true));
    if (knownTools) {
      for (const tool of task.allowedTools) {
        if (!knownTools.has(tool)) errors.push({ code: "unknown_tool", taskKey: task.key, tool, message: `unknown tool ${tool} in task ${task.key}` });
      }
    }
  }

  let dependencyCount = 0;
  for (const task of normalized) {
    dependencyCount += task.dependencies.length;
    for (const dependency of task.dependencies) {
      if (dependency === task.key) errors.push({ code: "self_dependency", taskKey: task.key, message: `task ${task.key} depends on itself` });
      const prerequisite = byKey.get(dependency);
      if (!prerequisite) errors.push({ code: "missing_dependency", taskKey: task.key, dependency, message: `task ${task.key} depends on missing task ${dependency}` });
      else if (["rejected", "cancelled"].includes(prerequisite.status) && !["rejected", "cancelled"].includes(task.status)) {
        errors.push({ code: "excluded_dependency", taskKey: task.key, dependency, message: `active task ${task.key} depends on excluded task ${dependency}` });
      }
      if (prerequisite) {
        const contract = task.dependencyContracts.find((item) => item.taskKey === dependency);
        const prerequisiteCriteria = new Set(prerequisite.acceptanceCriteria.map((criterion) => criterion.id));
        for (const criterionId of contract?.requiredCriteria || []) {
          if (!prerequisiteCriteria.has(criterionId)) {
            errors.push({ code: "dependency_criterion", taskKey: task.key, dependency, criterionId, message: `task ${task.key} requires unknown criterion ${criterionId} from ${dependency}` });
          }
        }
      }
    }
  }
  if (dependencyCount > limits.maxDependencies) errors.push({ code: "dependencies_limit", message: `the graph exceeds ${limits.maxDependencies} dependencies` });

  const active = normalized.filter((task) => !["rejected", "cancelled"].includes(task.status));
  const indegree = new Map(active.map((task) => [task.key, 0]));
  const outgoing = new Map(active.map((task) => [task.key, []]));
  for (const task of active) {
    for (const dependency of task.dependencies) {
      if (!indegree.has(dependency)) continue;
      indegree.set(task.key, indegree.get(task.key) + 1);
      outgoing.get(dependency).push(task.key);
    }
  }
  const queue = [...indegree.entries()].filter(([, degree]) => degree === 0).map(([key]) => key).sort();
  const order = [];
  while (queue.length) {
    const key = queue.shift();
    order.push(key);
    for (const dependent of outgoing.get(key) || []) {
      const degree = indegree.get(dependent) - 1;
      indegree.set(dependent, degree);
      if (degree === 0) {
        queue.push(dependent);
        queue.sort();
      }
    }
  }
  if (order.length !== active.length) {
    const cycleKeys = [...indegree.entries()].filter(([, degree]) => degree > 0).map(([key]) => key).sort();
    errors.push({ code: "cycle", taskKeys: cycleKeys, message: `task graph contains a cycle involving: ${cycleKeys.join(", ")}` });
  }

  return { valid: errors.length === 0, errors, tasks: normalized, order };
}

export function assertValidTaskGraph(tasks, options = {}) {
  const result = validateTaskGraph(tasks, options);
  if (!result.valid) {
    const error = new Error(result.errors.map((item) => item.message).join("; "));
    error.code = "INVALID_TASK_GRAPH";
    error.validationErrors = result.errors;
    throw error;
  }
  return result;
}

export function applyTaskGraphPatch(tasks, patch, options = {}) {
  const current = new Map((tasks || []).map((task) => [task.key, structuredClone(task)]));
  const remove = uniqueStrings(patch?.remove, 64);
  for (const key of remove) {
    const task = current.get(key);
    if (task && ["running", "succeeded", "failed"].includes(task.status)) {
      const error = new Error(`cannot remove terminal or running task ${key}`);
      error.code = "IMMUTABLE_TASK";
      throw error;
    }
    current.delete(key);
  }
  for (const update of patch?.update || []) {
    const key = update?.key ?? update?.taskKey;
    const existing = current.get(key);
    if (!existing) throw Object.assign(new Error(`task not found: ${key}`), { code: "TASK_NOT_FOUND" });
    if (["running", "succeeded", "failed"].includes(existing.status)) {
      throw Object.assign(new Error(`cannot update terminal or running task ${key}`), { code: "IMMUTABLE_TASK" });
    }
    current.set(key, { ...existing, ...update, key });
  }
  for (const task of patch?.add || []) {
    const key = task?.key ?? task?.taskKey ?? task?.id;
    if (current.has(key)) throw Object.assign(new Error(`duplicate task key: ${key}`), { code: "TASK_EXISTS" });
    current.set(key, task);
  }
  return assertValidTaskGraph([...current.values()], options);
}
