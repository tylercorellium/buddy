const EXPORT_SCHEMA = "corellium-buddy/campaign-export@1";

const SENSITIVE_KEYS = new Set([
  "apikey",
  "authorization",
  "cookie",
  "cookies",
  "credential",
  "credentials",
  "headers",
  "owneridentity",
  "password",
  "secret",
  "token",
]);

function normalizedKey(key) {
  return String(key).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isSensitiveKey(key) {
  const normalized = normalizedKey(key);
  return SENSITIVE_KEYS.has(normalized)
    || normalized.endsWith("apikey")
    || normalized.endsWith("credential")
    || normalized.endsWith("password")
    || normalized.endsWith("secret")
    || normalized.endsWith("token");
}

function reviewValue(value, seen = new WeakSet()) {
  if (value == null || ["string", "number", "boolean"].includes(typeof value)) return value;
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[circular]";
  seen.add(value);
  if (Array.isArray(value)) {
    const result = value.map((item) => reviewValue(item, seen));
    seen.delete(value);
    return result;
  }
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (!isSensitiveKey(key)) result[key] = reviewValue(item, seen);
  }
  seen.delete(value);
  return result;
}

function attemptExport(attempt) {
  return {
    id: attempt.id,
    number: attempt.number,
    status: attempt.status,
    model: attempt.model,
    error: attempt.error,
    usage: reviewValue(attempt.usage),
    createdAt: attempt.createdAt,
    startedAt: attempt.startedAt,
    endedAt: attempt.endedAt,
  };
}

function resultExport(result) {
  if (!result) return null;
  return {
    id: result.id,
    attemptId: result.attemptId,
    summary: result.summary,
    findings: reviewValue(result.findings || []),
    artifacts: reviewValue(result.artifacts || []),
    details: reviewValue(result.details),
    createdAt: result.createdAt,
  };
}

function taskExport(task) {
  return {
    id: task.id,
    key: task.key,
    title: task.title,
    instructions: task.instructions,
    context: task.context || "",
    priority: task.priority,
    status: task.status,
    dependencies: reviewValue(task.dependencies || []),
    resources: reviewValue(task.resources || []),
    allowedTools: reviewValue(task.allowedTools || []),
    maxAttempts: task.maxAttempts,
    attemptCount: task.attemptCount,
    attempts: (task.attempts || []).map(attemptExport),
    result: resultExport(task.result),
    error: task.error,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    startedAt: task.startedAt,
    endedAt: task.endedAt,
  };
}

function checkpointExport(checkpoint) {
  return {
    id: checkpoint.id,
    sequence: checkpoint.sequence,
    trigger: checkpoint.trigger,
    status: checkpoint.status,
    baseRevision: checkpoint.baseRevision,
    graphRevision: checkpoint.graphRevision,
    input: reviewValue(checkpoint.input),
    output: reviewValue(checkpoint.output),
    usage: reviewValue(checkpoint.usage),
    error: checkpoint.error,
    createdAt: checkpoint.createdAt,
    startedAt: checkpoint.startedAt,
    endedAt: checkpoint.endedAt,
  };
}

export function buildCampaignExport(campaign, { exportedAt = Date.now() } = {}) {
  if (!campaign || typeof campaign !== "object") throw new TypeError("campaign is required");
  return {
    schema: EXPORT_SCHEMA,
    exportedAt: new Date(exportedAt).toISOString(),
    campaign: {
      id: campaign.id,
      instanceId: campaign.instanceId,
      objective: campaign.objective,
      status: campaign.status,
      revision: campaign.revision,
      checkpointThreshold: campaign.checkpointThreshold,
      completionsSinceCheckpoint: campaign.completionsSinceCheckpoint,
      summary: campaign.summary,
      keyFindings: reviewValue(campaign.keyFindings || []),
      validationErrors: reviewValue(campaign.validationErrors || []),
      error: campaign.error,
      tasks: (campaign.tasks || []).map(taskExport),
      checkpoints: (campaign.checkpoints || []).map(checkpointExport),
      createdAt: campaign.createdAt,
      updatedAt: campaign.updatedAt,
      approvedAt: campaign.approvedAt,
      endedAt: campaign.endedAt,
      lastCheckpointAt: campaign.lastCheckpointAt,
    },
  };
}

export function serializeCampaignExport(campaign, options) {
  return `${JSON.stringify(buildCampaignExport(campaign, options), null, 2)}\n`;
}
