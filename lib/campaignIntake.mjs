const CAMPAIGN_MODES = new Set(["real", "synthetic", "unspecified"]);
const TARGET_OUTCOMES = new Set([
  "orientation",
  "applicability",
  "reachability",
  "crash_reproducer",
  "root_cause",
  "exploitability_assessment",
]);
const QUESTION_TYPES = new Set([
  "text", "single_choice", "multiple_choice", "yes_no", "reference", "reference_or_attachment",
  "version", "attachment",
]);
const CLAIM_TYPES = new Set(["input_fact", "observation", "inference", "hypothesis", "assumption"]);
const CLAIM_STATUSES = new Set(["supported", "contested", "superseded", "refuted", "unverified"]);
const CLAIM_SCOPES = new Set(["real_target", "synthetic_scenario", "unspecified"]);
const CLAIM_SOURCE_TYPES = new Set(["campaign_input", "answer", "device_snapshot", "artifact", "task_result", "external_source", "legacy_unknown"]);
const CONFIDENCE_LEVELS = new Set(["low", "medium", "high"]);
const IMPACT_LEVELS = new Set(["none", "low", "medium", "high", "destructive"]);

import { normalizeControlRequirements, normalizeReproducibilityRequirement } from "./campaignControls.mjs";

const RESEARCH_FIELDS = Object.freeze({
  references: { kind: "list", maxItems: 20, maxLength: 2_000 },
  sourceMaterial: { kind: "text", maxLength: 50_000 },
  affectedVersions: { kind: "text", maxLength: 2_000 },
  fixedVersions: { kind: "text", maxLength: 2_000 },
  knownComponent: { kind: "text", maxLength: 2_000 },
  existingEvidence: { kind: "text", maxLength: 20_000 },
  scopeConstraints: { kind: "text", maxLength: 10_000 },
  disruptionAllowance: { kind: "text", maxLength: 2_000 },
  recoveryExpectations: { kind: "text", maxLength: 10_000 },
});

const DEVICE_SNAPSHOT_FIELDS = [
  "id", "name", "type", "os", "osVersion", "flavor", "state", "product", "model", "version",
  "build", "buildVersion", "platform", "architecture", "arch",
];

function fail(message) {
  const error = new Error(message);
  error.code = "INVALID_PLANNING_RESULT";
  return error;
}

function text(value, maxLength, { required = false, field = "value" } = {}) {
  const result = typeof value === "string" ? value.trim() : "";
  if (required && !result) throw fail(`${field} is required`);
  if (result.length > maxLength) throw fail(`${field} exceeds ${maxLength} characters`);
  return result;
}

function stringList(value, { maxItems = 50, maxLength = 2_000, field = "values" } = {}) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw fail(`${field} must be an array`);
  if (value.length > maxItems) throw fail(`${field} exceeds ${maxItems} items`);
  return [...new Set(value.map((item, index) => text(item, maxLength, { required: true, field: `${field}[${index}]` })) )];
}

function enumValue(value, allowed, fallback, field) {
  if (value == null || value === "") return fallback;
  if (!allowed.has(value)) throw fail(`${field} is invalid`);
  return value;
}

export function normalizeResearchMaterial(value = {}) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const result = {};
  for (const [field, definition] of Object.entries(RESEARCH_FIELDS)) {
    const raw = source[field];
    result[field] = definition.kind === "list"
      ? stringList(raw, { ...definition, field })
      : text(raw, definition.maxLength, { field });
  }
  return result;
}

export function normalizeDeviceSnapshot(instance) {
  if (!instance || typeof instance !== "object" || Array.isArray(instance)) return {};
  const snapshot = {};
  for (const field of DEVICE_SNAPSHOT_FIELDS) {
    const value = instance[field];
    if (["string", "number", "boolean"].includes(typeof value)) {
      const normalized = String(value).trim();
      if (normalized) snapshot[field] = normalized.slice(0, 2_000);
    }
  }
  return snapshot;
}

export function normalizeCampaignIntake(input = {}) {
  const researchSource = input.researchMaterial ?? input.inputs ?? input.research ?? {};
  return {
    campaignMode: enumValue(input.campaignMode ?? input.campaign_mode, CAMPAIGN_MODES, "unspecified", "campaignMode"),
    targetOutcome: enumValue(input.targetOutcome ?? input.target_outcome, TARGET_OUTCOMES, null, "targetOutcome"),
    researchMaterial: normalizeResearchMaterial(researchSource),
    resolveReferences: input.resolveReferences === true || input.resolve_references === true,
    deviceSnapshot: normalizeDeviceSnapshot(input.deviceSnapshot ?? input.device_snapshot),
  };
}

