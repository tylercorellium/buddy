const TASK_KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const CAMPAIGN_STATUSES = new Set([
  "planning", "awaiting_approval", "running", "checkpointing",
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
  maxTitleLength: 200,
  maxInstructionsLength: 20_000,
  maxContextLength: 20_000,
  maxAttempts: 10,
});

function cleanString(value, maxLength) {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length <= maxLength ? text : text.slice(0, maxLength);
}

function uniqueStrings(values, maxLength = 256) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.filter((value) => typeof value === "string").map((value) => value.trim()).filter(Boolean))]
    .map((value) => value.slice(0, maxLength));
}

function normalizeResource(resource) {
  if (typeof resource === "string") return { key: resource.trim(), mode: "shared" };
  return {
    key: cleanString(resource?.key ?? resource?.resourceKey, 256),
    mode: resource?.mode === "exclusive" ? "exclusive" : "shared",
  };
}

export function normalizeTask(task, { instanceId } = {}) {
  const key = cleanString(task?.key ?? task?.taskKey ?? task?.id, 64);
  const allowedTools = uniqueStrings(task?.allowedTools ?? task?.allowed_tools, 256);
  const dependencies = uniqueStrings(task?.dependencies ?? task?.dependsOn ?? task?.depends_on, 64);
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
  return {
    key,
    title: cleanString(task?.title || key, 200),
    instructions: cleanString(task?.instructions ?? task?.taskDescription ?? task?.task_description, 20_000),
    context: cleanString(task?.context, 20_000),
    priority: Number.isSafeInteger(Number(task?.priority)) ? Number(task.priority) : 0,
    status: TASK_STATUSES.has(task?.status) ? task.status : "draft",
    allowedTools,
    dependencies,
    resources: [...resourceMap.values()].sort((a, b) => a.key.localeCompare(b.key)),
    maxAttempts: Number.isSafeInteger(Number(task?.maxAttempts ?? task?.max_attempts))
      ? Number(task?.maxAttempts ?? task?.max_attempts)
      : 2,
  };
}

export function validateTaskGraph(tasks, options = {}) {
  const limits = { ...DEFAULT_LIMITS, ...(options.limits || {}) };
  const knownTools = options.knownTools
    ? new Set([...options.knownTools].map((tool) => typeof tool === "string" ? tool : tool?.name).filter(Boolean))
    : null;
  const normalized = Array.isArray(tasks)
    ? tasks.map((task) => normalizeTask(task, options))
    : [];
  const errors = [];
  if (!Array.isArray(tasks)) errors.push({ code: "tasks_type", message: "tasks must be an array" });
  if (!normalized.length) errors.push({ code: "tasks_empty", message: "the graph must contain at least one task" });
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
