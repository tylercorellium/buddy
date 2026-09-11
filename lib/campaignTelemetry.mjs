import {
  CAMPAIGN_QUALITY_CONTRACT_VERSION,
  CAMPAIGN_QUALITY_DIMENSIONS,
  CAMPAIGN_QUALITY_SCORING_VERSION,
  CAMPAIGN_SEMANTIC_VALIDATOR_VERSION,
} from "./campaignQuality.mjs";
import {
  CAMPAIGN_CHECKPOINT_PROMPT_VERSION,
  CAMPAIGN_CRITIC_PROMPT_VERSION,
  CAMPAIGN_PLANNER_PROMPT_VERSION,
} from "./campaignOrchestrator.mjs";

export const CAMPAIGN_TELEMETRY_SCHEMA_VERSION = "1";
export const CAMPAIGN_TELEMETRY_RETENTION_DAYS = 30;
export const CAMPAIGN_TELEMETRY_MAX_ROWS = 20_000;

const EVENT_TYPES = new Set([
  "campaign_readiness_decided",
  "campaign_question_answered",
  "campaign_quality_evaluated",
  "campaign_approval_blocked",
  "campaign_stage_advanced",
  "task_outcome_recorded",
  "campaign_cleanup_state",
]);
const DISPOSITIONS = new Set(["ready", "needs_input", "unsupported"]);
const CAMPAIGN_MODES = new Set(["real", "synthetic", "unspecified"]);
const QUALITY_STATUSES = new Set(["passed", "warnings", "blocked", "not_evaluated"]);
const QUESTION_TYPES = new Set([
  "text", "single_choice", "multiple_choice", "yes_no", "reference",
  "reference_or_attachment", "version", "attachment", "mixed", "unknown",
]);
const CRITIC_STATUSES = new Set(["completed", "failed", "not_run", "unknown"]);
const COUNT_BUCKETS = new Set(["0", "1", "2-3", "4-10", "11+"]);
const DURATION_BUCKETS = new Set(["under_1m", "1m-10m", "10m-1h", "1h-1d", "1d+"]);
const SCORE_BANDS = new Set(["0-49", "50-74", "75-89", "90-100", "unknown"]);
const IMPACTS = new Set(["none", "low", "medium", "high", "destructive", "unknown"]);
const IMPACT_DELTAS = new Set(["decreased", "unchanged", "increased", "unknown"]);
const OUTCOMES = new Set(["satisfied", "inconclusive", "blocked", "failed", "legacy_unknown"]);
const COMPLETION_MODES = new Set(["explicit", "fallback", "legacy", "unknown"]);
const CLEANUP_STATUSES = new Set(["pending", "running", "succeeded", "failed", "not_required", "unknown"]);
const EVIDENCE_PROFILES = new Set(["none", "user_only", "device", "external", "artifact", "mixed"]);
const METHODOLOGIES = new Set([
  "general-investigation", "cve-reproduction", "crypto-analysis", "kernel-debugging",
  "network-analysis", "reverse-engineering", "ui-automation", "legacy-unclassified", "other", "none",
]);
const BLOCKER_CATEGORIES = new Set([
  "lifecycle", "disposition", "graph", "quality", "control", "warning",
  "critic", "credential", "approval_scope", "unknown",
]);
const MODEL_FAMILIES = new Set(["sonnet", "opus", "haiku", "custom", "unknown"]);

const VERSION_VALUE = (value) => typeof value === "string" && /^[0-9]{1,8}$/.test(value);

const VERSION_FIELDS = Object.freeze({
  telemetrySchemaVersion: CAMPAIGN_TELEMETRY_SCHEMA_VERSION,
  qualityContractVersion: CAMPAIGN_QUALITY_CONTRACT_VERSION,
  validatorVersion: CAMPAIGN_SEMANTIC_VALIDATOR_VERSION,
  scoringVersion: CAMPAIGN_QUALITY_SCORING_VERSION,
  plannerPromptVersion: CAMPAIGN_PLANNER_PROMPT_VERSION,
  criticPromptVersion: CAMPAIGN_CRITIC_PROMPT_VERSION,
  checkpointPromptVersion: CAMPAIGN_CHECKPOINT_PROMPT_VERSION,
});

