import {
  CAMPAIGN_QUALITY_CONTRACT_VERSION,
  CAMPAIGN_QUALITY_SCORING_VERSION,
  CAMPAIGN_SEMANTIC_VALIDATOR_VERSION,
} from "./campaignQuality.mjs";
import { buildToolCapabilityCatalog } from "./toolCapabilities.mjs";

export const CAMPAIGN_EXPORT_V1_SCHEMA = "corellium-buddy/campaign-export@1";
export const CAMPAIGN_EXPORT_V2_SCHEMA = "corellium-buddy/campaign-export@2";

const SUPPORTED_SCHEMAS = new Map([
  [CAMPAIGN_EXPORT_V1_SCHEMA, 1],
  [CAMPAIGN_EXPORT_V2_SCHEMA, 2],
]);
const OMITTED_CATEGORIES = Object.freeze([
  "credentials",
  "authorization_headers",
  "owner_identity",
  "live_resource_leases",
  "raw_events",
  "raw_tool_input_history",
  "request_headers",
  "response_headers",
  "dns_answers",
  "network_credentials",
]);
const SENSITIVE_KEYS = new Set([
  "apikey",
  "authorization",
  "bearer",
  "cookie",
  "cookies",
  "credential",
  "credentials",
  "headers",
  "owneridentity",
  "password",
  "privatekey",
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
    || normalized.endsWith("privatekey")
    || normalized.endsWith("secret")
    || normalized.endsWith("token");
}

function reviewValue(value, seen = new WeakSet()) {
  if (value == null || ["number", "boolean"].includes(typeof value)) return value;
  if (typeof value === "string") {
    return /(?:^|\s)bearer\s+[a-z0-9._~+/=-]+(?:\s|$)/i.test(value) ? "[redacted bearer token]" : value;
  }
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
    cleanupStatus: attempt.cleanupStatus || "not_required",
    cleanup: reviewValue(attempt.cleanup),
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
    outcome: result.outcome || "legacy_unknown",
    acceptanceChecks: reviewValue(result.acceptanceChecks || []),
    recommendedDisposition: result.recommendedDisposition || (result.outcome === "satisfied" ? "continue" : "checkpoint"),
    completionMode: result.completionMode || "legacy",
    summary: result.summary,
    findings: reviewValue(result.findings || []),
    runEvidence: reviewValue(result.runEvidence || []),
    artifacts: reviewValue(result.artifacts || []),
    limitations: reviewValue(result.limitations || []),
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
    contractVersion: task.contractVersion || 0,
    objective: task.objective || "",
    objectiveType: task.objectiveType || "investigation",
    stageKey: task.stageKey || null,
    inputs: reviewValue(task.inputs || []),
    expectedOutputs: reviewValue(task.expectedOutputs || []),
    acceptanceCriteria: reviewValue(task.acceptanceCriteria || []),
    stopConditions: reviewValue(task.stopConditions || []),
    impact: reviewValue(task.impact || {}),
    recovery: reviewValue(task.recovery || {}),
    evidenceRetention: reviewValue(task.evidenceRetention || {}),
    budgets: reviewValue(task.budgets || {}),
    priority: task.priority,
    status: task.status,
    dependencies: reviewValue(task.dependencies || []),
    dependencyContracts: reviewValue(task.dependencyContracts || []),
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
    methodology: reviewValue(checkpoint.methodology),
    usage: reviewValue(checkpoint.usage),
    error: checkpoint.error,
    createdAt: checkpoint.createdAt,
    startedAt: checkpoint.startedAt,
    endedAt: checkpoint.endedAt,
  };
}

function qualityTask(task) {
  return {
    key: task.key,
    title: task.title,
    instructions: task.instructions,
    context: task.context || "",
    contractVersion: task.contractVersion || 0,
    objective: task.objective || "",
    objectiveType: task.objectiveType || "investigation",
    stageKey: task.stageKey || null,
    inputs: reviewValue(task.inputs || []),
    expectedOutputs: reviewValue(task.expectedOutputs || []),
    acceptanceCriteria: reviewValue(task.acceptanceCriteria || []),
    stopConditions: reviewValue(task.stopConditions || []),
    impact: reviewValue(task.impact || {}),
    recovery: reviewValue(task.recovery || {}),
    evidenceRetention: reviewValue(task.evidenceRetention || {}),
    budgets: reviewValue(task.budgets || {}),
    dependencies: reviewValue(task.dependencies || []),
    dependencyContracts: reviewValue(task.dependencyContracts || []),
    resources: reviewValue(task.resources || []),
    allowedTools: reviewValue(task.allowedTools || []),
  };
}