function normalizeQuestion(question, index) {
  if (!question || typeof question !== "object" || Array.isArray(question)) throw fail(`questions[${index}] must be an object`);
  const key = text(question.key, 64, { required: true, field: `questions[${index}].key` });
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(key)) throw fail(`questions[${index}].key is invalid`);
  return {
    key,
    prompt: text(question.prompt, 4_000, { required: true, field: `questions[${index}].prompt` }),
    reason: text(question.reason, 4_000, { field: `questions[${index}].reason` }),
    type: enumValue(question.type, QUESTION_TYPES, "text", `questions[${index}].type`),
    options: stringList(question.options, { maxItems: 20, maxLength: 500, field: `questions[${index}].options` }),
    blocking: question.blocking !== false,
    resolves: stringList(question.resolves, { maxItems: 20, maxLength: 128, field: `questions[${index}].resolves` }),
  };
}

export function normalizeCampaignQuestions(value) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw fail("questions must be an array");
  if (value.length > 20) throw fail("questions exceeds 20 items");
  const questions = new Map();
  for (const question of value.map(normalizeQuestion)) {
    if (!questions.has(question.key)) questions.set(question.key, question);
  }
  return [...questions.values()];
}

function normalizeAnswerValue(value, question, field) {
  if (question.type === "yes_no") {
    if (typeof value !== "boolean") throw fail(`${field} must be true or false`);
    return value;
  }
  if (question.type === "multiple_choice") {
    const selected = stringList(value, { maxItems: 20, maxLength: 500, field });
    if (!selected.length) throw fail(`${field} requires at least one selection`);
    if (selected.some((item) => !question.options.includes(item))) throw fail(`${field} contains an invalid option`);
    return selected;
  }
  const result = text(value, 20_000, { required: true, field });
  if (question.type === "single_choice" && !question.options.includes(result)) throw fail(`${field} contains an invalid option`);
  return result;
}

export function normalizeCampaignAnswers(value, questions) {
  if (!Array.isArray(value) || value.length === 0) throw fail("answers must be a non-empty array");
  if (value.length > 20) throw fail("answers exceeds 20 items");
  const byKey = new Map((Array.isArray(questions) ? questions : []).map((question) => [question.key, question]));
  const answers = new Map();
  value.forEach((answer, index) => {
    if (!answer || typeof answer !== "object" || Array.isArray(answer)) throw fail(`answers[${index}] must be an object`);
    const questionKey = text(answer.questionKey ?? answer.question_key, 64, { required: true, field: `answers[${index}].questionKey` });
    const question = byKey.get(questionKey);
    if (!question) throw fail(`answers[${index}] references unknown question ${questionKey}`);
    if (answers.has(questionKey)) throw fail(`answers contains duplicate question ${questionKey}`);
    answers.set(questionKey, {
      questionKey,
      value: normalizeAnswerValue(answer.value, question, `answers[${index}].value`),
    });
  });
  return [...answers.values()];
}

function normalizeSource(source, index, claimIndex) {
  if (!source || typeof source !== "object" || Array.isArray(source)) throw fail(`claims[${claimIndex}].sources[${index}] must be an object`);
  return {
    type: enumValue(source.type, CLAIM_SOURCE_TYPES, null, `claims[${claimIndex}].sources[${index}].type`),
    id: text(source.id, 256, { required: true, field: `claims[${claimIndex}].sources[${index}].id` }),
  };
}