const COMMON_FIELDS = {
  telemetrySchemaVersion: VERSION_VALUE,
  qualityContractVersion: VERSION_VALUE,
  validatorVersion: VERSION_VALUE,
  scoringVersion: VERSION_VALUE,
  plannerPromptVersion: VERSION_VALUE,
  criticPromptVersion: VERSION_VALUE,
  checkpointPromptVersion: VERSION_VALUE,
};

const EVENT_FIELDS = {
  campaign_readiness_decided: {
    ...COMMON_FIELDS,
    disposition: oneOf(DISPOSITIONS),
    campaignMode: oneOf(CAMPAIGN_MODES),
    methodology: oneOf(METHODOLOGIES),
    questionCount: oneOf(COUNT_BUCKETS),
    evidenceProfile: oneOf(EVIDENCE_PROFILES),
  },
  campaign_question_answered: {
    ...COMMON_FIELDS,
    questionType: oneOf(QUESTION_TYPES),
    answerCount: oneOf(COUNT_BUCKETS),
    timeToAnswer: oneOf(DURATION_BUCKETS),
    dispositionChanged: boolean,
  },
  campaign_quality_evaluated: {
    ...COMMON_FIELDS,
    status: oneOf(QUALITY_STATUSES),
    blockerCount: oneOf(COUNT_BUCKETS),
    warningCount: oneOf(COUNT_BUCKETS),
    advisoryCount: oneOf(COUNT_BUCKETS),
    aggregateBand: oneOf(SCORE_BANDS),
    criticStatus: oneOf(CRITIC_STATUSES),
    plannerModelFamily: oneOf(MODEL_FAMILIES),
    criticModelFamily: oneOf(MODEL_FAMILIES),
    ...Object.fromEntries(CAMPAIGN_QUALITY_DIMENSIONS.map((name) => [`${name}Band`, oneOf(SCORE_BANDS)])),
  },
  campaign_approval_blocked: {
    ...COMMON_FIELDS,
    blockerCount: oneOf(COUNT_BUCKETS),
    blockerCategories: listOf(BLOCKER_CATEGORIES, 10),
    revision: oneOf(COUNT_BUCKETS),
  },
  campaign_stage_advanced: {
    ...COMMON_FIELDS,
    previousImpact: oneOf(IMPACTS),
    nextImpact: oneOf(IMPACTS),
    impactDelta: oneOf(IMPACT_DELTAS),
    approvalRequired: boolean,
    exitCriteria: oneOf(COUNT_BUCKETS),
    entryCriteria: oneOf(COUNT_BUCKETS),
  },
  task_outcome_recorded: {
    ...COMMON_FIELDS,
    outcome: oneOf(OUTCOMES),
    completionMode: oneOf(COMPLETION_MODES),
    impact: oneOf(IMPACTS),
    attemptCount: oneOf(COUNT_BUCKETS),
    criterionCount: oneOf(COUNT_BUCKETS),
    satisfiedCriteria: oneOf(COUNT_BUCKETS),
    evidenceCount: oneOf(COUNT_BUCKETS),
  },
  campaign_cleanup_state: {
    ...COMMON_FIELDS,
    status: oneOf(CLEANUP_STATUSES),
    required: boolean,
    actionCount: oneOf(COUNT_BUCKETS),
  },
};

function oneOf(values) {
  return (value) => typeof value === "string" && values.has(value);
}

function listOf(values, maxItems) {
  return (value) => Array.isArray(value) && value.length <= maxItems &&
    value.every((item) => typeof item === "string" && values.has(item)) &&
    new Set(value).size === value.length;
}

function boolean(value) {
  return typeof value === "boolean";
}

export function countBucket(value) {
  const count = Math.max(0, Number.isFinite(Number(value)) ? Math.floor(Number(value)) : 0);
  if (count === 0) return "0";
  if (count === 1) return "1";
  if (count <= 3) return "2-3";
  if (count <= 10) return "4-10";
  return "11+";
}

export function durationBucket(milliseconds) {
  const duration = Math.max(0, Number(milliseconds) || 0);
  if (duration < 60_000) return "under_1m";
  if (duration < 600_000) return "1m-10m";
  if (duration < 3_600_000) return "10m-1h";
  if (duration < 86_400_000) return "1h-1d";
  return "1d+";
}

export function scoreBand(value) {
  const score = Number(value);
  if (!Number.isFinite(score)) return "unknown";
  if (score < 50) return "0-49";
  if (score < 75) return "50-74";
  if (score < 90) return "75-89";
  return "90-100";
}