function qualityRecomputation(campaign, toolDefs) {
  const definitions = Array.isArray(toolDefs) ? toolDefs : [];
  const byName = new Map(definitions.map((tool) => [tool?.name, tool]));
  for (const name of (campaign.tasks || []).flatMap((task) => task.allowedTools || [])) {
    if (!byName.has(name)) byName.set(name, { name, description: name, input_schema: {} });
  }
  return reviewValue({
    validator: {
      qualityContractVersion: CAMPAIGN_QUALITY_CONTRACT_VERSION,
      semanticValidatorVersion: CAMPAIGN_SEMANTIC_VALIDATOR_VERSION,
      scoringVersion: CAMPAIGN_QUALITY_SCORING_VERSION,
    },
    campaign: {
      campaignMode: campaign.campaignMode,
      targetOutcome: campaign.targetOutcome,
      methodology: campaign.methodology,
      externalSources: campaign.externalSources || [],
      currentStageKey: campaign.currentStageKey || null,
      revision: campaign.revision,
      waivers: campaign.waivers || [],
    },
    plan: {
      campaignMode: campaign.campaignMode,
      targetOutcome: campaign.targetOutcome,
      methodology: campaign.methodology,
      externalSources: campaign.externalSources || [],
      currentStageKey: campaign.currentStageKey || null,
      claims: campaign.claims || [],
      assumptions: campaign.assumptions || [],
      limitations: campaign.limitations || [],
      campaignSuccessCriteria: campaign.campaignSuccessCriteria || [],
      stages: campaign.stages || [],
      waivers: campaign.waivers || [],
      tasks: (campaign.tasks || []).map(qualityTask),
    },
    capabilityCatalog: buildToolCapabilityCatalog([...byName.values()]),
  });
}

export function campaignExportVersion(value) {
  const schema = typeof value === "string" ? value : value?.schema;
  return SUPPORTED_SCHEMAS.get(schema) || null;
}

export function parseCampaignExport(value) {
  const document = typeof value === "string" ? JSON.parse(value) : value;
  if (!document || typeof document !== "object" || Array.isArray(document)) {
    throw new TypeError("campaign export must be an object");
  }
  const version = campaignExportVersion(document);
  if (!version) throw new Error(`Unsupported campaign export schema ${document.schema || "(missing)"}`);
  if (!document.campaign || typeof document.campaign !== "object" || Array.isArray(document.campaign)) {
    throw new Error("campaign export is missing campaign data");
  }
  return { ...document, version };
}

export function buildCampaignExport(campaign, { exportedAt = Date.now(), toolDefs = [] } = {}) {
  if (!campaign || typeof campaign !== "object") throw new TypeError("campaign is required");
  return {
    schema: CAMPAIGN_EXPORT_V2_SCHEMA,
    exportedAt: new Date(exportedAt).toISOString(),
    redaction: {
      policy: "corellium-buddy/campaign-export-redaction@1",
      recursiveSensitiveKeys: true,
      omittedCategories: [...OMITTED_CATEGORIES],
    },
    qualityRecomputation: qualityRecomputation(campaign, toolDefs),
    campaign: {
      id: campaign.id,
      instanceId: campaign.instanceId,
      objective: campaign.objective,
      status: campaign.status,
      disposition: campaign.disposition,
      campaignMode: campaign.campaignMode,
      targetOutcome: campaign.targetOutcome,
      researchMaterial: reviewValue(campaign.researchMaterial || {}),
      resolveReferences: campaign.resolveReferences === true,
      externalSources: reviewValue(campaign.externalSources || []),
      deviceSnapshot: reviewValue(campaign.deviceSnapshot || {}),
      questions: reviewValue(campaign.questions || []),
      answers: reviewValue(campaign.answers || []),
      claims: reviewValue(campaign.claims || []),
      assumptions: reviewValue(campaign.assumptions || []),
      limitations: reviewValue(campaign.limitations || []),
      campaignSuccessCriteria: reviewValue(campaign.campaignSuccessCriteria || []),
      methodology: reviewValue(campaign.methodology),
      waivers: reviewValue(campaign.waivers || []),
      controlState: reviewValue(campaign.controlState || null),
      methodologyRequestedKey: campaign.methodologyRequestedKey || null,
      stages: reviewValue(campaign.stages || []),
      currentStageKey: campaign.currentStageKey || null,
      approvedImpact: campaign.approvedImpact || null,
      approvalStageKey: campaign.approvalStageKey || null,
      unsupportedReason: campaign.unsupportedReason,
      revision: campaign.revision,
      checkpointThreshold: campaign.checkpointThreshold,
      completionsSinceCheckpoint: campaign.completionsSinceCheckpoint,
      summary: campaign.summary,
      keyFindings: reviewValue(campaign.keyFindings || []),
      validationErrors: reviewValue(campaign.validationErrors || []),
      quality: reviewValue(campaign.quality || null),
      generation: reviewValue(campaign.generation || null),
      planRevisions: reviewValue(campaign.planRevisions || []),
      warningAcknowledgements: reviewValue(campaign.warningAcknowledgements || []),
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