function normalizeClaim(claim, index) {
  if (!claim || typeof claim !== "object" || Array.isArray(claim)) throw fail(`claims[${index}] must be an object`);
  const sources = claim.sources == null ? [] : claim.sources;
  if (!Array.isArray(sources) || sources.length > 20) throw fail(`claims[${index}].sources must contain at most 20 items`);
  const normalized = {
    id: text(claim.id, 128, { required: true, field: `claims[${index}].id` }),
    type: enumValue(claim.type, CLAIM_TYPES, "hypothesis", `claims[${index}].type`),
    text: text(claim.text, 10_000, { required: true, field: `claims[${index}].text` }),
    status: enumValue(claim.status, CLAIM_STATUSES, "unverified", `claims[${index}].status`),
    confidence: enumValue(claim.confidence, CONFIDENCE_LEVELS, "medium", `claims[${index}].confidence`),
    scope: enumValue(claim.scope, CLAIM_SCOPES, "unspecified", `claims[${index}].scope`),
    sources: [...new Map(sources.map((source, sourceIndex) => {
      const normalized = normalizeSource(source, sourceIndex, index);
      return [`${normalized.type}:${normalized.id}`, normalized];
    })).values()],
  };
  if (normalized.status === "supported" && normalized.sources.length === 0) throw fail(`claims[${index}] supported claims require a source`);
  return normalized;
}

export function validateClaimSources(claims, sourceExists, { campaignMode = "unspecified" } = {}) {
  for (const claim of Array.isArray(claims) ? claims : []) {
    if (campaignMode === "synthetic" && claim.scope === "real_target" && claim.status === "supported") {
      throw fail(`claim ${claim.id} cannot present a synthetic premise as real-target validation`);
    }
    for (const source of claim.sources || []) {
      if (!sourceExists(source)) throw fail(`claim ${claim.id} references unknown ${source.type} source ${source.id}`);
    }
    if (claim.status === "supported" && claim.sources.every((source) => source.type === "legacy_unknown")) {
      throw fail(`claim ${claim.id} cannot be supported only by legacy unknown provenance`);
    }
  }
  return claims;
}

function normalizeClaims(value) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw fail("claims must be an array");
  if (value.length > 100) throw fail("claims exceeds 100 items");
  const claims = value.map(normalizeClaim);
  if (new Set(claims.map((claim) => claim.id)).size !== claims.length) throw fail("claim ids must be unique");
  return claims;
}

function normalizeCampaignCriterion(value, index) {
  if (typeof value === "string") {
    const description = text(value, 5_000, { required: true, field: `campaignSuccessCriteria[${index}]` });
    return { id: `campaign-criterion-${index + 1}`, description, measurement: description, required: true };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw fail(`campaignSuccessCriteria[${index}] must be a string or object`);
  const criterion = {
    id: text(value.id ?? value.key, 128, { required: true, field: `campaignSuccessCriteria[${index}].id` }),
    description: text(value.description ?? value.criterion, 5_000, { required: true, field: `campaignSuccessCriteria[${index}].description` }),
    measurement: text(value.measurement ?? value.measure, 5_000, { required: true, field: `campaignSuccessCriteria[${index}].measurement` }),
    required: value.required !== false,
  };
  const reproducibility = normalizeReproducibilityRequirement(value.reproducibility);
  if (reproducibility) criterion.reproducibility = reproducibility;
  return criterion;
}

function normalizeCampaignCriteria(value) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw fail("campaignSuccessCriteria must be an array");
  if (value.length > 100) throw fail("campaignSuccessCriteria exceeds 100 items");
  const criteria = value.map(normalizeCampaignCriterion);
  if (new Set(criteria.map((criterion) => criterion.id)).size !== criteria.length) throw fail("campaign success criterion ids must be unique");
  return criteria;
}

function normalizeStage(value, index) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw fail(`stages[${index}] must be an object`);
  return {
    key: text(value.key, 64, { required: true, field: `stages[${index}].key` }),
    purpose: text(value.purpose, 5_000, { required: true, field: `stages[${index}].purpose` }),
    entryCriteria: stringList(value.entryCriteria ?? value.entry_criteria, { maxItems: 50, maxLength: 5_000, field: `stages[${index}].entryCriteria` }),
    exitCriteria: stringList(value.exitCriteria ?? value.exit_criteria, { maxItems: 50, maxLength: 5_000, field: `stages[${index}].exitCriteria` }),
    maxImpact: enumValue(value.maxImpact ?? value.max_impact, IMPACT_LEVELS, "low", `stages[${index}].maxImpact`),
    checkpointAfter: value.checkpointAfter === true || value.checkpoint_after === true,
  };
}