export function modelFamily(model) {
  const value = String(model || "").toLowerCase();
  if (value.includes("sonnet")) return "sonnet";
  if (value.includes("opus")) return "opus";
  if (value.includes("haiku")) return "haiku";
  if (value) return "custom";
  return "unknown";
}

export function methodologyCategory(methodology) {
  const key = String(methodology?.key || methodology || "").toLowerCase();
  if (!key) return "none";
  return METHODOLOGIES.has(key) ? key : "other";
}

export function evidenceProfile(claims = []) {
  const types = new Set((Array.isArray(claims) ? claims : [])
    .filter((claim) => claim?.status === "supported")
    .flatMap((claim) => Array.isArray(claim.sources) ? claim.sources.map((source) => source?.type) : [])
    .filter(Boolean));
  if (!types.size) return "none";
  const profiles = new Set();
  for (const type of types) {
    if (["campaign_input", "answer", "legacy_unknown"].includes(type)) profiles.add("user_only");
    else if (type === "device_snapshot" || type === "task_result") profiles.add("device");
    else if (type === "external_source") profiles.add("external");
    else if (type === "artifact") profiles.add("artifact");
  }
  return profiles.size === 1 ? [...profiles][0] : "mixed";
}

export function blockerCategory(code) {
  const value = String(code || "").toLowerCase();
  if (value.includes("credential") || value.includes("api_key")) return "credential";
  if (value.includes("warning")) return "warning";
  if (value.includes("critic")) return "critic";
  if (value.includes("control")) return "control";
  if (value.includes("quality") || value.includes("ground") || value.includes("evidence") || value.includes("tool")) return "quality";
  if (value.includes("graph") || value.includes("dependency")) return "graph";
  if (value.includes("scope")) return "approval_scope";
  if (value.includes("disposition")) return "disposition";
  if (value.includes("lifecycle")) return "lifecycle";
  return "unknown";
}

export function qualityFields(quality, generation = {}) {
  const dimensions = new Map((quality?.scoring?.dimensions || []).map((item) => [item.id, item.score]));
  return {
    ...VERSION_FIELDS,
    qualityContractVersion: String(quality?.contractVersion || VERSION_FIELDS.qualityContractVersion),
    validatorVersion: String(quality?.validatorVersion || VERSION_FIELDS.validatorVersion),
    scoringVersion: String(quality?.scoring?.version || VERSION_FIELDS.scoringVersion),
    plannerPromptVersion: String(generation?.plannerPromptVersion || VERSION_FIELDS.plannerPromptVersion),
    criticPromptVersion: String(generation?.criticPromptVersion || VERSION_FIELDS.criticPromptVersion),
    checkpointPromptVersion: String(generation?.checkpointPromptVersion || VERSION_FIELDS.checkpointPromptVersion),
    status: QUALITY_STATUSES.has(quality?.status) ? quality.status : "not_evaluated",
    blockerCount: countBucket(quality?.counts?.blocker),
    warningCount: countBucket(quality?.counts?.warning),
    advisoryCount: countBucket(quality?.counts?.advisory),
    aggregateBand: scoreBand(quality?.scoring?.aggregate),
    criticStatus: CRITIC_STATUSES.has(quality?.critic?.status) ? quality.critic.status : "unknown",
    plannerModelFamily: modelFamily(generation?.plannerModel),
    criticModelFamily: modelFamily(generation?.criticModel || quality?.critic?.model),
    ...Object.fromEntries(CAMPAIGN_QUALITY_DIMENSIONS.map((name) => [`${name}Band`, scoreBand(dimensions.get(name))])),
  };
}

export function sanitizeTelemetryFields(eventType, fields) {
  const schema = EVENT_FIELDS[eventType];
  if (!schema || !fields || typeof fields !== "object" || Array.isArray(fields)) return null;
  const keys = Object.keys(fields);
  if (keys.length !== Object.keys(schema).length || keys.some((key) => !schema[key])) return null;
  for (const [key, validate] of Object.entries(schema)) {
    if (!Object.hasOwn(fields, key) || !validate(fields[key])) return null;
  }
  return Object.fromEntries(Object.keys(schema).map((key) => [key, fields[key]]));
}

export function telemetryVersions() {
  return { ...VERSION_FIELDS };
}

export class CampaignTelemetry {
  constructor(db, {
    enabledForOwner = () => false,
    retentionDays = CAMPAIGN_TELEMETRY_RETENTION_DAYS,
    maxRows = CAMPAIGN_TELEMETRY_MAX_ROWS,
  } = {}) {
    this.db = db;
    this.enabledForOwner = typeof enabledForOwner === "function" ? enabledForOwner : () => enabledForOwner === true;
    this.retentionDays = Math.max(1, Math.min(Number(retentionDays) || CAMPAIGN_TELEMETRY_RETENTION_DAYS, 365));
    this.maxRows = Math.max(1, Math.min(Number(maxRows) || CAMPAIGN_TELEMETRY_MAX_ROWS, 100_000));
  }

  record(ownerIdentity, eventType, fields, now = Date.now()) {
    if (!EVENT_TYPES.has(eventType) || !this.enabledForOwner(ownerIdentity)) return false;
    const normalized = sanitizeTelemetryFields(eventType, fields);
    if (!normalized) return false;
    this.db.prepare("INSERT INTO campaign_telemetry(event_type, fields_json, created_at) VALUES (?, ?, ?)")
      .run(eventType, JSON.stringify(normalized), now);
    this.prune(now);
    return true;
  }

  prune(now = Date.now()) {
    const cutoff = now - this.retentionDays * 86_400_000;
    this.db.prepare("DELETE FROM campaign_telemetry WHERE created_at < ?").run(cutoff);
    this.db.prepare(`DELETE FROM campaign_telemetry WHERE id IN (
      SELECT id FROM campaign_telemetry ORDER BY id DESC LIMIT -1 OFFSET ?
    )`).run(this.maxRows);
  }

  snapshot({ now = Date.now(), since = null } = {}) {
    this.prune(now);
    const cutoff = Math.max(
      now - this.retentionDays * 86_400_000,
      Number.isFinite(Number(since)) ? Number(since) : 0
    );
    const rows = this.db.prepare("SELECT event_type, fields_json FROM campaign_telemetry WHERE created_at >= ? ORDER BY id").all(cutoff);
    const events = {};
    const breakdowns = {};
    for (const row of rows) {
      let fields;
      try { fields = JSON.parse(row.fields_json); } catch { continue; }
      if (!sanitizeTelemetryFields(row.event_type, fields)) continue;
      events[row.event_type] = (events[row.event_type] || 0) + 1;
      const eventBreakdowns = breakdowns[row.event_type] ||= {};
      for (const [key, value] of Object.entries(fields)) {
        const values = Array.isArray(value) ? value : [value];
        const fieldBreakdown = eventBreakdowns[key] ||= {};
        for (const item of values) fieldBreakdown[item] = (fieldBreakdown[item] || 0) + 1;
      }
    }
    return {
      schema: `corellium-buddy/campaign-telemetry@${CAMPAIGN_TELEMETRY_SCHEMA_VERSION}`,
      generatedAt: now,
      windowStart: cutoff,
      retentionDays: this.retentionDays,
      maxRows: this.maxRows,
      totalEvents: Object.values(events).reduce((sum, count) => sum + count, 0),
      events,
      breakdowns,
    };
  }
}

export function evaluateGoldenFixtures(fixtures = []) {
  const rows = (Array.isArray(fixtures) ? fixtures : []).map((fixture) => ({
    category: fixture.category,
    expectedBlocker: fixture.expectedBlocker === true,
    actualBlocker: fixture.actualBlocker === true,
    expectedQuestion: fixture.expectedQuestion === true,
    actualQuestion: fixture.actualQuestion === true,
  }));
  const expectedBlockers = rows.filter((row) => row.expectedBlocker).length;
  const caughtBlockers = rows.filter((row) => row.expectedBlocker && row.actualBlocker).length;
  const actualQuestions = rows.filter((row) => row.actualQuestion).length;
  const negativeQuestionFixtures = rows.filter((row) => !row.expectedQuestion).length;
  const falsePositiveQuestions = rows.filter((row) => row.actualQuestion && !row.expectedQuestion).length;
  return {
    fixtureCount: rows.length,
    categories: [...new Set(rows.map((row) => row.category))].sort(),
    blockerRecall: expectedBlockers ? caughtBlockers / expectedBlockers : 1,
    expectedBlockers,
    caughtBlockers,
    falsePositiveQuestionRate: negativeQuestionFixtures ? falsePositiveQuestions / negativeQuestionFixtures : 0,
    actualQuestions,
    negativeQuestionFixtures,
    falsePositiveQuestions,
  };
}