function normalizeStages(value, tasks) {
  if (value == null || (Array.isArray(value) && value.length === 0)) {
    return tasks.length ? [{ key: "execution", purpose: "Execute the approved campaign graph", entryCriteria: [], exitCriteria: [], maxImpact: "destructive", checkpointAfter: false }] : [];
  }
  if (!Array.isArray(value)) throw fail("stages must be an array");
  if (value.length > 50) throw fail("stages exceeds 50 items");
  const stages = value.map(normalizeStage);
  if (new Set(stages.map((stage) => stage.key)).size !== stages.length) throw fail("stage keys must be unique");
  return stages;
}

function normalizeMethodology(value) {
  if (value == null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw fail("methodology must be an object");
  return {
    key: text(value.key, 64, { required: true, field: "methodology.key" }),
    name: text(value.name, 200, { required: true, field: "methodology.name" }),
    version: text(String(value.version || ""), 64, { required: true, field: "methodology.version" }),
    selection: text(value.selection, 64, { field: "methodology.selection" }),
    requestedKey: text(value.requestedKey, 64, { field: "methodology.requestedKey" }) || null,
    candidateKey: text(value.candidateKey, 64, { field: "methodology.candidateKey" }) || null,
    classificationReason: text(value.classificationReason, 2_000, { field: "methodology.classificationReason" }),
    supportedOutcomes: stringList(value.supportedOutcomes, { maxItems: 20, maxLength: 128, field: "methodology.supportedOutcomes" }),
    requiredInputs: stringList(value.requiredInputs, { maxItems: 50, maxLength: 1_000, field: "methodology.requiredInputs" }),
    requiredControls: normalizeControlRequirements(value.requiredControls),
    stageTemplate: Array.isArray(value.stageTemplate) ? value.stageTemplate.slice(0, 50) : [],
    qualityRules: stringList(value.qualityRules, { maxItems: 50, maxLength: 2_000, field: "methodology.qualityRules" }),
    toolPolicyHints: stringList(value.toolPolicyHints, { maxItems: 50, maxLength: 2_000, field: "methodology.toolPolicyHints" }),
  };
}

export function normalizePlanningResult(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw fail("planning result must be an object");
  const legacy = value.disposition == null && Array.isArray(value.tasks);
  const disposition = enumValue(value.disposition, new Set(["ready", "needs_input", "unsupported"]), legacy ? "ready" : null, "disposition");
  if (!disposition) throw fail("disposition is required");
  const tasks = value.tasks == null ? [] : value.tasks;
  if (!Array.isArray(tasks)) throw fail("tasks must be an array");
  const questions = normalizeCampaignQuestions(value.questions);
  const assumptions = stringList(value.assumptions, { maxItems: 100, maxLength: 5_000, field: "assumptions" });
  const limitations = stringList(value.limitations, { maxItems: 100, maxLength: 5_000, field: "limitations" });
  const unsupportedReason = text(value.unsupportedReason ?? value.unsupported_reason, 10_000, { field: "unsupportedReason" });
  if (disposition === "ready" && tasks.length === 0) throw fail("ready planning results require at least one task");
  if (disposition === "needs_input" && !questions.some((question) => question.blocking)) throw fail("needs_input requires at least one blocking question");
  if (disposition !== "ready" && tasks.length > 0) throw fail(`${disposition} planning results cannot contain executable tasks`);
  if (disposition === "unsupported" && !unsupportedReason && limitations.length === 0) throw fail("unsupported requires a reason or limitation");
  const stages = normalizeStages(value.stages, tasks);
  const stageKeys = new Set(stages.map((stage) => stage.key));
  const stagedTasks = tasks.map((task, index) => {
    const stageKey = task?.stageKey ?? task?.stage_key ?? stages[0]?.key;
    if (stageKey && !stageKeys.has(stageKey)) throw fail(`tasks[${index}] references unknown stage ${stageKey}`);
    return stageKey ? { ...task, stageKey } : task;
  });
  return {
    disposition,
    campaignMode: enumValue(value.campaignMode ?? value.campaign_mode, CAMPAIGN_MODES, "unspecified", "campaignMode"),
    questions,
    claims: normalizeClaims(value.claims),
    assumptions,
    limitations,
    campaignSuccessCriteria: normalizeCampaignCriteria(value.campaignSuccessCriteria ?? value.campaign_success_criteria),
    stages,
    methodology: normalizeMethodology(value.methodology),
    unsupportedReason,
    tasks: stagedTasks,
  };
}
