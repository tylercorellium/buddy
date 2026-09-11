import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import {
  assertValidTaskGraph,
  CAMPAIGN_STATUSES,
  IMPACT_RANK,
  TERMINAL_CAMPAIGN_STATUSES,
  TERMINAL_TASK_STATUSES,
  validateTaskGraph,
} from "./campaignGraph.mjs";
import { normalizeCampaignAnswers, normalizeCampaignIntake, normalizeCampaignQuestions, normalizePlanningResult, validateClaimSources } from "./campaignIntake.mjs";
import { evaluateCampaignControls, normalizeControlWaiver, normalizeRunEvidenceList } from "./campaignControls.mjs";
import { validateCampaignQuality } from "./campaignQuality.mjs";
import { CampaignSourceError, normalizeSourceResolutionRequest, publicExternalSource, safeSourceUri } from "./campaignSources.mjs";
import {
  blockerCategory,
  CampaignTelemetry,
  countBucket,
  durationBucket,
  evidenceProfile,
  methodologyCategory,
  qualityFields,
  telemetryVersions,
} from "./campaignTelemetry.mjs";

const DEFAULT_DB = path.join(process.env.BUDDY_STATE_DIR || "/var/lib/corellium-buddy", "scheduler.db");
const ID_RE = /^[a-z0-9-]+$/;
const CHECKPOINT_TRIGGERS = new Set(["completion_threshold", "stage_boundary", "input_answered", "blocked", "retries_exhausted", "non_satisfying_outcome", "cleanup_failed", "final"]);
const LEGACY_METHODOLOGY = Object.freeze({
  key: "legacy-unclassified",
  name: "Legacy / Unclassified",
  version: "0",
  selection: "legacy",
  requestedKey: null,
  candidateKey: null,
  classificationReason: "Campaign predates persisted methodology attribution",
  supportedOutcomes: [],
  requiredInputs: [],
  requiredControls: [],
  stageTemplate: [],
  qualityRules: [],
  toolPolicyHints: [],
});

function generateId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
}

function parseJson(value, fallback) {
  if (value == null || value === "") return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

function json(value) {
  return JSON.stringify(value ?? null);
}

function conflict(message) {
  const error = new Error(message);
  error.code = "REVISION_CONFLICT";
  return error;
}

function lifecycle(message) {
  const error = new Error(message);
  error.code = "INVALID_LIFECYCLE";
  return error;
}

function criterionId(criterion, index) {
  if (criterion && typeof criterion === "object") return criterion.id || criterion.key || `campaign-criterion-${index + 1}`;
  return `campaign-criterion-${index + 1}`;
}

function validateCriterionChecks(criteria, checks, {
  completing = false,
  sourceExists = null,
  label = "campaign criterion",
  idFor = criterionId,
} = {}) {
  if (!criteria?.length) return;
  if (!Array.isArray(checks) || !checks.length) throw lifecycle(`Checkpoint decision requires ${label} evaluations`);
  const expected = new Map((criteria || []).map((criterion, index) => [idFor(criterion, index), criterion]));
  const evaluated = new Map();
  for (const check of checks) {
    if (!expected.has(check?.criterionId)) throw lifecycle(`Checkpoint evaluates unknown ${label} ${check?.criterionId || "(missing)"}`);
    if (evaluated.has(check.criterionId)) throw lifecycle(`Checkpoint evaluates ${label} ${check.criterionId} more than once`);
    if (!["met", "unmet", "waived", "not_applicable"].includes(check.status)) throw lifecycle(`Checkpoint criterion ${check.criterionId} has invalid status`);
    if (typeof check.reason !== "string" || !check.reason.trim()) throw lifecycle(`Checkpoint criterion ${check.criterionId} requires a reason`);
    const evidence = Array.isArray(check.evidence) ? check.evidence : [];
    if (check.status === "met" && !evidence.length) throw lifecycle(`Checkpoint criterion ${check.criterionId} marked met requires persisted evidence`);
    if (["waived", "not_applicable"].includes(check.status) && check.reason.trim().length < 8) {
      throw lifecycle(`Checkpoint criterion ${check.criterionId} ${check.status} requires an explicit rationale`);
    }
    for (const source of evidence) {
      if (!sourceExists?.(source)) throw lifecycle(`Checkpoint criterion ${check.criterionId} references unknown ${source?.type || "evidence"} source ${source?.id || "(missing)"}`);
    }
    evaluated.set(check.criterionId, check);
  }
  for (const [id, criterion] of expected) {
    const required = typeof criterion === "string" || criterion.required !== false;
    if (required && !evaluated.has(id)) throw lifecycle(`Required campaign criterion ${id} was not evaluated`);
    if (completing && required && !["met", "waived", "not_applicable"].includes(evaluated.get(id)?.status)) {
      throw lifecycle(`Campaign cannot complete while required criterion ${id} is ${evaluated.get(id)?.status || "unevaluated"}`);
    }
  }
}

function publicAnswer(row) {
  if (!row) return null;
  return {
    id: row.id,
    questionKey: row.question_key,
    version: row.version,
    value: parseJson(row.value_json, null),
    sourceType: row.source_type || "user",
    active: !!row.active,
    supersedesId: row.supersedes_id || null,
    createdAt: row.created_at,
  };
}

function publicClaim(row) {
  if (!row) return null;
  return {
    ...parseJson(row.claim_json, {}),
    planningRevision: row.planning_revision,
    active: !!row.active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function publicCampaign(row) {
  if (!row) return null;
  return {
    id: row.id,
    instanceId: row.instance_id,
    objective: row.objective,
    status: row.status,
    disposition: row.disposition || null,
    campaignMode: row.campaign_mode || "unspecified",
    targetOutcome: row.target_outcome || null,
    researchMaterial: parseJson(row.inputs_json, {}),
    resolveReferences: !!row.resolve_references,
    deviceSnapshot: parseJson(row.device_snapshot_json, {}),
    questions: parseJson(row.questions_json, []),
    claims: parseJson(row.claims_json, []),
    assumptions: parseJson(row.assumptions_json, []),
    limitations: parseJson(row.limitations_json, []),
    campaignSuccessCriteria: parseJson(row.success_criteria_json, []),
    methodology: row.methodology_json
      ? parseJson(row.methodology_json, LEGACY_METHODOLOGY)
      : row.status === "planning" ? null : LEGACY_METHODOLOGY,
    methodologyRequestedKey: row.methodology_requested_key || null,
    currentStageKey: row.current_stage_key || null,
    approvedImpact: row.approved_impact || null,
    approvalStageKey: row.approval_stage_key || null,
    unsupportedReason: row.unsupported_reason || "",
    revision: row.revision,
    checkpointThreshold: row.checkpoint_threshold,
    completionsSinceCheckpoint: row.completions_since_checkpoint,
    summary: row.summary,
    keyFindings: parseJson(row.key_findings_json, []),
    validationErrors: parseJson(row.validation_errors_json, []),
    quality: parseJson(row.quality_report_json, null),
    generation: parseJson(row.generation_json, null),
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    approvedAt: row.approved_at,
    endedAt: row.ended_at,
    lastCheckpointAt: row.last_checkpoint_at,
  };
}

function taskContract(task) {
  return {
    contractVersion: task.contractVersion || 0,
    objective: task.objective || "",
    objectiveType: task.objectiveType || "investigation",
    inputs: task.inputs || [],
    expectedOutputs: task.expectedOutputs || [],
    acceptanceCriteria: task.acceptanceCriteria || [],
    stopConditions: task.stopConditions || [],
    impact: task.impact || { level: "low", rationale: "" },
    recovery: task.recovery || { strategy: "", steps: [], irreversibilityAccepted: false, irreversibilityRationale: "" },
    evidenceRetention: task.evidenceRetention || { retain: [], rationale: "" },
    budgets: task.budgets || { maxToolCalls: null, maxDurationSeconds: null, maxArtifacts: null },
    dependencyContracts: task.dependencyContracts || [],
    stageKey: task.stageKey || "",
  };
}

function publicTask(row) {
  if (!row) return null;
  return {
    id: row.id,
    campaignId: row.campaign_id,
    key: row.task_key,
    title: row.title,
    instructions: row.instructions,
    context: row.context || "",
    priority: row.priority,
    status: row.status,
    allowedTools: parseJson(row.allowed_tools_json, []),
    maxAttempts: row.max_attempts,
    attemptCount: row.attempt_count,
    ...parseJson(row.contract_json, {}),
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  };
}

function publicAttempt(row) {
  if (!row) return null;
  return {
    id: row.id,
    campaignId: row.campaign_id,
    taskId: row.task_id,
    number: row.attempt_number,
    status: row.status,
    model: row.model,
    error: row.error,
    usage: parseJson(row.usage_json, null),
    cleanupStatus: row.cleanup_status || "not_required",
    cleanup: parseJson(row.cleanup_json, null),
    createdAt: row.created_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  };
}

function publicResult(row) {
  if (!row) return null;
  return {
    id: row.id,
    campaignId: row.campaign_id,
    taskId: row.task_id,
    attemptId: row.attempt_id,
    outcome: row.outcome || "legacy_unknown",
    acceptanceChecks: parseJson(row.acceptance_checks_json, []),
    recommendedDisposition: row.recommended_disposition || (row.outcome === "satisfied" ? "continue" : "checkpoint"),
    completionMode: row.completion_mode || "legacy",
    summary: row.summary,
    findings: parseJson(row.findings_json, []),
    runEvidence: parseJson(row.run_evidence_json, []),
    artifacts: parseJson(row.artifacts_json, []),
    limitations: parseJson(row.limitations_json, []),
    details: parseJson(row.details_json, null),
    createdAt: row.created_at,
  };
}

function publicWaiver(row) {
  if (!row) return null;
  return {
    id: row.id,
    controlKey: row.control_key,
    rationale: row.rationale,
    claimLimitation: row.claim_limitation,
    methodologyKey: row.methodology_key || null,
    methodologyVersion: row.methodology_version || null,
    targetOutcome: row.target_outcome || null,
    stageKey: row.stage_key || null,
    planningRevision: row.planning_revision,
    checkpointId: row.checkpoint_id || null,
    boundary: row.lifecycle_boundary === "checkpoint" ? "human_checkpoint" : row.lifecycle_boundary,
    expiresAt: row.expires_at || null,
    active: !!row.active,
    createdAt: row.created_at,
    revokedAt: row.revoked_at || null,
  };
}

function publicStage(row) {
  if (!row) return null;
  return {
    key: row.stage_key,
    order: row.stage_order,
    purpose: row.purpose,
    entryCriteria: parseJson(row.entry_criteria_json, []),
    exitCriteria: parseJson(row.exit_criteria_json, []),
    maxImpact: row.max_impact,
    checkpointAfter: !!row.checkpoint_after,
    gateStatus: row.gate_status,
    gateDecision: parseJson(row.gate_decision_json, null),
    openedAt: row.opened_at,
    acceptedAt: row.accepted_at,
  };
}

function publicCheckpoint(row) {
  if (!row) return null;
  return {
    id: row.id,
    campaignId: row.campaign_id,
    sequence: row.sequence,
    trigger: row.trigger_reason,
    status: row.status,
    baseRevision: row.base_revision,
    graphRevision: row.graph_revision,
    input: parseJson(row.input_json, null),
    output: parseJson(row.output_json, null),
    methodology: parseJson(row.methodology_json, LEGACY_METHODOLOGY),
    usage: parseJson(row.usage_json, null),
    error: row.error,
    createdAt: row.created_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  };
}

export class CampaignStore {
  constructor(dbPath = process.env.BUDDY_SCHEDULER_DB || DEFAULT_DB, {
    resolveClaimSource = null,
    telemetryEnabledForOwner = () => false,
    telemetryRetentionDays,
    telemetryMaxRows,
  } = {}) {
    this.dbPath = dbPath;
    this.resolveClaimSource = typeof resolveClaimSource === "function" ? resolveClaimSource : null;
    if (dbPath !== ":memory:") fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(dbPath);
    this.closed = false;
    if (dbPath !== ":memory:") {
      try { fs.chmodSync(dbPath, 0o600); } catch {}
    }
    this.db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
    this.migrate();
    this.telemetry = new CampaignTelemetry(this.db, {
      enabledForOwner: telemetryEnabledForOwner,
      retentionDays: telemetryRetentionDays,
      maxRows: telemetryMaxRows,
    });
  }

  migrate() {
    const version = this.db.prepare("PRAGMA user_version").get().user_version;
    if (version > 15) throw new Error(`Unsupported campaign database version ${version}`);
    const rebuildingCampaigns = version < 3;
    if (rebuildingCampaigns) this.db.exec("PRAGMA foreign_keys=OFF");
    try {
      this.transaction(() => {
      if (version === 0) {
        this.db.exec(`
          CREATE TABLE automation_credentials (
            owner_identity TEXT NOT NULL,
            instance_id TEXT NOT NULL,
            token TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (owner_identity, instance_id)
          );
        `);
      }
      if (version < 2) {
        this.db.exec(`
          CREATE TABLE campaigns (
            id TEXT PRIMARY KEY,
            owner_identity TEXT NOT NULL,
            instance_id TEXT NOT NULL,
            objective TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('planning','awaiting_approval','running','checkpointing','completed','failed','rejected','cancelled')),
            revision INTEGER NOT NULL DEFAULT 1,
            checkpoint_threshold INTEGER NOT NULL DEFAULT 5 CHECK (checkpoint_threshold BETWEEN 1 AND 100),
            completions_since_checkpoint INTEGER NOT NULL DEFAULT 0,
            summary TEXT,
            key_findings_json TEXT NOT NULL DEFAULT '[]',
            validation_errors_json TEXT NOT NULL DEFAULT '[]',
            error TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            approved_at INTEGER,
            ended_at INTEGER,
            last_checkpoint_at INTEGER
          );
          CREATE INDEX campaigns_owner_idx ON campaigns(owner_identity, instance_id, updated_at DESC);
          CREATE INDEX campaigns_status_idx ON campaigns(status, updated_at);

          CREATE TABLE campaign_tasks (
            id TEXT PRIMARY KEY,
            campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
            task_key TEXT NOT NULL,
            title TEXT NOT NULL,
            instructions TEXT NOT NULL,
            context TEXT NOT NULL DEFAULT '',
            priority INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL CHECK (status IN ('draft','pending','running','succeeded','failed','rejected','cancelled')),
            allowed_tools_json TEXT NOT NULL DEFAULT '[]',
            max_attempts INTEGER NOT NULL DEFAULT 2 CHECK (max_attempts BETWEEN 1 AND 10),
            attempt_count INTEGER NOT NULL DEFAULT 0,
            error TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            started_at INTEGER,
            ended_at INTEGER,
            UNIQUE(campaign_id, task_key)
          );
          CREATE INDEX campaign_tasks_ready_idx ON campaign_tasks(campaign_id, status, priority DESC, created_at);

          CREATE TABLE task_dependencies (
            campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
            task_id TEXT NOT NULL REFERENCES campaign_tasks(id) ON DELETE CASCADE,
            dependency_task_id TEXT NOT NULL REFERENCES campaign_tasks(id) ON DELETE CASCADE,
            PRIMARY KEY(task_id, dependency_task_id),
            CHECK(task_id <> dependency_task_id)
          );
          CREATE INDEX task_dependencies_campaign_idx ON task_dependencies(campaign_id);

          CREATE TABLE task_resources (
            campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
            task_id TEXT NOT NULL REFERENCES campaign_tasks(id) ON DELETE CASCADE,
            resource_key TEXT NOT NULL,
            mode TEXT NOT NULL CHECK (mode IN ('shared','exclusive')),
            PRIMARY KEY(task_id, resource_key)
          );
          CREATE INDEX task_resources_key_idx ON task_resources(resource_key, mode);

          CREATE TABLE task_attempts (
            id TEXT PRIMARY KEY,
            campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
            task_id TEXT NOT NULL REFERENCES campaign_tasks(id) ON DELETE CASCADE,
            attempt_number INTEGER NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed','interrupted','cancelled')),
            model TEXT,
            error TEXT,
            usage_json TEXT,
            created_at INTEGER NOT NULL,
            started_at INTEGER NOT NULL,
            ended_at INTEGER,
            UNIQUE(task_id, attempt_number)
          );
          CREATE INDEX task_attempts_campaign_idx ON task_attempts(campaign_id, created_at DESC);

          CREATE TABLE task_results (
            id TEXT PRIMARY KEY,
            campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
            task_id TEXT NOT NULL REFERENCES campaign_tasks(id) ON DELETE CASCADE,
            attempt_id TEXT NOT NULL UNIQUE REFERENCES task_attempts(id) ON DELETE CASCADE,
            summary TEXT NOT NULL,
            findings_json TEXT NOT NULL DEFAULT '[]',
            artifacts_json TEXT NOT NULL DEFAULT '[]',
            details_json TEXT,
            created_at INTEGER NOT NULL
          );
          CREATE INDEX task_results_campaign_idx ON task_results(campaign_id, created_at DESC);

          CREATE TABLE resource_leases (
            resource_key TEXT NOT NULL,
            attempt_id TEXT NOT NULL REFERENCES task_attempts(id) ON DELETE CASCADE,
            campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
            task_id TEXT NOT NULL REFERENCES campaign_tasks(id) ON DELETE CASCADE,
            mode TEXT NOT NULL CHECK (mode IN ('shared','exclusive')),
            acquired_at INTEGER NOT NULL,
            PRIMARY KEY(resource_key, attempt_id)
          );
          CREATE INDEX resource_leases_attempt_idx ON resource_leases(attempt_id);

          CREATE TABLE campaign_checkpoints (
            id TEXT PRIMARY KEY,
            campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
            sequence INTEGER NOT NULL,
            trigger_reason TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed','interrupted')),
            base_revision INTEGER NOT NULL,
            graph_revision INTEGER,
            input_json TEXT,
            output_json TEXT,
            usage_json TEXT,
            error TEXT,
            created_at INTEGER NOT NULL,
            started_at INTEGER NOT NULL,
            ended_at INTEGER,
            UNIQUE(campaign_id, sequence)
          );
          CREATE INDEX campaign_checkpoints_campaign_idx ON campaign_checkpoints(campaign_id, sequence DESC);

          CREATE TABLE campaign_events (
            campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
            sequence INTEGER NOT NULL,
            event_type TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY(campaign_id, sequence)
          );
          CREATE INDEX campaign_events_created_idx ON campaign_events(campaign_id, created_at);
          PRAGMA user_version=2;
        `);
      }
      if (version < 3) {
        this.db.exec(`
          CREATE TABLE campaigns_v3 (
            id TEXT PRIMARY KEY,
            owner_identity TEXT NOT NULL,
            instance_id TEXT NOT NULL,
            objective TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('planning','needs_input','unsupported','awaiting_approval','running','checkpointing','completed','failed','rejected','cancelled')),
            disposition TEXT CHECK (disposition IS NULL OR disposition IN ('ready','needs_input','unsupported')),
            campaign_mode TEXT NOT NULL DEFAULT 'unspecified' CHECK (campaign_mode IN ('real','synthetic','unspecified')),
            target_outcome TEXT,
            inputs_json TEXT NOT NULL DEFAULT '{}',
            device_snapshot_json TEXT NOT NULL DEFAULT '{}',
            questions_json TEXT NOT NULL DEFAULT '[]',
            claims_json TEXT NOT NULL DEFAULT '[]',
            assumptions_json TEXT NOT NULL DEFAULT '[]',
            limitations_json TEXT NOT NULL DEFAULT '[]',
            success_criteria_json TEXT NOT NULL DEFAULT '[]',
            unsupported_reason TEXT,
            revision INTEGER NOT NULL DEFAULT 1,
            checkpoint_threshold INTEGER NOT NULL DEFAULT 5 CHECK (checkpoint_threshold BETWEEN 1 AND 100),
            completions_since_checkpoint INTEGER NOT NULL DEFAULT 0,
            summary TEXT,
            key_findings_json TEXT NOT NULL DEFAULT '[]',
            validation_errors_json TEXT NOT NULL DEFAULT '[]',
            error TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            approved_at INTEGER,
            ended_at INTEGER,
            last_checkpoint_at INTEGER
          );
          INSERT INTO campaigns_v3(
            id, owner_identity, instance_id, objective, status, disposition, revision,
            checkpoint_threshold, completions_since_checkpoint, summary, key_findings_json,
            validation_errors_json, error, created_at, updated_at, approved_at, ended_at, last_checkpoint_at
          )
          SELECT id, owner_identity, instance_id, objective, status,
            CASE WHEN status IN ('awaiting_approval','running','checkpointing','completed','failed') THEN 'ready' ELSE NULL END,
            revision, checkpoint_threshold, completions_since_checkpoint, summary, key_findings_json,
            validation_errors_json, error, created_at, updated_at, approved_at, ended_at, last_checkpoint_at
          FROM campaigns;
          DROP TABLE campaigns;
          ALTER TABLE campaigns_v3 RENAME TO campaigns;
          CREATE INDEX campaigns_owner_idx ON campaigns(owner_identity, instance_id, updated_at DESC);
          CREATE INDEX campaigns_status_idx ON campaigns(status, updated_at);
          PRAGMA user_version=3;
        `);
      }
      if (version < 4) {
        this.db.exec(`
          CREATE TABLE campaign_questions (
            campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
            question_key TEXT NOT NULL,
            question_json TEXT NOT NULL,
            first_revision INTEGER NOT NULL,
            last_revision INTEGER NOT NULL,
            active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY(campaign_id, question_key)
          );
          CREATE INDEX campaign_questions_campaign_idx
            ON campaign_questions(campaign_id, active, created_at);
          INSERT INTO campaign_questions(campaign_id, question_key, question_json, first_revision, last_revision, active, created_at, updated_at)
            SELECT c.id, json_extract(j.value, '$.key'), j.value, c.revision, c.revision, 1, c.updated_at, c.updated_at
            FROM campaigns c, json_each(c.questions_json) j
            WHERE json_valid(c.questions_json) AND json_extract(j.value, '$.key') IS NOT NULL;

          CREATE TABLE campaign_answers (
            id TEXT PRIMARY KEY,
            campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
            question_key TEXT NOT NULL,
            version INTEGER NOT NULL CHECK (version >= 1),
            value_json TEXT NOT NULL,
            source_type TEXT NOT NULL DEFAULT 'user' CHECK (source_type IN ('user','legacy')),
            active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
            supersedes_id TEXT REFERENCES campaign_answers(id),
            created_at INTEGER NOT NULL,
            UNIQUE(campaign_id, question_key, version)
          );
          CREATE UNIQUE INDEX campaign_answers_active_idx
            ON campaign_answers(campaign_id, question_key) WHERE active=1;
          CREATE INDEX campaign_answers_campaign_idx
            ON campaign_answers(campaign_id, created_at, question_key);
          PRAGMA user_version=4;
        `);
      }
      if (version < 5) {
        this.db.exec(`
          CREATE TABLE campaign_claims (
            campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
            claim_id TEXT NOT NULL,
            claim_json TEXT NOT NULL,
            planning_revision INTEGER NOT NULL,
            active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY(campaign_id, claim_id)
          );
          CREATE INDEX campaign_claims_campaign_idx ON campaign_claims(campaign_id, active, created_at);
          CREATE TABLE campaign_claim_history (
            campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
            claim_id TEXT NOT NULL,
            planning_revision INTEGER NOT NULL,
            claim_json TEXT NOT NULL,
            recorded_at INTEGER NOT NULL,
            PRIMARY KEY(campaign_id, claim_id, planning_revision)
          );
          CREATE INDEX campaign_claim_history_campaign_idx ON campaign_claim_history(campaign_id, planning_revision, claim_id);
          CREATE TABLE campaign_claim_sources (
            campaign_id TEXT NOT NULL,
            claim_id TEXT NOT NULL,
            source_type TEXT NOT NULL,
            source_id TEXT NOT NULL,
            PRIMARY KEY(campaign_id, claim_id, source_type, source_id),
            FOREIGN KEY(campaign_id, claim_id) REFERENCES campaign_claims(campaign_id, claim_id) ON DELETE CASCADE
          );
          INSERT INTO campaign_claims(campaign_id, claim_id, claim_json, planning_revision, active, created_at, updated_at)
            SELECT c.id, json_extract(j.value, '$.id'), j.value, c.revision, 1, c.updated_at, c.updated_at
            FROM campaigns c, json_each(c.claims_json) j
            WHERE json_valid(c.claims_json) AND json_extract(j.value, '$.id') IS NOT NULL;
          INSERT INTO campaign_claim_history(campaign_id, claim_id, planning_revision, claim_json, recorded_at)
            SELECT campaign_id, claim_id, planning_revision, claim_json, updated_at FROM campaign_claims;
          INSERT OR IGNORE INTO campaign_claim_sources(campaign_id, claim_id, source_type, source_id)
            SELECT c.id, json_extract(claim.value, '$.id'), json_extract(source.value, '$.type'), json_extract(source.value, '$.id')
            FROM campaigns c, json_each(c.claims_json) claim, json_each(json_extract(claim.value, '$.sources')) source
            WHERE json_valid(c.claims_json) AND json_extract(source.value, '$.type') IS NOT NULL AND json_extract(source.value, '$.id') IS NOT NULL;
          PRAGMA user_version=5;
        `);
        if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_results'").get()) {
          const columns = this.db.prepare("PRAGMA table_info(task_results)").all().map((column) => column.name);
          if (!columns.includes("limitations_json")) {
            this.db.exec("ALTER TABLE task_results ADD COLUMN limitations_json TEXT NOT NULL DEFAULT '[]'");
          }
        }
      }
      if (version < 6) {
        const taskTable = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='campaign_tasks'").get();
        if (taskTable) {
          const columns = this.db.prepare("PRAGMA table_info(campaign_tasks)").all().map((column) => column.name);
          if (!columns.includes("contract_json")) {
            this.db.exec("ALTER TABLE campaign_tasks ADD COLUMN contract_json TEXT NOT NULL DEFAULT '{}'");
          }
        }
        const claimHistory = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='campaign_claim_history'").get();
        if (!claimHistory) {
          this.db.exec(`
            CREATE TABLE campaign_claim_history (
              campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
              claim_id TEXT NOT NULL,
              planning_revision INTEGER NOT NULL,
              claim_json TEXT NOT NULL,
              recorded_at INTEGER NOT NULL,
              PRIMARY KEY(campaign_id, claim_id, planning_revision)
            );
            CREATE INDEX campaign_claim_history_campaign_idx ON campaign_claim_history(campaign_id, planning_revision, claim_id);
            INSERT INTO campaign_claim_history(campaign_id, claim_id, planning_revision, claim_json, recorded_at)
              SELECT campaign_id, claim_id, planning_revision, claim_json, updated_at FROM campaign_claims;
          `);
        }
        this.db.exec("PRAGMA user_version=6");
      }
      if (version < 7) {
        const campaignTable = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='campaigns'").get();
        if (campaignTable) {
          const columns = this.db.prepare("PRAGMA table_info(campaigns)").all().map((column) => column.name);
          if (!columns.includes("quality_report_json")) {
            this.db.exec("ALTER TABLE campaigns ADD COLUMN quality_report_json TEXT");
          }
        }
        this.db.exec("PRAGMA user_version=7");
      }
      if (version < 8) {
        const columns = this.db.prepare("PRAGMA table_info(campaigns)").all().map((column) => column.name);
        if (!columns.includes("generation_json")) {
          this.db.exec("ALTER TABLE campaigns ADD COLUMN generation_json TEXT");
        }
        this.db.exec(`
          CREATE TABLE campaign_plan_revisions (
            campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
            planning_revision INTEGER NOT NULL,
            generation_json TEXT,
            quality_report_json TEXT,
            created_at INTEGER NOT NULL,
            PRIMARY KEY(campaign_id, planning_revision)
          );
          CREATE TABLE campaign_warning_acknowledgements (
            campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
            planning_revision INTEGER NOT NULL,
            finding_id TEXT NOT NULL,
            acknowledged_at INTEGER NOT NULL,
            PRIMARY KEY(campaign_id, planning_revision, finding_id)
          );
          CREATE INDEX campaign_warning_ack_campaign_idx
            ON campaign_warning_acknowledgements(campaign_id, planning_revision);
          PRAGMA user_version=8;
        `);
      }
      if (version < 9) {
        const resultTable = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_results'").get();
        if (resultTable) {
          const resultColumns = this.db.prepare("PRAGMA table_info(task_results)").all().map((column) => column.name);
          if (!resultColumns.includes("outcome")) this.db.exec("ALTER TABLE task_results ADD COLUMN outcome TEXT NOT NULL DEFAULT 'legacy_unknown'");
          if (!resultColumns.includes("acceptance_checks_json")) this.db.exec("ALTER TABLE task_results ADD COLUMN acceptance_checks_json TEXT NOT NULL DEFAULT '[]'");
          if (!resultColumns.includes("recommended_disposition")) this.db.exec("ALTER TABLE task_results ADD COLUMN recommended_disposition TEXT NOT NULL DEFAULT 'checkpoint'");
          if (!resultColumns.includes("completion_mode")) this.db.exec("ALTER TABLE task_results ADD COLUMN completion_mode TEXT NOT NULL DEFAULT 'legacy'");
        }
        this.db.exec("PRAGMA user_version=9");
      }
      if (version < 10) {
        const campaignTable = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='campaigns'").get();
        if (campaignTable) {
          const campaignColumns = this.db.prepare("PRAGMA table_info(campaigns)").all().map((column) => column.name);
          if (!campaignColumns.includes("current_stage_key")) this.db.exec("ALTER TABLE campaigns ADD COLUMN current_stage_key TEXT");
          if (!campaignColumns.includes("approved_impact")) this.db.exec("ALTER TABLE campaigns ADD COLUMN approved_impact TEXT");
          if (!campaignColumns.includes("approval_stage_key")) this.db.exec("ALTER TABLE campaigns ADD COLUMN approval_stage_key TEXT");
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS campaign_stages (
              campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
              stage_key TEXT NOT NULL,
              stage_order INTEGER NOT NULL,
              purpose TEXT NOT NULL,
              entry_criteria_json TEXT NOT NULL DEFAULT '[]',
              exit_criteria_json TEXT NOT NULL DEFAULT '[]',
              max_impact TEXT NOT NULL DEFAULT 'low',
              checkpoint_after INTEGER NOT NULL DEFAULT 0 CHECK (checkpoint_after IN (0,1)),
              gate_status TEXT NOT NULL DEFAULT 'locked' CHECK (gate_status IN ('active','locked','accepted')),
              gate_decision_json TEXT,
              opened_at INTEGER,
              accepted_at INTEGER,
              PRIMARY KEY(campaign_id, stage_key),
              UNIQUE(campaign_id, stage_order)
            );
            CREATE INDEX IF NOT EXISTS campaign_stages_order_idx ON campaign_stages(campaign_id, stage_order);
          `);
        }
        this.db.exec("PRAGMA user_version=10");
      }
      if (version < 11) {
        const campaignColumns = this.db.prepare("PRAGMA table_info(campaigns)").all().map((column) => column.name);
        if (!campaignColumns.includes("methodology_json")) this.db.exec("ALTER TABLE campaigns ADD COLUMN methodology_json TEXT");
        if (!campaignColumns.includes("methodology_requested_key")) this.db.exec("ALTER TABLE campaigns ADD COLUMN methodology_requested_key TEXT");
        const revisionColumns = this.db.prepare("PRAGMA table_info(campaign_plan_revisions)").all().map((column) => column.name);
        if (!revisionColumns.includes("methodology_json")) this.db.exec("ALTER TABLE campaign_plan_revisions ADD COLUMN methodology_json TEXT");
        const checkpointTable = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='campaign_checkpoints'").get();
        if (checkpointTable) {
          const checkpointColumns = this.db.prepare("PRAGMA table_info(campaign_checkpoints)").all().map((column) => column.name);
          if (!checkpointColumns.includes("methodology_json")) this.db.exec("ALTER TABLE campaign_checkpoints ADD COLUMN methodology_json TEXT");
        }
        this.db.exec("PRAGMA user_version=11");
      }
      if (version < 12) {
        const attemptTable = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_attempts'").get();
        if (attemptTable) {
          const columns = this.db.prepare("PRAGMA table_info(task_attempts)").all().map((column) => column.name);
          if (!columns.includes("cleanup_status")) this.db.exec("ALTER TABLE task_attempts ADD COLUMN cleanup_status TEXT NOT NULL DEFAULT 'not_required'");
          if (!columns.includes("cleanup_json")) this.db.exec("ALTER TABLE task_attempts ADD COLUMN cleanup_json TEXT");
        }
        this.db.exec("PRAGMA user_version=12");
      }
      if (version < 13) {
        const resultTable = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_results'").get();
        if (resultTable) {
          const columns = this.db.prepare("PRAGMA table_info(task_results)").all().map((column) => column.name);
          if (!columns.includes("run_evidence_json")) this.db.exec("ALTER TABLE task_results ADD COLUMN run_evidence_json TEXT NOT NULL DEFAULT '[]'");
        }
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS campaign_control_waivers (
            id TEXT PRIMARY KEY,
            campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
            control_key TEXT NOT NULL,
            rationale TEXT NOT NULL,
            claim_limitation TEXT NOT NULL,
            methodology_key TEXT,
            methodology_version TEXT,
            target_outcome TEXT,
            stage_key TEXT,
            expires_at TEXT,
            planning_revision INTEGER NOT NULL,
            checkpoint_id TEXT REFERENCES campaign_checkpoints(id),
            lifecycle_boundary TEXT NOT NULL CHECK (lifecycle_boundary IN ('pre_approval','checkpoint')),
            active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
            created_at INTEGER NOT NULL,
            revoked_at INTEGER,
            UNIQUE(campaign_id, control_key, planning_revision, lifecycle_boundary)
          );
          CREATE INDEX IF NOT EXISTS campaign_control_waivers_campaign_idx
            ON campaign_control_waivers(campaign_id, active, planning_revision);
          PRAGMA user_version=13;
        `);
      }
      if (version < 14) {
        const campaignTable = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='campaigns'").get();
        if (campaignTable) {
          const columns = this.db.prepare("PRAGMA table_info(campaigns)").all().map((column) => column.name);
          if (!columns.includes("resolve_references")) this.db.exec("ALTER TABLE campaigns ADD COLUMN resolve_references INTEGER NOT NULL DEFAULT 0 CHECK (resolve_references IN (0,1))");
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS campaign_external_sources (
              id TEXT PRIMARY KEY,
              campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
              original_uri TEXT NOT NULL,
              final_uri TEXT,
              status TEXT NOT NULL CHECK (status IN ('pending','resolved','blocked','failed')),
              retrieved_at TEXT,
              content_sha256 TEXT,
              content_type TEXT,
              byte_length INTEGER,
              extraction_status TEXT NOT NULL CHECK (extraction_status IN ('pending','extracted','unsupported_type','too_large','timeout','blocked','failed')),
              extracted_text TEXT NOT NULL DEFAULT '',
              redirects_json TEXT NOT NULL DEFAULT '[]',
              redactions_json TEXT NOT NULL DEFAULT '{}',
              error_code TEXT,
              error TEXT,
              created_at INTEGER NOT NULL,
              completed_at INTEGER
            );
            CREATE INDEX IF NOT EXISTS campaign_external_sources_campaign_idx
              ON campaign_external_sources(campaign_id, status, created_at);
          `);
        }
        this.db.exec("PRAGMA user_version=14");
      }
      if (version < 15) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS campaign_telemetry (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_type TEXT NOT NULL CHECK (event_type IN (
              'campaign_readiness_decided',
              'campaign_question_answered',
              'campaign_quality_evaluated',
              'campaign_approval_blocked',
              'campaign_stage_advanced',
              'task_outcome_recorded',
              'campaign_cleanup_state'
            )),
            fields_json TEXT NOT NULL,
            created_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS campaign_telemetry_created_idx ON campaign_telemetry(created_at);
          PRAGMA user_version=15;
        `);
      }
      });
    } finally {
      if (rebuildingCampaigns) this.db.exec("PRAGMA foreign_keys=ON");
    }
  }

  transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  close() {
    if (this.closed) return;
    this.db.close();
    this.closed = true;
  }

  telemetrySnapshot(options) {
    return this.telemetry.snapshot(options);
  }

  recordQualityEvaluation(ownerIdentity, quality, generation = {}, now = Date.now()) {
    if (!quality) return false;
    return this.telemetry.record(ownerIdentity, "campaign_quality_evaluated", qualityFields(quality, generation), now);
  }

  recordApprovalBlocked(ownerIdentity, id, blockingReasons, revision, now = Date.now()) {
    if (!this._campaignRow(ownerIdentity, id)) return false;
    const reasons = Array.isArray(blockingReasons) ? blockingReasons : [];
    const categories = [...new Set(reasons.map((reason) => blockerCategory(reason?.code)))].slice(0, 10);
    return this.telemetry.record(ownerIdentity, "campaign_approval_blocked", {
      ...telemetryVersions(),
      blockerCount: countBucket(reasons.length),
      blockerCategories: categories,
      revision: countBucket(revision),
    }, now);
  }

  credentialIsSet(ownerIdentity, instanceId) {
    return !!this.db.prepare("SELECT 1 FROM automation_credentials WHERE owner_identity=? AND instance_id=?").get(ownerIdentity, instanceId);
  }

  getCredential(ownerIdentity, instanceId) {
    return this.db.prepare("SELECT token FROM automation_credentials WHERE owner_identity=? AND instance_id=?").get(ownerIdentity, instanceId)?.token || null;
  }

  setCredential(ownerIdentity, instanceId, token, now = Date.now()) {
    this.db.prepare(`
      INSERT INTO automation_credentials(owner_identity, instance_id, token, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(owner_identity, instance_id) DO UPDATE SET token=excluded.token, updated_at=excluded.updated_at
    `).run(ownerIdentity, instanceId, token, now, now);
  }

  deleteCredential(ownerIdentity, instanceId) {
    return this.db.prepare("DELETE FROM automation_credentials WHERE owner_identity=? AND instance_id=?").run(ownerIdentity, instanceId).changes > 0;
  }

  _campaignRow(ownerIdentity, id) {
    if (!ID_RE.test(String(id || ""))) return null;
    return this.db.prepare("SELECT * FROM campaigns WHERE id=? AND owner_identity=?").get(id, ownerIdentity) || null;
  }

  getCampaignInternal(id) {
    if (!ID_RE.test(String(id || ""))) return null;
    return this.db.prepare("SELECT * FROM campaigns WHERE id=?").get(id) || null;
  }

  createCampaign(input, now = Date.now()) {
    const id = input.id || generateId("cmp");
    const objective = typeof input.objective === "string" ? input.objective.trim() : "";
    if (!ID_RE.test(id)) throw new Error("Invalid campaign id");
    if (!input.ownerIdentity || !input.instanceId || !objective) throw new Error("ownerIdentity, instanceId, and objective are required");
    const threshold = Number(input.checkpointThreshold || 5);
    if (!Number.isSafeInteger(threshold) || threshold < 1 || threshold > 100) throw new Error("checkpointThreshold must be between 1 and 100");
    const requestedMethodology = input.methodologyRequestedKey == null || input.methodologyRequestedKey === ""
      ? null : String(input.methodologyRequestedKey).trim();
    if (requestedMethodology && !ID_RE.test(requestedMethodology)) throw new Error("Invalid campaign methodology key");
    const intake = normalizeCampaignIntake(input);
    this.transaction(() => {
      this.db.prepare(`
        INSERT INTO campaigns(
          id, owner_identity, instance_id, objective, status, campaign_mode, target_outcome,
          inputs_json, resolve_references, device_snapshot_json, methodology_requested_key,
          checkpoint_threshold, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'planning', ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, input.ownerIdentity, input.instanceId, objective, intake.campaignMode, intake.targetOutcome,
        json(intake.researchMaterial), intake.resolveReferences ? 1 : 0, json(intake.deviceSnapshot),
        requestedMethodology, threshold, now, now
      );
      if (intake.resolveReferences) this._queueExternalSources(id, intake.researchMaterial.references, now);
      this._appendEvent(id, "campaign_created", {
        status: "planning",
        externalSourceCount: intake.resolveReferences ? intake.researchMaterial.references.length : 0,
      }, now);
    });
    return this.getCampaign(input.ownerIdentity, id);
  }

  getCampaign(ownerIdentity, id, { detail = true } = {}) {
    const row = this._campaignRow(ownerIdentity, id);
    if (!row) return null;
    const campaign = publicCampaign(row);
    const counts = this.db.prepare(`SELECT status, count(*) AS count FROM campaign_tasks WHERE campaign_id=? GROUP BY status`).all(id);
    campaign.taskCounts = Object.fromEntries(counts.map((item) => [item.status, item.count]));
    if (!detail) return campaign;
    campaign.questions = this.listQuestions(ownerIdentity, id, { activeOnly: true });
    campaign.answers = this.listAnswers(ownerIdentity, id);
    campaign.externalSources = this.listExternalSources(ownerIdentity, id);
    campaign.claims = this.listClaims(ownerIdentity, id);
    campaign.tasks = this.listTasks(ownerIdentity, id);
    campaign.stages = this.listStages(ownerIdentity, id);
    campaign.checkpoints = this.listCheckpoints(ownerIdentity, id);
    campaign.planRevisions = this.listPlanRevisions(ownerIdentity, id);
    campaign.warningAcknowledgements = this.listWarningAcknowledgements(ownerIdentity, id, campaign.revision);
    campaign.waivers = this.listControlWaivers(ownerIdentity, id);
    const planningRevision = campaign.planRevisions.at(-1)?.planningRevision || campaign.revision;
    campaign.controlState = evaluateCampaignControls({
      ...campaign,
      planningRevision,
      currentStageKey: campaign.currentStageKey,
    });
    campaign.limitations = [...new Set([...(campaign.limitations || []), ...campaign.controlState.limitations])];
    if (!campaign.controlState.fullyControlled) {
      const scopeFinding = (finding) =>
        finding && typeof finding === "object" && !Array.isArray(finding) && finding.status === "supported"
          ? {
              ...finding,
              status: "contested",
              limitations: [...new Set([...(finding.limitations || []), ...campaign.controlState.limitations])],
            }
          : finding;
      campaign.claims = campaign.claims.map(scopeFinding);
      campaign.keyFindings = campaign.keyFindings.map(scopeFinding);
      campaign.tasks = campaign.tasks.map((task) => task.result ? {
        ...task,
        result: { ...task.result, findings: task.result.findings.map(scopeFinding) },
      } : task);
    }
    return campaign;
  }

  listStages(ownerIdentity, campaignId) {
    if (!this._campaignRow(ownerIdentity, campaignId)) return [];
    return this.db.prepare("SELECT * FROM campaign_stages WHERE campaign_id=? ORDER BY stage_order")
      .all(campaignId).map(publicStage);
  }

  _queueExternalSources(campaignId, uris, now = Date.now()) {
    for (const uri of [...new Set(Array.isArray(uris) ? uris : [])]) {
      const id = generateId("src");
      const originalUri = safeSourceUri(uri);
      let failure = null;
      try { normalizeSourceResolutionRequest(uri); }
      catch (error) { failure = error; }
      this.db.prepare(`
        INSERT INTO campaign_external_sources(
          id, campaign_id, original_uri, status, extraction_status, error_code, error, created_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, campaignId, originalUri, failure ? "blocked" : "pending", failure ? "blocked" : "pending",
        failure?.code || null, failure ? String(failure.message).slice(0, 1_000) : null, now, failure ? now : null
      );
    }
  }

  listExternalSources(ownerIdentity, campaignId) {
    if (!this._campaignRow(ownerIdentity, campaignId)) return [];
    return this.db.prepare("SELECT * FROM campaign_external_sources WHERE campaign_id=? ORDER BY created_at, id")
      .all(campaignId).map(publicExternalSource);
  }

  pendingExternalSources(campaignId) {
    if (!ID_RE.test(String(campaignId || ""))) return [];
    return this.db.prepare("SELECT * FROM campaign_external_sources WHERE campaign_id=? AND status='pending' ORDER BY created_at, id")
      .all(campaignId).map(publicExternalSource);
  }

  completeExternalSource(campaignId, sourceId, result, now = Date.now()) {
    return this.transaction(() => {
      const source = this.db.prepare("SELECT * FROM campaign_external_sources WHERE id=? AND campaign_id=?").get(sourceId, campaignId);
      if (!source) return null;
      if (source.status !== "pending") throw lifecycle("External source is already terminal");
      if (result?.status !== "resolved" || result.extractionStatus !== "extracted" || !/^[a-f0-9]{64}$/.test(result.contentSha256 || "")) {
        throw new Error("Resolved external source requires extracted content and a SHA-256 hash");
      }
      this.db.prepare(`
        UPDATE campaign_external_sources SET final_uri=?, status='resolved', retrieved_at=?,
          content_sha256=?, content_type=?, byte_length=?, extraction_status='extracted',
          extracted_text=?, redirects_json=?, redactions_json=?, completed_at=?
        WHERE id=? AND campaign_id=?
      `).run(
        safeSourceUri(result.finalUri), result.retrievedAt, result.contentSha256, String(result.contentType || "").slice(0, 200),
        result.byteLength, String(result.extractedText || "").slice(0, 100_000),
        json(result.redirects || []), json(result.redactions || {}), now, sourceId, campaignId
      );
      this._appendEvent(campaignId, "external_source_resolved", { sourceId, status: "resolved" }, now);
      return publicExternalSource(this.db.prepare("SELECT * FROM campaign_external_sources WHERE id=?").get(sourceId));
    });
  }

  failExternalSource(campaignId, sourceId, failure, now = Date.now()) {
    return this.transaction(() => {
      const source = this.db.prepare("SELECT * FROM campaign_external_sources WHERE id=? AND campaign_id=?").get(sourceId, campaignId);
      if (!source) return null;
      if (source.status !== "pending") throw lifecycle("External source is already terminal");
      const blocked = failure instanceof CampaignSourceError && [
        "invalid_uri", "https_required", "url_credentials", "port_blocked", "host_not_allowed",
        "address_blocked", "remote_address_mismatch", "redirect_limit", "content_encoding",
      ].includes(failure.code);
      const extractionStatus = ["unsupported_type", "too_large", "timeout"].includes(failure?.extractionStatus)
        ? failure.extractionStatus : blocked ? "blocked" : "failed";
      this.db.prepare(`
        UPDATE campaign_external_sources SET status=?, extraction_status=?, error_code=?, error=?, completed_at=?
        WHERE id=? AND campaign_id=?
      `).run(
        blocked ? "blocked" : "failed", extractionStatus, String(failure?.code || "resolution_failed").slice(0, 100),
        String(failure?.message || "Source resolution failed").slice(0, 1_000), now, sourceId, campaignId
      );
      this._appendEvent(campaignId, "external_source_failed", {
        sourceId, status: blocked ? "blocked" : "failed", errorCode: String(failure?.code || "resolution_failed").slice(0, 100),
      }, now);
      return publicExternalSource(this.db.prepare("SELECT * FROM campaign_external_sources WHERE id=?").get(sourceId));
    });
  }

  listPlanRevisions(ownerIdentity, campaignId) {
    if (!this._campaignRow(ownerIdentity, campaignId)) return [];
    return this.db.prepare(`
      SELECT * FROM campaign_plan_revisions WHERE campaign_id=? ORDER BY planning_revision
    `).all(campaignId).map((row) => ({
      planningRevision: row.planning_revision,
      generation: parseJson(row.generation_json, null),
      quality: parseJson(row.quality_report_json, null),
      methodology: parseJson(row.methodology_json, LEGACY_METHODOLOGY),
      createdAt: row.created_at,
    }));
  }

  listControlWaivers(ownerIdentity, campaignId, { activeOnly = true } = {}) {
    if (!this._campaignRow(ownerIdentity, campaignId)) return [];
    const where = activeOnly ? " AND active=1" : "";
    return this.db.prepare(`SELECT * FROM campaign_control_waivers WHERE campaign_id=?${where} ORDER BY created_at, control_key`)
      .all(campaignId).map(publicWaiver);
  }

  waiveControl(ownerIdentity, campaignId, waiver, expectedRevision, now = Date.now()) {
    return this.transaction(() => {
      const campaign = this._campaignRow(ownerIdentity, campaignId);
      if (!campaign) return null;
      if (expectedRevision != null && campaign.revision !== expectedRevision) throw conflict("Campaign revision changed");
      const checkpoint = campaign.status === "checkpointing"
        ? this.db.prepare("SELECT id FROM campaign_checkpoints WHERE campaign_id=? AND status='running' ORDER BY sequence DESC LIMIT 1").get(campaignId)
        : null;
      if (campaign.status !== "awaiting_approval" && !checkpoint) {
        throw lifecycle("Controls may be waived only before approval or at a human checkpoint");
      }
      const methodology = parseJson(campaign.methodology_json, LEGACY_METHODOLOGY);
      const activePlanningRevision = this.db.prepare("SELECT max(planning_revision) planning_revision FROM campaign_plan_revisions WHERE campaign_id=?")
        .get(campaignId)?.planning_revision || campaign.revision;
      let normalized;
      try {
        normalized = normalizeControlWaiver({
          ...waiver,
          methodologyKey: methodology.key,
          methodologyVersion: methodology.version,
          targetOutcome: campaign.target_outcome,
          stageKey: campaign.current_stage_key,
          planningRevision: activePlanningRevision,
          checkpointId: checkpoint?.id || null,
          boundary: checkpoint ? "human_checkpoint" : "pre_approval",
        });
      } catch (error) {
        throw lifecycle(error.message);
      }
      if (!(methodology.requiredControls || []).some((control) => control.key === normalized.controlKey)) {
        throw lifecycle(`Unknown required control ${normalized.controlKey}`);
      }
      this.db.prepare("UPDATE campaign_control_waivers SET active=0, revoked_at=? WHERE campaign_id=? AND control_key=? AND active=1")
        .run(now, campaignId, normalized.controlKey);
      const id = generateId("wvr");
      this.db.prepare(`
        INSERT INTO campaign_control_waivers(
          id,campaign_id,control_key,rationale,claim_limitation,methodology_key,methodology_version,
          target_outcome,stage_key,expires_at,planning_revision,checkpoint_id,lifecycle_boundary,active,created_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)
      `).run(
        id, campaignId, normalized.controlKey, normalized.rationale, normalized.claimLimitation,
        normalized.methodologyKey, normalized.methodologyVersion, normalized.targetOutcome,
        normalized.stageKey, normalized.expiresAt, normalized.planningRevision, normalized.checkpointId,
        checkpoint ? "checkpoint" : "pre_approval", now
      );
      this.db.prepare("UPDATE campaigns SET revision=revision+1, updated_at=? WHERE id=?").run(now, campaignId);
      this._appendEvent(campaignId, "campaign_control_waived", {
        waiverId: id,
        controlKey: normalized.controlKey,
        boundary: normalized.boundary,
        claimLimitation: normalized.claimLimitation,
      }, now);
      return this.getCampaign(ownerIdentity, campaignId);
    });
  }

  listWarningAcknowledgements(ownerIdentity, campaignId, revision = null) {
    if (!this._campaignRow(ownerIdentity, campaignId)) return [];
    const rows = revision == null
      ? this.db.prepare("SELECT * FROM campaign_warning_acknowledgements WHERE campaign_id=? ORDER BY planning_revision, finding_id").all(campaignId)
      : this.db.prepare("SELECT * FROM campaign_warning_acknowledgements WHERE campaign_id=? AND planning_revision=? ORDER BY finding_id").all(campaignId, revision);
    return rows.map((row) => ({ findingId: row.finding_id, planningRevision: row.planning_revision, acknowledgedAt: row.acknowledged_at }));
  }

  acknowledgeWarnings(ownerIdentity, campaignId, findingIds, expectedRevision, now = Date.now()) {
    return this.transaction(() => {
      const row = this._campaignRow(ownerIdentity, campaignId);
      if (!row) return null;
      if (expectedRevision != null && row.revision !== expectedRevision) throw conflict("Campaign revision changed");
      if (row.status !== "awaiting_approval") throw lifecycle("Campaign is not awaiting approval");
      const material = new Set((parseJson(row.quality_report_json, null)?.findings || [])
        .filter((item) => item.severity === "warning" && item.material !== false).map((item) => item.id));
      for (const findingId of new Set(Array.isArray(findingIds) ? findingIds : [])) {
        if (!material.has(findingId)) throw new Error(`Finding ${findingId} is not an active material warning`);
        this.db.prepare(`
          INSERT INTO campaign_warning_acknowledgements(campaign_id, planning_revision, finding_id, acknowledged_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(campaign_id, planning_revision, finding_id) DO UPDATE SET acknowledged_at=excluded.acknowledged_at
        `).run(campaignId, row.revision, findingId, now);
      }
      this._appendEvent(campaignId, "campaign_warnings_acknowledged", { findingIds: [...new Set(findingIds)] }, now);
      return this.getCampaign(ownerIdentity, campaignId);
    });
  }

  listCampaigns(ownerIdentity, instanceId) {
    const rows = instanceId
      ? this.db.prepare("SELECT * FROM campaigns WHERE owner_identity=? AND instance_id=? ORDER BY updated_at DESC").all(ownerIdentity, instanceId)
      : this.db.prepare("SELECT * FROM campaigns WHERE owner_identity=? ORDER BY updated_at DESC").all(ownerIdentity);
    return rows.map((row) => this.getCampaign(ownerIdentity, row.id, { detail: false }));
  }

  updateCampaign(ownerIdentity, id, patch, expectedRevision, now = Date.now()) {
    return this.transaction(() => {
      const row = this._campaignRow(ownerIdentity, id);
      if (!row) return null;
      if (expectedRevision != null && row.revision !== expectedRevision) throw conflict("Campaign revision changed");
      if (!["planning", "needs_input", "unsupported", "awaiting_approval"].includes(row.status)) throw lifecycle("Campaign can only be edited before approval");
      const objective = patch.objective !== undefined ? String(patch.objective).trim() : row.objective;
      const threshold = patch.checkpointThreshold !== undefined ? Number(patch.checkpointThreshold) : row.checkpoint_threshold;
      if (!objective) throw new Error("objective is required");
      if (!Number.isSafeInteger(threshold) || threshold < 1 || threshold > 100) throw new Error("checkpointThreshold must be between 1 and 100");
      const groundingFields = ["campaignMode", "campaign_mode", "targetOutcome", "target_outcome", "researchMaterial", "inputs", "research", "resolveReferences", "resolve_references", "deviceSnapshot", "device_snapshot"];
      const intakeChanged = groundingFields.some((field) => Object.hasOwn(patch, field));
      const requestedMethodology = Object.hasOwn(patch, "methodologyRequestedKey")
        ? (patch.methodologyRequestedKey == null || patch.methodologyRequestedKey === "" ? null : String(patch.methodologyRequestedKey).trim())
        : row.methodology_requested_key;
      if (requestedMethodology && !ID_RE.test(requestedMethodology)) throw new Error("Invalid campaign methodology key");
      const methodologyChanged = requestedMethodology !== row.methodology_requested_key;
      const intake = normalizeCampaignIntake({
        campaignMode: row.campaign_mode,
        targetOutcome: row.target_outcome,
        researchMaterial: parseJson(row.inputs_json, {}),
        resolveReferences: !!row.resolve_references,
        deviceSnapshot: parseJson(row.device_snapshot_json, {}),
        ...patch,
      });
      const replan = row.status === "needs_input" || row.status === "unsupported" || objective !== row.objective || intakeChanged || methodologyChanged;
      const status = replan ? "planning" : row.status;
      this.db.prepare(`
        UPDATE campaigns SET objective=?, checkpoint_threshold=?, campaign_mode=?, target_outcome=?,
          inputs_json=?, resolve_references=?, device_snapshot_json=?, methodology_requested_key=?, methodology_json=CASE WHEN ? THEN NULL ELSE methodology_json END,
          status=?, disposition=CASE WHEN ? THEN NULL ELSE disposition END,
          questions_json=CASE WHEN ? THEN '[]' ELSE questions_json END,
          claims_json=CASE WHEN ? THEN '[]' ELSE claims_json END,
          assumptions_json=CASE WHEN ? THEN '[]' ELSE assumptions_json END,
          limitations_json=CASE WHEN ? THEN '[]' ELSE limitations_json END,
          success_criteria_json=CASE WHEN ? THEN '[]' ELSE success_criteria_json END,
          unsupported_reason=CASE WHEN ? THEN NULL ELSE unsupported_reason END,
          revision=revision+1, updated_at=?, validation_errors_json='[]', quality_report_json=NULL, generation_json=NULL, error=NULL WHERE id=?
      `).run(
        objective, threshold, intake.campaignMode, intake.targetOutcome, json(intake.researchMaterial),
        intake.resolveReferences ? 1 : 0, json(intake.deviceSnapshot), requestedMethodology, replan ? 1 : 0, status,
        replan ? 1 : 0, replan ? 1 : 0, replan ? 1 : 0, replan ? 1 : 0, replan ? 1 : 0, replan ? 1 : 0, replan ? 1 : 0,
        now, id
      );
      if (replan) {
        this.db.prepare("DELETE FROM campaign_tasks WHERE campaign_id=?").run(id);
        if (intake.resolveReferences) this._queueExternalSources(id, intake.researchMaterial.references, now);
        this.db.prepare("UPDATE campaign_questions SET active=0, updated_at=? WHERE campaign_id=?").run(now, id);
        this.db.prepare("UPDATE campaign_claims SET active=0, updated_at=? WHERE campaign_id=?").run(now, id);
        this.db.prepare("UPDATE campaign_control_waivers SET active=0, revoked_at=? WHERE campaign_id=? AND active=1").run(now, id);
      }
      this._appendEvent(id, "campaign_updated", { status }, now);
      return this.getCampaign(ownerIdentity, id);
    });
  }

  listQuestions(ownerIdentity, campaignId, { activeOnly = false } = {}) {
    if (!this._campaignRow(ownerIdentity, campaignId)) return [];
    const where = activeOnly ? " AND active=1" : "";
    return this.db.prepare(`SELECT question_json FROM campaign_questions WHERE campaign_id=?${where} ORDER BY created_at, question_key`).all(campaignId)
      .map((row) => parseJson(row.question_json, null)).filter(Boolean);
  }

  listAnswers(ownerIdentity, campaignId, { activeOnly = false } = {}) {
    if (!this._campaignRow(ownerIdentity, campaignId)) return [];
    const where = activeOnly ? " AND active=1" : "";
    return this.db.prepare(`SELECT * FROM campaign_answers WHERE campaign_id=?${where} ORDER BY question_key, version`).all(campaignId).map(publicAnswer);
  }

  listClaims(ownerIdentity, campaignId, { activeOnly = true } = {}) {
    if (!this._campaignRow(ownerIdentity, campaignId)) return [];
    const where = activeOnly ? " AND active=1" : "";
    return this.db.prepare(`SELECT * FROM campaign_claims WHERE campaign_id=?${where} ORDER BY created_at, claim_id`).all(campaignId)
      .map(publicClaim).filter(Boolean);
  }

  listClaimHistory(ownerIdentity, campaignId) {
    if (!this._campaignRow(ownerIdentity, campaignId)) return [];
    return this.db.prepare(`
      SELECT claim_json, planning_revision, recorded_at
      FROM campaign_claim_history WHERE campaign_id=? ORDER BY planning_revision, claim_id
    `).all(campaignId).map((row) => ({
      ...parseJson(row.claim_json, {}),
      planningRevision: row.planning_revision,
      recordedAt: row.recorded_at,
    }));
  }

  _claimSourceExists(campaign, source) {
    if (source.type === "campaign_input") {
      if (source.id === "objective") return true;
      const inputs = parseJson(campaign.inputs_json, {});
      if (source.id === "research_material") return Object.values(inputs).some((value) => Array.isArray(value) ? value.length : !!value);
      return Object.hasOwn(inputs, source.id) && (Array.isArray(inputs[source.id]) ? inputs[source.id].length > 0 : !!inputs[source.id]);
    }
    if (source.type === "device_snapshot") return Object.hasOwn(parseJson(campaign.device_snapshot_json, {}), source.id);
    if (source.type === "answer") return !!this.db.prepare("SELECT 1 FROM campaign_answers WHERE campaign_id=? AND id=?").get(campaign.id, source.id);
    if (source.type === "task_result") return !!this.db.prepare("SELECT 1 FROM task_results WHERE campaign_id=? AND id=?").get(campaign.id, source.id);
    if (source.type === "legacy_unknown") return source.id.startsWith("legacy-");
    if (source.type === "external_source") return !!this.db.prepare(`
      SELECT 1 FROM campaign_external_sources
      WHERE campaign_id=? AND id=? AND status='resolved' AND extraction_status='extracted'
        AND content_sha256 IS NOT NULL
    `).get(campaign.id, source.id);
    return !!this.resolveClaimSource?.({
      ownerIdentity: campaign.owner_identity,
      instanceId: campaign.instance_id,
      campaignId: campaign.id,
      source,
    });
  }

  _replaceClaims(campaign, claims, revision, now) {
    const normalized = Array.isArray(claims) ? claims : [];
    validateClaimSources(normalized, (source) => this._claimSourceExists(campaign, source), { campaignMode: campaign.campaign_mode });
    this.db.prepare("UPDATE campaign_claims SET active=0, updated_at=? WHERE campaign_id=?").run(now, campaign.id);
    for (const claim of normalized) {
      this.db.prepare(`
        INSERT INTO campaign_claims(campaign_id, claim_id, claim_json, planning_revision, active, created_at, updated_at)
        VALUES (?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT(campaign_id, claim_id) DO UPDATE SET claim_json=excluded.claim_json,
          planning_revision=excluded.planning_revision, active=1, updated_at=excluded.updated_at
      `).run(campaign.id, claim.id, json(claim), revision, now, now);
      this.db.prepare(`
        INSERT INTO campaign_claim_history(campaign_id, claim_id, planning_revision, claim_json, recorded_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(campaign_id, claim_id, planning_revision) DO UPDATE SET claim_json=excluded.claim_json, recorded_at=excluded.recorded_at
      `).run(campaign.id, claim.id, revision, json(claim), now);
      this.db.prepare("DELETE FROM campaign_claim_sources WHERE campaign_id=? AND claim_id=?").run(campaign.id, claim.id);
      for (const source of claim.sources) {
        this.db.prepare("INSERT INTO campaign_claim_sources(campaign_id, claim_id, source_type, source_id) VALUES (?, ?, ?, ?)")
          .run(campaign.id, claim.id, source.type, source.id);
      }
    }
  }

  submitAnswers(ownerIdentity, id, answers, expectedRevision, now = Date.now()) {
    return this.transaction(() => {
      const row = this._campaignRow(ownerIdentity, id);
      if (!row) return null;
      if (expectedRevision != null && row.revision !== expectedRevision) throw conflict("Campaign revision changed");
      if (row.status !== "needs_input") throw lifecycle("Campaign is not waiting for answers");
      const currentQuestions = parseJson(row.questions_json, []);
      const normalized = normalizeCampaignAnswers(answers, currentQuestions);
      const answeredTypes = new Set(normalized.map((answer) =>
        currentQuestions.find((question) => question.key === answer.questionKey)?.type || "unknown"));
      const oldestQuestion = this.db.prepare("SELECT min(created_at) created_at FROM campaign_questions WHERE campaign_id=? AND active=1").get(id)?.created_at || now;
      for (const answer of normalized) {
        const previous = this.db.prepare("SELECT * FROM campaign_answers WHERE campaign_id=? AND question_key=? AND active=1").get(id, answer.questionKey);
        const version = (previous?.version || 0) + 1;
        const answerId = generateId("ans");
        if (previous) this.db.prepare("UPDATE campaign_answers SET active=0 WHERE id=?").run(previous.id);
        this.db.prepare(`
          INSERT INTO campaign_answers(id, campaign_id, question_key, version, value_json, source_type, active, supersedes_id, created_at)
          VALUES (?, ?, ?, ?, ?, 'user', 1, ?, ?)
        `).run(answerId, id, answer.questionKey, version, json(answer.value), previous?.id || null, now);
      }
      const checkpointInput = this.db.prepare("SELECT 1 FROM campaign_checkpoints WHERE campaign_id=? LIMIT 1").get(id);
      const answerTelemetry = {
        questionType: answeredTypes.size === 1 ? [...answeredTypes][0] : "mixed",
        answerCount: countBucket(normalized.length),
        timeToAnswer: durationBucket(now - oldestQuestion),
      };
      if (checkpointInput) {
        this.db.prepare("UPDATE campaigns SET status='running', revision=revision+1, validation_errors_json='[]', error=NULL, updated_at=? WHERE id=?").run(now, id);
        this.db.prepare("UPDATE campaign_questions SET active=0, updated_at=? WHERE campaign_id=?").run(now, id);
        this._appendEvent(id, "campaign_answers_submitted", { answerCount: normalized.length, status: "running", checkpoint: true }, now);
        this.telemetry.record(ownerIdentity, "campaign_question_answered", {
          ...telemetryVersions(),
          ...answerTelemetry,
          dispositionChanged: false,
        }, now);
      } else {
        this.db.prepare(`
          UPDATE campaigns SET status='planning', disposition=NULL, claims_json='[]',
            assumptions_json='[]', limitations_json='[]', success_criteria_json='[]', unsupported_reason=NULL,
            revision=revision+1, validation_errors_json='[]', quality_report_json=NULL, generation_json=NULL, error=NULL, updated_at=? WHERE id=?
        `).run(now, id);
        this.db.prepare("DELETE FROM campaign_tasks WHERE campaign_id=?").run(id);
        this.db.prepare("UPDATE campaign_questions SET active=0, updated_at=? WHERE campaign_id=?").run(now, id);
        this.db.prepare("UPDATE campaign_claims SET active=0, updated_at=? WHERE campaign_id=?").run(now, id);
        this.db.prepare("UPDATE campaign_control_waivers SET active=0, revoked_at=? WHERE campaign_id=? AND active=1").run(now, id);
        this._appendEvent(id, "campaign_answers_submitted", {
          answerCount: normalized.length,
          status: "planning",
          answerTelemetry,
          telemetryResolved: false,
        }, now);
      }
      return this.getCampaign(ownerIdentity, id);
    });
  }

  _recordResolvedAnswerTelemetry(ownerIdentity, campaignId, disposition, now = Date.now()) {
    const row = this.db.prepare(`
      SELECT sequence, payload_json FROM campaign_events
      WHERE campaign_id=? AND event_type='campaign_answers_submitted'
      ORDER BY sequence DESC LIMIT 1
    `).get(campaignId);
    const payload = parseJson(row?.payload_json, null);
    if (!row || payload?.telemetryResolved !== false || !payload.answerTelemetry) return false;
    const recorded = this.telemetry.record(ownerIdentity, "campaign_question_answered", {
      ...telemetryVersions(),
      ...payload.answerTelemetry,
      dispositionChanged: disposition !== "needs_input",
    }, now);
    this.db.prepare("UPDATE campaign_events SET payload_json=? WHERE campaign_id=? AND sequence=?")
      .run(json({ ...payload, telemetryResolved: true }), campaignId, row.sequence);
    return recorded;
  }

  replanCampaign(ownerIdentity, id, expectedRevision, now = Date.now()) {
    return this.transaction(() => {
      const row = this._campaignRow(ownerIdentity, id);
      if (!row) return null;
      if (expectedRevision != null && row.revision !== expectedRevision) throw conflict("Campaign revision changed");
      if (!["needs_input", "unsupported", "awaiting_approval"].includes(row.status)) throw lifecycle("Campaign cannot be replanned now");
      this.db.prepare(`
        UPDATE campaigns SET status='planning', disposition=NULL, claims_json='[]',
          assumptions_json='[]', limitations_json='[]', success_criteria_json='[]', unsupported_reason=NULL,
          revision=revision+1, validation_errors_json='[]', quality_report_json=NULL, generation_json=NULL, error=NULL, updated_at=? WHERE id=?
      `).run(now, id);
      this.db.prepare("DELETE FROM campaign_tasks WHERE campaign_id=?").run(id);
      this.db.prepare("UPDATE campaign_questions SET active=0, updated_at=? WHERE campaign_id=?").run(now, id);
      this.db.prepare("UPDATE campaign_claims SET active=0, updated_at=? WHERE campaign_id=?").run(now, id);
      this.db.prepare("UPDATE campaign_control_waivers SET active=0, revoked_at=? WHERE campaign_id=? AND active=1").run(now, id);
      this._appendEvent(id, "campaign_replanning", { status: "planning" }, now);
      return this.getCampaign(ownerIdentity, id);
    });
  }

  installPlanningResult(ownerIdentity, id, result, { expectedRevision, knownTools, toolDefs, requireTaskContracts = false, generation = null, now = Date.now() } = {}) {
    const normalized = normalizePlanningResult(result);
    if (normalized.disposition === "ready") {
      const campaign = this.installPlan(ownerIdentity, id, normalized.tasks, {
        expectedRevision, knownTools, toolDefs, requireTaskContracts,
        planningResult: normalized, qualityReport: result?.quality || null,
        generation: generation || result?.generation || null, now,
      });
      this._recordResolvedAnswerTelemetry(ownerIdentity, id, "ready", now);
      return campaign;
    }
    return this.transaction(() => {
      const campaign = this._campaignRow(ownerIdentity, id);
      if (!campaign) return null;
      if (expectedRevision != null && campaign.revision !== expectedRevision) throw conflict("Campaign revision changed");
      if (!["planning", "needs_input", "unsupported", "awaiting_approval"].includes(campaign.status)) throw lifecycle("Campaign is not reviewable");
      this.db.prepare("DELETE FROM campaign_tasks WHERE campaign_id=?").run(id);
      this.db.prepare("UPDATE campaign_questions SET active=0, updated_at=? WHERE campaign_id=?").run(now, id);
      for (const question of normalized.questions) {
        this.db.prepare(`
          INSERT INTO campaign_questions(campaign_id, question_key, question_json, first_revision, last_revision, active, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 1, ?, ?)
          ON CONFLICT(campaign_id, question_key) DO UPDATE SET question_json=excluded.question_json,
            last_revision=excluded.last_revision, active=1, updated_at=excluded.updated_at
        `).run(id, question.key, json(question), campaign.revision + 1, campaign.revision + 1, now, now);
      }
      const campaignMode = campaign.campaign_mode === "unspecified" ? normalized.campaignMode : campaign.campaign_mode;
      this._replaceClaims({ ...campaign, campaign_mode: campaignMode }, normalized.claims, campaign.revision + 1, now);
      this.db.prepare(`
        UPDATE campaigns SET status=?, disposition=?, campaign_mode=?, questions_json=?, claims_json=?, assumptions_json=?,
          limitations_json=?, success_criteria_json=?, unsupported_reason=?, methodology_json=?, revision=revision+1,
          validation_errors_json='[]', quality_report_json=NULL, generation_json=NULL, error=NULL, updated_at=? WHERE id=?
      `).run(
        normalized.disposition, normalized.disposition, campaignMode,
        json(normalized.questions), json(normalized.claims), json(normalized.assumptions), json(normalized.limitations),
        json(normalized.campaignSuccessCriteria), normalized.unsupportedReason || null,
        normalized.methodology == null ? null : json(normalized.methodology), now, id
      );
      this._appendEvent(id, normalized.disposition === "needs_input" ? "campaign_needs_input" : "campaign_unsupported", {
        disposition: normalized.disposition,
        questionCount: normalized.questions.length,
      }, now);
      this.telemetry.record(ownerIdentity, "campaign_readiness_decided", {
        ...telemetryVersions(),
        disposition: normalized.disposition,
        campaignMode,
        methodology: methodologyCategory(normalized.methodology),
        questionCount: countBucket(normalized.questions.length),
        evidenceProfile: evidenceProfile(normalized.claims),
      }, now);
      this._recordResolvedAnswerTelemetry(ownerIdentity, id, normalized.disposition, now);
      return this.getCampaign(ownerIdentity, id);
    });
  }

  installPlan(ownerIdentity, id, tasks, { expectedRevision, knownTools, toolDefs, requireTaskContracts = false, approved = false, planningResult = null, qualityReport = null, generation = null, now = Date.now() } = {}) {
    return this.transaction(() => {
      const campaign = this._campaignRow(ownerIdentity, id);
      if (!campaign) return null;
      if (expectedRevision != null && campaign.revision !== expectedRevision) throw conflict("Campaign revision changed");
      if (!approved && !["planning", "awaiting_approval"].includes(campaign.status)) throw lifecycle("Campaign is not reviewable");
      if (approved && !["running", "checkpointing"].includes(campaign.status)) throw lifecycle("Campaign is not executing");
      const result = normalizePlanningResult({ ...(planningResult || {}), tasks });
      const validation = assertValidTaskGraph(result.tasks, { instanceId: campaign.instance_id, knownTools, requireTaskContracts });
      const stages = result.stages || [];
      const stageByKey = new Map(stages.map((stage) => [stage.key, stage]));
      for (const task of validation.tasks) {
        const stage = stageByKey.get(task.stageKey || stages[0]?.key);
        if (!stage) throw lifecycle(`Task ${task.key} references unknown stage ${task.stageKey || "(missing)"}`);
        task.stageKey = stage.key;
        if (IMPACT_RANK[task.impact.level] > IMPACT_RANK[stage.maxImpact]) {
          throw lifecycle(`Task ${task.key} exceeds stage ${stage.key} impact ceiling ${stage.maxImpact}`);
        }
      }
      const existing = new Map(this.db.prepare("SELECT task_key, id, status FROM campaign_tasks WHERE campaign_id=?").all(id).map((row) => [row.task_key, row]));
      if (approved) {
        for (const previous of existing.values()) {
          if (["running", "succeeded", "failed"].includes(previous.status)) {
            const replacement = validation.tasks.find((task) => task.key === previous.task_key);
            if (!replacement) throw lifecycle(`Checkpoint cannot remove immutable task ${previous.task_key}`);
          }
        }
      }
      this.db.prepare("DELETE FROM task_dependencies WHERE campaign_id=?").run(id);
      this.db.prepare("DELETE FROM task_resources WHERE campaign_id=?").run(id);
      for (const previous of existing.values()) {
        if (!validation.tasks.some((task) => task.key === previous.task_key)) {
          if (["running", "succeeded", "failed"].includes(previous.status)) throw lifecycle(`Cannot remove immutable task ${previous.task_key}`);
          this.db.prepare("DELETE FROM campaign_tasks WHERE id=?").run(previous.id);
        }
      }
      const ids = new Map();
      for (const task of validation.tasks) {
        const previous = existing.get(task.key);
        const taskId = previous?.id || generateId("tsk");
        ids.set(task.key, taskId);
        const immutable = previous && ["running", "succeeded", "failed"].includes(previous.status);
        if (immutable) continue;
        const status = approved && task.status === "draft" ? "pending" : task.status;
        this.db.prepare(`
          INSERT INTO campaign_tasks(id, campaign_id, task_key, title, instructions, context, priority, status, allowed_tools_json, max_attempts, contract_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(campaign_id, task_key) DO UPDATE SET title=excluded.title, instructions=excluded.instructions,
            context=excluded.context, priority=excluded.priority, status=excluded.status,
            allowed_tools_json=excluded.allowed_tools_json, max_attempts=excluded.max_attempts,
            contract_json=excluded.contract_json, updated_at=excluded.updated_at
        `).run(taskId, id, task.key, task.title, task.instructions, task.context, task.priority, status, json(task.allowedTools), task.maxAttempts, json(taskContract(task)), now, now);
      }
      for (const task of validation.tasks) {
        const taskId = ids.get(task.key);
        for (const dependency of task.dependencies) {
          this.db.prepare("INSERT INTO task_dependencies(campaign_id, task_id, dependency_task_id) VALUES (?, ?, ?)").run(id, taskId, ids.get(dependency));
        }
        for (const resource of task.resources) {
          this.db.prepare("INSERT INTO task_resources(campaign_id, task_id, resource_key, mode) VALUES (?, ?, ?, ?)").run(id, taskId, resource.key, resource.mode);
        }
      }
      const status = approved ? "running" : "awaiting_approval";
      if (!approved) {
        this.db.prepare("DELETE FROM campaign_stages WHERE campaign_id=?").run(id);
        for (const [index, stage] of stages.entries()) {
          this.db.prepare(`
            INSERT INTO campaign_stages(
              campaign_id, stage_key, stage_order, purpose, entry_criteria_json,
              exit_criteria_json, max_impact, checkpoint_after, gate_status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(id, stage.key, index, stage.purpose, json(stage.entryCriteria), json(stage.exitCriteria), stage.maxImpact, stage.checkpointAfter ? 1 : 0, index === 0 ? "active" : "locked");
        }
      }
      if (approved) {
        this.db.prepare(`UPDATE campaigns SET status=?, revision=revision+1, validation_errors_json='[]', quality_report_json=NULL, generation_json=NULL, error=NULL, updated_at=? WHERE id=?`).run(status, now, id);
      } else {
        const campaignMode = campaign.campaign_mode === "unspecified" ? result.campaignMode : campaign.campaign_mode;
        const generatedQuality = qualityReport || (toolDefs ? validateCampaignQuality({
          campaign: { campaignMode, targetOutcome: campaign.target_outcome },
          plan: { ...result, campaignMode, tasks: validation.tasks },
          toolDefs,
        }) : null);
        const quality = requireTaskContracts || validation.tasks.some((task) => task.contractVersion >= 1)
          ? generatedQuality
          : null;
        if (quality?.counts?.blocker) {
          const error = new Error("Campaign has unresolved semantic quality blockers");
          error.code = "CAMPAIGN_QUALITY_BLOCKED";
          error.qualityReport = quality;
          error.validationErrors = quality.findings.filter((item) => item.severity === "blocker");
          throw error;
        }
        this._replaceClaims({ ...campaign, campaign_mode: campaignMode }, result.claims, campaign.revision + 1, now);
        this.db.prepare(`
          UPDATE campaigns SET status=?, disposition='ready', campaign_mode=?, questions_json=?, claims_json=?,
            assumptions_json=?, limitations_json=?, success_criteria_json=?, current_stage_key=?, unsupported_reason=NULL,
            methodology_json=?, revision=revision+1, validation_errors_json='[]', quality_report_json=?, generation_json=?, error=NULL, updated_at=? WHERE id=?
        `).run(
          status, campaignMode, json(result.questions), json(result.claims), json(result.assumptions),
          json(result.limitations), json(result.campaignSuccessCriteria), stages[0]?.key || null,
          result.methodology == null ? null : json(result.methodology),
          quality == null ? null : json(quality), generation == null ? null : json(generation), now, id
        );
        const planningRevision = campaign.revision + 1;
        this.telemetry.record(ownerIdentity, "campaign_readiness_decided", {
          ...telemetryVersions(),
          disposition: "ready",
          campaignMode,
          methodology: methodologyCategory(result.methodology),
          questionCount: countBucket(result.questions.length),
          evidenceProfile: evidenceProfile(result.claims),
        }, now);
        this.db.prepare(`
          INSERT INTO campaign_plan_revisions(campaign_id, planning_revision, generation_json, quality_report_json, methodology_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(campaign_id, planning_revision) DO UPDATE SET generation_json=excluded.generation_json,
            quality_report_json=excluded.quality_report_json, methodology_json=excluded.methodology_json, created_at=excluded.created_at
        `).run(
          id, planningRevision, generation == null ? null : json(generation), quality == null ? null : json(quality),
          result.methodology == null ? null : json(result.methodology), now
        );
      }
      this._appendEvent(id, approved ? "checkpoint_applied" : "plan_ready", { taskCount: validation.tasks.length }, now);
      return this.getCampaign(ownerIdentity, id);
    });
  }

  setPlanningError(ownerIdentity, id, error, validationErrors = [], expectedRevision, now = Date.now()) {
    return this.transaction(() => {
      const row = this._campaignRow(ownerIdentity, id);
      if (!row) return null;
      if (expectedRevision != null && row.revision !== expectedRevision) throw conflict("Campaign revision changed");
      if (row.status !== "planning") throw lifecycle("Campaign is not planning");
      this.db.prepare("UPDATE campaigns SET error=?, validation_errors_json=?, revision=revision+1, updated_at=? WHERE id=?").run(String(error), json(validationErrors), now, id);
      this._appendEvent(id, "planning_failed", { error: String(error), validationErrors }, now);
      return this.getCampaign(ownerIdentity, id);
    });
  }

  validateCampaign(ownerIdentity, id, knownTools, toolDefs = null) {
    const campaign = this._campaignRow(ownerIdentity, id);
    if (!campaign) return null;
    const tasks = this.listTasks(ownerIdentity, id);
    const requireTaskContracts = tasks.some((task) => task.contractVersion >= 1);
    const graph = validateTaskGraph(tasks, { instanceId: campaign.instance_id, knownTools, requireTaskContracts });
    const quality = parseJson(campaign.quality_report_json, null) || (toolDefs && requireTaskContracts
      ? validateCampaignQuality({ campaign: publicCampaign(campaign), plan: { ...publicCampaign(campaign), tasks }, toolDefs })
      : null);
    return { ...graph, quality };
  }

  approveCampaign(ownerIdentity, id, expectedRevision, knownTools, now = Date.now()) {
    return this.transaction(() => {
      const row = this._campaignRow(ownerIdentity, id);
      if (!row) return null;
      if (expectedRevision != null && row.revision !== expectedRevision) throw conflict("Campaign revision changed");
      if (row.status !== "awaiting_approval") throw lifecycle("Campaign is not awaiting approval");
      if (row.disposition !== "ready") throw lifecycle("Only ready campaigns can be approved");
      const validation = assertValidTaskGraph(this.listTasks(ownerIdentity, id), { instanceId: row.instance_id, knownTools });
      const planningRevision = this.db.prepare("SELECT max(planning_revision) planning_revision FROM campaign_plan_revisions WHERE campaign_id=?")
        .get(id)?.planning_revision || row.revision;
      const controlState = evaluateCampaignControls({
        methodology: parseJson(row.methodology_json, LEGACY_METHODOLOGY),
        targetOutcome: row.target_outcome,
        currentStageKey: row.current_stage_key,
        planningRevision,
        tasks: validation.tasks,
        waivers: this.listControlWaivers(ownerIdentity, id),
      });
      if (controlState.controls.some((control) => !control.criterionIds.length && control.status !== "waived")) {
        throw lifecycle("Campaign is missing required structured control criteria or waivers");
      }
      const quality = parseJson(row.quality_report_json, null);
      const qualityBlockers = (quality?.findings || []).filter((item) => item.severity === "blocker");
      if (qualityBlockers.length) {
        const error = lifecycle("Campaign has unresolved semantic quality blockers");
        error.validationErrors = qualityBlockers;
        throw error;
      }
      if (quality?.critic?.status === "failed" && quality.critic.failurePolicy !== "deterministic_only") {
        throw lifecycle("Campaign critic failed under fail-closed policy");
      }
      const acknowledgements = new Set(this.listWarningAcknowledgements(ownerIdentity, id, row.revision).map((item) => item.findingId));
      const unacknowledged = (quality?.findings || []).filter((item) =>
        item.severity === "warning" && item.material !== false && !acknowledgements.has(item.id));
      if (unacknowledged.length) {
        const error = lifecycle("Material quality warnings require acknowledgement before approval");
        error.validationErrors = unacknowledged;
        throw error;
      }
      const currentStage = this.db.prepare("SELECT * FROM campaign_stages WHERE campaign_id=? AND stage_key=?").get(id, row.current_stage_key);
      const approvedImpact = currentStage?.max_impact || "destructive";
      const releasableTaskKeys = validation.tasks.filter((task) =>
        (!row.current_stage_key || !task.stageKey || task.stageKey === row.current_stage_key) &&
        IMPACT_RANK[task.impact?.level || "low"] <= IMPACT_RANK[approvedImpact]
      ).map((task) => task.key);
      if (!releasableTaskKeys.length && validation.tasks.length) {
        throw lifecycle("No task is releasable within the current stage and impact ceiling");
      }
      this.db.prepare("UPDATE campaign_tasks SET status='pending', updated_at=? WHERE campaign_id=? AND status='draft'").run(now, id);
      this.db.prepare("UPDATE campaigns SET status='running', approved_impact=?, approval_stage_key=?, revision=revision+1, approved_at=?, updated_at=?, validation_errors_json='[]' WHERE id=?")
        .run(approvedImpact, row.current_stage_key, now, now, id);
      this._appendEvent(id, "campaign_approved", {
        taskCount: validation.tasks.length,
        stageKey: row.current_stage_key || null,
        impactCeiling: approvedImpact,
        releasedTaskKeys: releasableTaskKeys,
        planningRevision: row.revision,
      }, now);
      return this.getCampaign(ownerIdentity, id);
    });
  }

  transitionCampaign(ownerIdentity, id, status, { expectedRevision, reason, now = Date.now() } = {}) {
    if (!["rejected", "cancelled"].includes(status)) throw lifecycle("Unsupported campaign transition");
    return this.transaction(() => {
      const row = this._campaignRow(ownerIdentity, id);
      if (!row) return null;
      if (expectedRevision != null && row.revision !== expectedRevision) throw conflict("Campaign revision changed");
      if (TERMINAL_CAMPAIGN_STATUSES.has(row.status)) throw lifecycle("Campaign is already terminal");
      if (status === "rejected" && !["planning", "needs_input", "unsupported", "awaiting_approval"].includes(row.status)) throw lifecycle("Only a draft campaign can be rejected");
      this.db.prepare("UPDATE task_attempts SET status='cancelled', error=COALESCE(error, ?), ended_at=? WHERE campaign_id=? AND status='running'").run(reason || "Campaign cancelled", now, id);
      this.db.prepare("DELETE FROM resource_leases WHERE campaign_id=?").run(id);
      this.db.prepare("UPDATE campaign_tasks SET status=?, error=COALESCE(error, ?), ended_at=?, updated_at=? WHERE campaign_id=? AND status IN ('draft','pending','running')").run(status, reason || `Campaign ${status}`, now, now, id);
      this.db.prepare("UPDATE campaigns SET status=?, error=?, revision=revision+1, ended_at=?, updated_at=? WHERE id=?").run(status, reason || null, now, now, id);
      this._appendEvent(id, `campaign_${status}`, { reason: reason || null }, now);
      return this.getCampaign(ownerIdentity, id);
    });
  }

  deleteCampaign(ownerIdentity, id) {
    const row = this._campaignRow(ownerIdentity, id);
    if (!row || !TERMINAL_CAMPAIGN_STATUSES.has(row.status)) return false;
    return this.db.prepare("DELETE FROM campaigns WHERE id=? AND owner_identity=?").run(id, ownerIdentity).changes > 0;
  }

  listTasks(ownerIdentity, campaignId) {
    if (!this._campaignRow(ownerIdentity, campaignId)) return [];
    const rows = this.db.prepare("SELECT * FROM campaign_tasks WHERE campaign_id=? ORDER BY priority DESC, created_at, task_key").all(campaignId);
    const dependencyRows = this.db.prepare(`
      SELECT d.task_id, p.task_key dependency_key FROM task_dependencies d
      JOIN campaign_tasks p ON p.id=d.dependency_task_id WHERE d.campaign_id=? ORDER BY p.task_key
    `).all(campaignId);
    const resourceRows = this.db.prepare("SELECT task_id, resource_key, mode FROM task_resources WHERE campaign_id=? ORDER BY resource_key").all(campaignId);
    return rows.map((row) => {
      const task = publicTask(row);
      task.dependencies = dependencyRows.filter((item) => item.task_id === row.id).map((item) => item.dependency_key);
      task.dependencyContracts = task.dependencyContracts?.length
        ? task.dependencyContracts
        : task.dependencies.map((taskKey) => ({ taskKey, requiredStatus: "succeeded", acceptedOutcomes: ["satisfied"], requiredEvidenceTypes: [], requiredCriteria: [] }));
      task.resources = resourceRows.filter((item) => item.task_id === row.id).map((item) => ({ key: item.resource_key, mode: item.mode }));
      task.attempts = this.db.prepare("SELECT * FROM task_attempts WHERE task_id=? ORDER BY attempt_number DESC").all(row.id).map(publicAttempt);
      task.result = publicResult(this.db.prepare("SELECT * FROM task_results WHERE task_id=? ORDER BY created_at DESC LIMIT 1").get(row.id));
      return task;
    });
  }

  getTask(ownerIdentity, campaignId, taskIdOrKey) {
    if (!this._campaignRow(ownerIdentity, campaignId)) return null;
    const row = this.db.prepare("SELECT * FROM campaign_tasks WHERE campaign_id=? AND (id=? OR task_key=?)").get(campaignId, taskIdOrKey, taskIdOrKey);
    return row ? this.listTasks(ownerIdentity, campaignId).find((task) => task.id === row.id) : null;
  }

  createTask(ownerIdentity, campaignId, task, expectedRevision, knownTools, toolDefs, now = Date.now()) {
    const campaign = this.getCampaign(ownerIdentity, campaignId);
    if (!campaign) return null;
    if (campaign.revision !== expectedRevision) throw conflict("Campaign revision changed");
    return this.installPlan(ownerIdentity, campaignId, [...campaign.tasks, task], {
      expectedRevision, knownTools, toolDefs, planningResult: campaign, now,
    });
  }

  updateTask(ownerIdentity, campaignId, taskIdOrKey, patch, expectedRevision, knownTools, toolDefs, now = Date.now()) {
    const campaign = this.getCampaign(ownerIdentity, campaignId);
    if (!campaign) return null;
    if (campaign.revision !== expectedRevision) throw conflict("Campaign revision changed");
    if (!["planning", "awaiting_approval"].includes(campaign.status)) throw lifecycle("Tasks can only be edited before approval");
    const index = campaign.tasks.findIndex((task) => task.id === taskIdOrKey || task.key === taskIdOrKey);
    if (index < 0) return null;
    campaign.tasks[index] = { ...campaign.tasks[index], ...patch, key: patch.key ?? campaign.tasks[index].key };
    return this.installPlan(ownerIdentity, campaignId, campaign.tasks, {
      expectedRevision, knownTools, toolDefs, planningResult: campaign, now,
    });
  }

  transitionTask(ownerIdentity, campaignId, taskIdOrKey, status, { expectedRevision, knownTools, toolDefs, reason, now = Date.now() } = {}) {
    if (!["rejected", "cancelled"].includes(status)) throw lifecycle("Unsupported task transition");
    const campaign = this.getCampaign(ownerIdentity, campaignId);
    if (!campaign) return null;
    if (expectedRevision != null && campaign.revision !== expectedRevision) throw conflict("Campaign revision changed");
    const task = campaign.tasks.find((item) => item.id === taskIdOrKey || item.key === taskIdOrKey);
    if (!task) return null;
    if (TERMINAL_TASK_STATUSES.has(task.status)) throw lifecycle("Task is already terminal");
    if (campaign.status === "running") {
      return this.transaction(() => {
        this.db.prepare("UPDATE task_attempts SET status='cancelled', error=?, ended_at=? WHERE task_id=? AND status='running'").run(reason || "Task cancelled", now, task.id);
        this.db.prepare("DELETE FROM resource_leases WHERE task_id=?").run(task.id);
        this.db.prepare("UPDATE campaign_tasks SET status='cancelled', error=?, ended_at=?, updated_at=? WHERE id=?").run(reason || "Task cancelled", now, now, task.id);
        this.db.prepare("UPDATE campaigns SET revision=revision+1, updated_at=? WHERE id=?").run(now, campaignId);
        this._appendEvent(campaignId, "task_cancelled", { taskId: task.id, taskKey: task.key, reason: reason || null }, now);
        return this.getCampaign(ownerIdentity, campaignId);
      });
    }
    if (!["planning", "awaiting_approval"].includes(campaign.status)) throw lifecycle("Task cannot be changed now");
    const replacement = campaign.tasks.map((item) => item.id === task.id ? { ...item, status } : item);
    return this.installPlan(ownerIdentity, campaignId, replacement, {
      expectedRevision: campaign.revision, knownTools, toolDefs, planningResult: campaign, now,
    });
  }

  dependencyBlocks(taskId) {
    const taskRow = this.db.prepare("SELECT * FROM campaign_tasks WHERE id=?").get(taskId);
    if (!taskRow) return [{ reason: "task not found" }];
    const task = publicTask(taskRow);
    const contracts = new Map((task.dependencyContracts || []).map((contract) => [contract.taskKey, contract]));
    const dependencies = this.db.prepare(`
      SELECT p.id, p.task_key, p.status FROM task_dependencies d
      JOIN campaign_tasks p ON p.id=d.dependency_task_id WHERE d.task_id=? ORDER BY p.task_key
    `).all(taskId);
    const blocks = [];
    const campaign = this.db.prepare("SELECT current_stage_key FROM campaigns WHERE id=?").get(taskRow.campaign_id);
    if (campaign?.current_stage_key && task.stageKey && task.stageKey !== campaign.current_stage_key) {
      blocks.push({ taskKey: task.key, stageKey: task.stageKey, currentStageKey: campaign.current_stage_key, reason: `stage ${task.stageKey} is locked; current stage is ${campaign.current_stage_key}` });
    }
    for (const prerequisite of dependencies) {
      const contract = contracts.get(prerequisite.task_key) || { acceptedOutcomes: ["satisfied"], requiredEvidenceTypes: [], requiredCriteria: [] };
      const result = publicResult(this.db.prepare("SELECT * FROM task_results WHERE task_id=? ORDER BY created_at DESC LIMIT 1").get(prerequisite.id));
      const accepted = contract.acceptedOutcomes?.length ? contract.acceptedOutcomes : ["satisfied"];
      const requiredStatus = contract.requiredStatus || "succeeded";
      if (prerequisite.status !== requiredStatus || !result || !accepted.includes(result.outcome)) {
        blocks.push({
          taskKey: task.key, prerequisiteKey: prerequisite.task_key,
          expectedOutcomes: accepted, actualOutcome: result?.outcome || "not_completed",
          reason: prerequisite.status !== requiredStatus ? `prerequisite status is ${prerequisite.status}; expected ${requiredStatus}` : `outcome ${result?.outcome || "missing"} is not accepted`,
        });
        continue;
      }
      const checks = new Map(result.acceptanceChecks.map((check) => [check.criterionId, check]));
      for (const criterionId of contract.requiredCriteria || []) {
        const check = checks.get(criterionId);
        if (check?.status !== "satisfied") blocks.push({
          taskKey: task.key, prerequisiteKey: prerequisite.task_key, criterionId,
          actualCriterionStatus: check?.status || "missing",
          reason: `required criterion ${criterionId} is not satisfied`,
        });
      }
      const evidenceTypes = new Set([
        ...result.acceptanceChecks.flatMap((check) => check.evidence.map((item) => item.type)),
        ...result.findings.flatMap((finding) => (finding.evidence || []).map((item) => item.type)),
        ...(result.artifacts.length ? ["artifact"] : []),
        "task_result",
      ]);
      for (const type of contract.requiredEvidenceTypes || []) {
        if (!evidenceTypes.has(type)) blocks.push({
          taskKey: task.key, prerequisiteKey: prerequisite.task_key, evidenceType: type,
          reason: `required evidence type ${type} was not produced`,
        });
      }
    }
    return blocks;
  }

  listReadyTasks(limit = 50) {
    const rows = this.db.prepare(`
      SELECT t.*, c.owner_identity, c.instance_id, c.objective campaign_objective,
             c.revision campaign_revision
      FROM campaign_tasks t JOIN campaigns c ON c.id=t.campaign_id
      WHERE c.status='running' AND t.status='pending'
      ORDER BY t.priority DESC, t.created_at LIMIT ?
    `).all(500).filter((row) => this.dependencyBlocks(row.id).length === 0)
      .slice(0, Math.max(1, Math.min(Number(limit) || 50, 500)));
    return rows.map((row) => ({ ...publicTask(row), ownerIdentity: row.owner_identity, instanceId: row.instance_id, campaignObjective: row.campaign_objective, campaignRevision: row.campaign_revision }));
  }

  _resourcesAvailable(taskId) {
    const resources = this.db.prepare("SELECT resource_key, mode FROM task_resources WHERE task_id=?").all(taskId);
    for (const resource of resources) {
      const conflictRow = this.db.prepare(`
        SELECT 1 FROM resource_leases WHERE resource_key=? AND (mode='exclusive' OR ?='exclusive') LIMIT 1
      `).get(resource.resource_key, resource.mode);
      if (conflictRow) return false;
    }
    return true;
  }

  claimTask(taskId, { model = null, now = Date.now() } = {}) {
    return this.transaction(() => {
      const row = this.db.prepare(`
        SELECT t.*, c.status campaign_status FROM campaign_tasks t JOIN campaigns c ON c.id=t.campaign_id WHERE t.id=?
      `).get(taskId);
      if (!row || row.status !== "pending" || row.campaign_status !== "running") return null;
      const blocked = this.dependencyBlocks(taskId);
      if (blocked.length || !this._resourcesAvailable(taskId) || row.attempt_count >= row.max_attempts) return null;
      const attemptId = generateId("att");
      const attemptNumber = row.attempt_count + 1;
      const taskContractValue = parseJson(row.contract_json, {});
      const cleanupStatus = taskContractValue.recovery?.finalizers?.length ? "pending" : "not_required";
      this.db.prepare(`INSERT INTO task_attempts(id, campaign_id, task_id, attempt_number, status, model, cleanup_status, created_at, started_at) VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?)`).run(attemptId, row.campaign_id, taskId, attemptNumber, model, cleanupStatus, now, now);
      this.db.prepare("UPDATE campaign_tasks SET status='running', attempt_count=?, error=NULL, started_at=COALESCE(started_at, ?), updated_at=? WHERE id=?").run(attemptNumber, now, now, taskId);
      const resources = this.db.prepare("SELECT resource_key, mode FROM task_resources WHERE task_id=?").all(taskId);
      for (const resource of resources) {
        this.db.prepare("INSERT INTO resource_leases(resource_key, attempt_id, campaign_id, task_id, mode, acquired_at) VALUES (?, ?, ?, ?, ?, ?)").run(resource.resource_key, attemptId, row.campaign_id, taskId, resource.mode, now);
      }
      this._appendEvent(row.campaign_id, "task_started", { taskId, attemptId, attemptNumber }, now);
      const task = publicTask(this.db.prepare("SELECT * FROM campaign_tasks WHERE id=?").get(taskId));
      task.attempt = publicAttempt(this.db.prepare("SELECT * FROM task_attempts WHERE id=?").get(attemptId));
      task.dependencies = this.db.prepare(`SELECT p.task_key FROM task_dependencies d JOIN campaign_tasks p ON p.id=d.dependency_task_id WHERE d.task_id=? ORDER BY p.task_key`).all(taskId).map((item) => item.task_key);
      task.dependencyContracts = task.dependencyContracts?.length
        ? task.dependencyContracts
        : task.dependencies.map((taskKey) => ({ taskKey, requiredStatus: "succeeded", acceptedOutcomes: ["satisfied"], requiredEvidenceTypes: [], requiredCriteria: [] }));
      task.resources = resources.map((resource) => ({ key: resource.resource_key, mode: resource.mode }));
      return task;
    });
  }

  completeAttempt(attemptId, result, { usage = null, now = Date.now() } = {}) {
    return this.transaction(() => {
      const attempt = this.db.prepare("SELECT * FROM task_attempts WHERE id=?").get(attemptId);
      if (!attempt || attempt.status !== "running") return null;
      const summary = typeof result?.summary === "string" ? result.summary.slice(0, 50_000) : "";
      if (!summary) throw new Error("Task result summary is required");
      const campaign = this.getCampaignInternal(attempt.campaign_id);
      const findings = Array.isArray(result.findings) ? result.findings.map((finding) =>
        finding && typeof finding === "object" && !Array.isArray(finding) ? { ...finding } : finding
      ) : [];
      for (const [index, finding] of findings.entries()) {
        if (!finding || typeof finding !== "object" || Array.isArray(finding)) continue;
        const evidence = Array.isArray(finding.evidence) ? finding.evidence : [];
        if (finding.status === "supported" && evidence.length === 0) throw new Error(`findings[${index}] supported findings require evidence`);
        if (campaign.campaign_mode === "synthetic" && finding.scope === "real_target" && finding.status === "supported") {
          throw new Error(`findings[${index}] cannot present a synthetic premise as real-target validation`);
        }
        for (const source of evidence) {
          if (!this._claimSourceExists(campaign, source)) throw new Error(`findings[${index}] references unknown ${source.type} source ${source.id}`);
        }
      }
      const outcome = ["satisfied", "inconclusive", "blocked", "failed"].includes(result?.outcome) ? result.outcome : "inconclusive";
      const runEvidence = normalizeRunEvidenceList(result?.runEvidence ?? result?.run_evidence);
      const methodologyControls = new Map((parseJson(campaign.methodology_json, LEGACY_METHODOLOGY).requiredControls || [])
        .map((control) => [control.key, control]));
      const existingRunIds = new Set(this.db.prepare(`
        SELECT result.run_evidence_json FROM task_results result
        WHERE result.campaign_id=? AND result.task_id<>?
      `).all(attempt.campaign_id, attempt.task_id)
        .flatMap((row) => parseJson(row.run_evidence_json, []))
        .map((run) => run.runId ?? run.run_id)
        .filter(Boolean));
      for (const [index, run] of runEvidence.entries()) {
        if (existingRunIds.has(run.runId)) throw new Error(`runEvidence[${index}] reuses campaign runId ${run.runId}`);
        for (const controlKey of run.controlKeys) {
          const control = methodologyControls.get(controlKey);
          if (!control) throw new Error(`runEvidence[${index}] references unknown control ${controlKey}`);
          if (run.controlRole !== control.controlRole) throw new Error(`runEvidence[${index}] role does not match control ${controlKey}`);
          if (control.instrumentationEnabled != null && run.instrumentationEnabled !== control.instrumentationEnabled) {
            throw new Error(`runEvidence[${index}] instrumentation does not match control ${controlKey}`);
          }
        }
        for (const source of run.evidence) {
          if (!this._claimSourceExists(campaign, source)) throw new Error(`runEvidence[${index}] references unknown ${source.type} source ${source.id}`);
        }
      }
      const acceptanceChecks = Array.isArray(result?.acceptanceChecks) ? result.acceptanceChecks : [];
      const task = publicTask(this.db.prepare("SELECT * FROM campaign_tasks WHERE id=?").get(attempt.task_id));
      const criteria = new Map((task.acceptanceCriteria || []).map((criterion) => [criterion.id, criterion]));
      const checked = new Map();
      for (const [index, check] of acceptanceChecks.entries()) {
        if (!criteria.has(check?.criterionId)) throw new Error(`acceptanceChecks[${index}] references unknown criterion ${check?.criterionId || "(missing)"}`);
        if (checked.has(check.criterionId)) throw new Error(`acceptanceChecks contains duplicate criterion ${check.criterionId}`);
        if (!["satisfied", "not_satisfied", "not_evaluated"].includes(check?.status)) throw new Error(`acceptanceChecks[${index}] has invalid status`);
        if (typeof check?.reason !== "string" || !check.reason.trim()) throw new Error(`acceptanceChecks[${index}] requires a reason`);
        const requirement = criteria.get(check.criterionId)?.reproducibility || {};
        const matchingRuns = runEvidence.filter((run) => requirement.controlKeys?.some((key) => run.controlKeys.includes(key)));
        const passingRuns = matchingRuns.filter((run) => run.controlOutcome === "passed");
        if (check.status === "satisfied" && requirement.controlKeys?.length && matchingRuns.length < (requirement.minimumDistinctRuns || 1)) {
          throw new Error(`acceptanceChecks[${index}] requires ${requirement.minimumDistinctRuns || 1} distinct run ids`);
        }
        if (check.status === "satisfied" && requirement.controlKeys?.length && passingRuns.length < (requirement.minimumPassingRuns || requirement.minimumDistinctRuns || 1)) {
          throw new Error(`acceptanceChecks[${index}] requires ${requirement.minimumPassingRuns || requirement.minimumDistinctRuns || 1} passing runs`);
        }
        if (check.status === "satisfied" && requirement.requireSameEnvironment && new Set(matchingRuns.map((run) => run.environmentId)).size > 1) throw new Error(`acceptanceChecks[${index}] requires one environment identifier`);
        if (check.status === "satisfied" && requirement.requireSameInput && new Set(matchingRuns.map((run) => run.inputHash)).size > 1) throw new Error(`acceptanceChecks[${index}] requires one input hash`);
        if (check.status === "satisfied" && requirement.requireStableSignature && new Set(passingRuns.map((run) => run.signature)).size > 1) throw new Error(`acceptanceChecks[${index}] requires a stable signature`);
        checked.set(check.criterionId, check);
        for (const source of Array.isArray(check?.evidence) ? check.evidence : []) {
          if (!this._claimSourceExists(campaign, source)) throw new Error(`acceptanceChecks[${index}] references unknown ${source.type} source ${source.id}`);
        }
      }
      for (const criterion of criteria.values()) {
        if (criterion.required !== false && !checked.has(criterion.id)) throw new Error(`required acceptance criterion ${criterion.id} was not evaluated`);
        if (outcome === "satisfied" && criterion.required !== false && checked.get(criterion.id)?.status !== "satisfied") {
          throw new Error(`satisfied outcome requires criterion ${criterion.id} to be satisfied`);
        }
      }
      const completionMode = ["explicit", "fallback", "legacy"].includes(result?.completionMode) ? result.completionMode : "fallback";
      if (completionMode === "fallback" && outcome === "satisfied") throw new Error("fallback completion cannot report a satisfied outcome");
      const recommendedDisposition = ["continue", "checkpoint", "stop"].includes(result?.recommendedDisposition)
        ? result.recommendedDisposition : outcome === "satisfied" ? "continue" : "checkpoint";
      const resultId = generateId("res");
      this.db.prepare(`INSERT INTO task_results(id, campaign_id, task_id, attempt_id, outcome, acceptance_checks_json, recommended_disposition, completion_mode, summary, findings_json, run_evidence_json, artifacts_json, limitations_json, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(resultId, attempt.campaign_id, attempt.task_id, attemptId, outcome, json(acceptanceChecks), recommendedDisposition, completionMode, summary, json(findings), json(runEvidence), json(result.artifacts || []), json(result.limitations || []), result.details == null ? null : json(result.details), now);
      this.db.prepare("UPDATE task_attempts SET status='succeeded', usage_json=?, ended_at=? WHERE id=?").run(usage == null ? null : json(usage), now, attemptId);
      if (attempt.cleanup_status === "not_required") {
        this.db.prepare("DELETE FROM resource_leases WHERE attempt_id=?").run(attemptId);
      }
      this.db.prepare("UPDATE campaign_tasks SET status='succeeded', error=NULL, ended_at=?, updated_at=? WHERE id=?").run(now, now, attempt.task_id);
      this.db.prepare("UPDATE campaigns SET completions_since_checkpoint=completions_since_checkpoint+1, revision=revision+1, updated_at=? WHERE id=?").run(now, attempt.campaign_id);
      this._appendEvent(attempt.campaign_id, "task_completed", { taskId: attempt.task_id, attemptId, resultId, outcome, completionMode }, now);
      const ownerIdentity = this.db.prepare("SELECT owner_identity FROM campaigns WHERE id=?").get(attempt.campaign_id)?.owner_identity;
      const evidenceCount = acceptanceChecks.reduce((total, check) => total + (Array.isArray(check.evidence) ? check.evidence.length : 0), 0);
      this.telemetry.record(ownerIdentity, "task_outcome_recorded", {
        ...telemetryVersions(),
        outcome,
        completionMode,
        impact: (() => {
          const level = parseJson(task.contract_json, {})?.impact?.level;
          return IMPACT_RANK[level] == null ? "unknown" : level;
        })(),
        attemptCount: countBucket(attempt.attempt_number),
        criterionCount: countBucket(acceptanceChecks.length),
        satisfiedCriteria: countBucket(acceptanceChecks.filter((check) => check.status === "satisfied").length),
        evidenceCount: countBucket(evidenceCount),
      }, now);
      return publicResult(this.db.prepare("SELECT * FROM task_results WHERE id=?").get(resultId));
    });
  }

  failAttempt(attemptId, error, { usage = null, interrupted = false, now = Date.now() } = {}) {
    return this.transaction(() => {
      const attempt = this.db.prepare("SELECT * FROM task_attempts WHERE id=?").get(attemptId);
      if (!attempt || attempt.status !== "running") return null;
      const task = this.db.prepare("SELECT * FROM campaign_tasks WHERE id=?").get(attempt.task_id);
      const retry = task.attempt_count < task.max_attempts;
      const attemptStatus = interrupted ? "interrupted" : "failed";
      this.db.prepare("UPDATE task_attempts SET status=?, error=?, usage_json=?, ended_at=? WHERE id=?").run(attemptStatus, String(error), usage == null ? null : json(usage), now, attemptId);
      if (attempt.cleanup_status === "not_required") {
        this.db.prepare("DELETE FROM resource_leases WHERE attempt_id=?").run(attemptId);
      }
      this.db.prepare("UPDATE campaign_tasks SET status=?, error=?, ended_at=?, updated_at=? WHERE id=?").run(retry ? "pending" : "failed", String(error), retry ? null : now, now, task.id);
      this.db.prepare("UPDATE campaigns SET revision=revision+1, updated_at=? WHERE id=?").run(now, attempt.campaign_id);
      this._appendEvent(attempt.campaign_id, retry ? "task_retrying" : "task_failed", { taskId: task.id, attemptId, error: String(error), interrupted, retry }, now);
      return { task: publicTask(this.db.prepare("SELECT * FROM campaign_tasks WHERE id=?").get(task.id)), exhausted: !retry };
    });
  }

  startAttemptCleanup(attemptId, now = Date.now()) {
    return this.transaction(() => {
      const attempt = this.db.prepare("SELECT * FROM task_attempts WHERE id=?").get(attemptId);
      if (!attempt || attempt.cleanup_status !== "pending") return null;
      this.db.prepare("UPDATE task_attempts SET cleanup_status='running' WHERE id=?").run(attemptId);
      this.db.prepare("UPDATE campaigns SET revision=revision+1, updated_at=? WHERE id=?").run(now, attempt.campaign_id);
      this._appendEvent(attempt.campaign_id, "task_cleanup_started", {
        taskId: attempt.task_id, attemptId,
      }, now);
      return publicAttempt(this.db.prepare("SELECT * FROM task_attempts WHERE id=?").get(attemptId));
    });
  }

  recordAttemptCleanup(attemptId, cleanup, now = Date.now()) {
    return this.transaction(() => {
      const attempt = this.db.prepare("SELECT * FROM task_attempts WHERE id=?").get(attemptId);
      if (!attempt) return null;
      const steps = Array.isArray(cleanup?.steps) ? cleanup.steps : [];
      const failedMandatory = steps.some((step) => step.mandatory !== false && step.status !== "succeeded");
      const status = failedMandatory ? "failed" : steps.length ? "succeeded" : "not_required";
      const summary = { status, steps, completedAt: now };
      this.db.prepare("UPDATE task_attempts SET cleanup_status=?, cleanup_json=? WHERE id=?").run(status, json(summary), attemptId);
      this.db.prepare("DELETE FROM resource_leases WHERE attempt_id=?").run(attemptId);
      this.db.prepare("UPDATE campaigns SET revision=revision+1, updated_at=? WHERE id=?").run(now, attempt.campaign_id);
      this._appendEvent(attempt.campaign_id, status === "failed" ? "task_cleanup_failed" : "task_cleanup_completed", {
        taskId: attempt.task_id, attemptId, cleanup: summary,
      }, now);
      const ownerIdentity = this.db.prepare("SELECT owner_identity FROM campaigns WHERE id=?").get(attempt.campaign_id)?.owner_identity;
      this.telemetry.record(ownerIdentity, "campaign_cleanup_state", {
        ...telemetryVersions(),
        status,
        required: steps.some((step) => step.mandatory !== false),
        actionCount: countBucket(steps.length),
      }, now);
      return summary;
    });
  }

  listActiveLeases() {
    return this.db.prepare("SELECT resource_key resourceKey, attempt_id attemptId, campaign_id campaignId, task_id taskId, mode, acquired_at acquiredAt FROM resource_leases ORDER BY acquired_at").all().map((row) => ({ ...row }));
  }

  campaignExecutionState(campaignId) {
    const campaign = this.getCampaignInternal(campaignId);
    if (!campaign) return null;
    const rows = this.db.prepare("SELECT status, count(*) count FROM campaign_tasks WHERE campaign_id=? GROUP BY status").all(campaignId);
    const counts = Object.fromEntries(rows.map((row) => [row.status, row.count]));
    const pending = this.db.prepare("SELECT id FROM campaign_tasks WHERE campaign_id=? AND status='pending'").all(campaignId);
    const ready = pending.filter((task) => this.dependencyBlocks(task.id).length === 0).length;
    const dependencyBlocks = pending.flatMap((task) => this.dependencyBlocks(task.id));
    const resultRows = this.db.prepare(`
      SELECT r.outcome, count(*) count FROM task_results r
      JOIN campaign_tasks t ON t.id=r.task_id WHERE t.campaign_id=? GROUP BY r.outcome
    `).all(campaignId);
    const outcomes = Object.fromEntries(resultRows.map((row) => [row.outcome || "legacy_unknown", row.count]));
    const currentStage = campaign.current_stage_key
      ? publicStage(this.db.prepare("SELECT * FROM campaign_stages WHERE campaign_id=? AND stage_key=?").get(campaignId, campaign.current_stage_key))
      : null;
    const stageRows = campaign.current_stage_key
      ? this.db.prepare("SELECT status, count(*) count FROM campaign_tasks WHERE campaign_id=? AND json_extract(contract_json, '$.stageKey')=? GROUP BY status").all(campaignId, campaign.current_stage_key)
      : [];
    const stageCounts = Object.fromEntries(stageRows.map((row) => [row.status, row.count]));
    const stageUnfinished = (stageCounts.draft || 0) + (stageCounts.pending || 0) + (stageCounts.running || 0);
    const nextStage = currentStage
      ? publicStage(this.db.prepare("SELECT * FROM campaign_stages WHERE campaign_id=? AND stage_order=?").get(campaignId, currentStage.order + 1))
      : null;
    const cleanupRows = this.db.prepare(`
      SELECT a.id attempt_id, a.task_id, t.task_key, a.cleanup_status, a.cleanup_json
      FROM task_attempts a JOIN campaign_tasks t ON t.id=a.task_id
      WHERE a.campaign_id=? AND a.cleanup_status IN ('pending','running','failed')
      ORDER BY a.created_at
    `).all(campaignId);
    const unresolvedCleanup = cleanupRows.map((row) => ({
      attemptId: row.attempt_id,
      taskId: row.task_id,
      taskKey: row.task_key,
      status: row.cleanup_status,
      cleanup: parseJson(row.cleanup_json, null),
    }));
    return {
      campaign: publicCampaign(campaign), counts, outcomes, dependencyBlocks, ready,
      running: counts.running || 0, unfinished: (counts.pending || 0) + (counts.running || 0),
      currentStage, nextStage, stageCounts, stageUnfinished, unresolvedCleanup,
    };
  }

  startCheckpoint(ownerIdentity, campaignId, trigger, input, expectedRevision, now = Date.now()) {
    if (!CHECKPOINT_TRIGGERS.has(trigger)) throw new Error("Invalid checkpoint trigger");
    return this.transaction(() => {
      const campaign = this._campaignRow(ownerIdentity, campaignId);
      if (!campaign) return null;
      if (expectedRevision != null && campaign.revision !== expectedRevision) throw conflict("Campaign revision changed");
      if (campaign.status !== "running") throw lifecycle("Campaign is not running");
      if (this.db.prepare("SELECT 1 FROM campaign_tasks WHERE campaign_id=? AND status='running' LIMIT 1").get(campaignId)) throw lifecycle("Checkpoint requires a stable graph with no running tasks");
      const sequence = (this.db.prepare("SELECT COALESCE(max(sequence),0)+1 sequence FROM campaign_checkpoints WHERE campaign_id=?").get(campaignId).sequence);
      const checkpointId = generateId("chk");
      this.db.prepare(`INSERT INTO campaign_checkpoints(id, campaign_id, sequence, trigger_reason, status, base_revision, input_json, methodology_json, created_at, started_at) VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?, ?)`)
        .run(checkpointId, campaignId, sequence, trigger, campaign.revision, json(input), campaign.methodology_json, now, now);
      this.db.prepare("UPDATE campaigns SET status='checkpointing', revision=revision+1, updated_at=? WHERE id=?").run(now, campaignId);
      this._appendEvent(campaignId, "checkpoint_started", { checkpointId, sequence, trigger }, now);
      return publicCheckpoint(this.db.prepare("SELECT * FROM campaign_checkpoints WHERE id=?").get(checkpointId));
    });
  }

  finishCheckpoint(ownerIdentity, checkpointId, output, { tasks, knownTools, toolDefs, usage = null, now = Date.now() } = {}) {
    return this.transaction(() => {
      const checkpoint = this.db.prepare(`SELECT p.*, c.owner_identity, c.instance_id, c.status campaign_status, c.revision campaign_revision FROM campaign_checkpoints p JOIN campaigns c ON c.id=p.campaign_id WHERE p.id=? AND c.owner_identity=?`).get(checkpointId, ownerIdentity);
      if (!checkpoint) return null;
      if (checkpoint.status !== "running" || checkpoint.campaign_status !== "checkpointing") throw lifecycle("Checkpoint is not running");
      const action = output?.action || (output?.complete ? (output.failed ? "fail" : "complete") : "revise");
      const campaignRow = this.db.prepare("SELECT * FROM campaigns WHERE id=?").get(checkpoint.campaign_id);
      const campaignCriteria = parseJson(campaignRow.success_criteria_json, []);
      const sourceExists = (source) => this._claimSourceExists(campaignRow, source);
      if (action === "complete") {
        if (!campaignCriteria.length) throw lifecycle("Campaign cannot complete without measurable campaign success criteria");
        const campaign = this.getCampaign(ownerIdentity, checkpoint.campaign_id);
        if (!campaign.controlState?.complete) throw lifecycle("Campaign cannot complete while required experimental controls remain incomplete");
        const unresolvedCleanup = this.db.prepare("SELECT count(*) count FROM task_attempts WHERE campaign_id=? AND cleanup_status IN ('pending','running','failed')").get(checkpoint.campaign_id).count;
        if (unresolvedCleanup) throw lifecycle("Campaign cannot complete while mandatory cleanup remains unresolved");
        validateCriterionChecks(campaignCriteria, output.campaignCriterionChecks, { completing: true, sourceExists });
      }
      if (action === "complete" || action === "fail") {
        const terminalStatus = action === "fail" ? "failed" : "completed";
        const taskReason = action === "fail"
          ? "Campaign ended at a failed checkpoint"
          : "Campaign objective completed at checkpoint";
        this.db.prepare("UPDATE campaign_tasks SET status='cancelled', error=COALESCE(error, ?), ended_at=?, updated_at=? WHERE campaign_id=? AND status IN ('draft','pending')")
          .run(taskReason, now, now, checkpoint.campaign_id);
        this.db.prepare("UPDATE campaigns SET status=?, summary=?, key_findings_json=?, completions_since_checkpoint=0, revision=revision+1, last_checkpoint_at=?, ended_at=?, updated_at=? WHERE id=?")
          .run(terminalStatus, output.summary || "", json(output.keyFindings || output.key_findings || []), now, now, now, checkpoint.campaign_id);
      } else if (action !== "needs_input") {
        const validation = assertValidTaskGraph(tasks, { instanceId: checkpoint.instance_id, knownTools });
        const currentCampaign = publicCampaign(this.db.prepare("SELECT * FROM campaigns WHERE id=?").get(checkpoint.campaign_id));
        const stages = this.db.prepare("SELECT * FROM campaign_stages WHERE campaign_id=? ORDER BY stage_order").all(checkpoint.campaign_id);
        const stageByKey = new Map(stages.map((stage) => [stage.stage_key, stage]));
        for (const task of validation.tasks) {
          const stage = stageByKey.get(task.stageKey || currentCampaign.currentStageKey);
          if (!stage) throw lifecycle(`Task ${task.key} references unknown stage ${task.stageKey || "(missing)"}`);
          task.stageKey = stage.stage_key;
          if (IMPACT_RANK[task.impact.level] > IMPACT_RANK[stage.max_impact]) throw lifecycle(`Task ${task.key} exceeds stage ${stage.stage_key} impact ceiling ${stage.max_impact}`);
        }
        const quality = validation.tasks.some((task) => task.contractVersion >= 1) && toolDefs
          ? validateCampaignQuality({
              campaign: currentCampaign,
              plan: { ...currentCampaign, tasks: validation.tasks },
              toolDefs,
            })
          : currentCampaign.quality;
        if (quality?.counts?.blocker) {
          const error = lifecycle("Checkpoint introduces unresolved semantic quality blockers");
          error.validationErrors = quality.findings.filter((item) => item.severity === "blocker");
          throw error;
        }
        const existing = new Map(this.db.prepare("SELECT task_key, id, status FROM campaign_tasks WHERE campaign_id=?").all(checkpoint.campaign_id).map((row) => [row.task_key, row]));
        for (const prior of existing.values()) {
          if (["running", "succeeded", "failed"].includes(prior.status)) {
            const candidate = validation.tasks.find((task) => task.key === prior.task_key);
            if (!candidate) throw lifecycle(`Checkpoint cannot remove immutable task ${prior.task_key}`);
            const oldTask = this.db.prepare("SELECT * FROM campaign_tasks WHERE id=?").get(prior.id);
            if (
              candidate.title !== oldTask.title ||
              candidate.instructions !== oldTask.instructions ||
              json(candidate.allowedTools) !== oldTask.allowed_tools_json ||
              json(taskContract(candidate)) !== (oldTask.contract_json || "{}")
            ) {
              throw lifecycle(`Checkpoint cannot modify immutable task ${prior.task_key}`);
            }
          }
        }
        this._replaceMutableGraph(checkpoint.campaign_id, validation.tasks, existing, checkpoint.instance_id, now);
        let status = "running";
        let currentStageKey = currentCampaign.currentStageKey;
        if (action === "advance") {
          const currentStage = stageByKey.get(currentCampaign.currentStageKey);
          if (!currentStage) throw lifecycle("Checkpoint cannot advance without a current stage");
          const nextStage = stages.find((stage) => stage.stage_order === currentStage.stage_order + 1);
          if (!nextStage) throw lifecycle("Checkpoint cannot advance beyond the final stage");
          const normalizeStageChecks = (checks) => (Array.isArray(checks) ? checks : []).map((check) => ({
            ...check,
            criterionId: String(check?.criterionId ?? check?.criterionIndex ?? ""),
          }));
          validateCriterionChecks(parseJson(currentStage.exit_criteria_json, []), normalizeStageChecks(output.stageExitChecks), {
            completing: true,
            sourceExists,
            label: `stage ${currentStage.stage_key} exit criterion`,
            idFor: (_criterion, index) => String(index),
          });
          validateCriterionChecks(parseJson(nextStage.entry_criteria_json, []), normalizeStageChecks(output.nextStageEntryChecks), {
            completing: true,
            sourceExists,
            label: `stage ${nextStage.stage_key} entry criterion`,
            idFor: (_criterion, index) => String(index),
          });
          this.db.prepare("UPDATE campaign_stages SET gate_status='accepted', gate_decision_json=?, accepted_at=? WHERE campaign_id=? AND stage_key=?")
            .run(json(output), now, checkpoint.campaign_id, currentStage.stage_key);
          this.db.prepare("UPDATE campaign_stages SET gate_status='active', opened_at=? WHERE campaign_id=? AND stage_key=?")
            .run(now, checkpoint.campaign_id, nextStage.stage_key);
          currentStageKey = nextStage.stage_key;
          if (IMPACT_RANK[nextStage.max_impact] > IMPACT_RANK[currentCampaign.approvedImpact || "none"]) status = "awaiting_approval";
          const impactDifference = IMPACT_RANK[nextStage.max_impact] - IMPACT_RANK[currentStage.max_impact];
          this.telemetry.record(ownerIdentity, "campaign_stage_advanced", {
            ...telemetryVersions(),
            previousImpact: currentStage.max_impact || "unknown",
            nextImpact: nextStage.max_impact || "unknown",
            impactDelta: impactDifference > 0 ? "increased" : impactDifference < 0 ? "decreased" : "unchanged",
            approvalRequired: status === "awaiting_approval",
            exitCriteria: countBucket(parseJson(currentStage.exit_criteria_json, []).length),
            entryCriteria: countBucket(parseJson(nextStage.entry_criteria_json, []).length),
          }, now);
        }
        this.db.prepare("UPDATE campaigns SET status=?, current_stage_key=?, quality_report_json=?, completions_since_checkpoint=0, revision=revision+1, last_checkpoint_at=?, updated_at=? WHERE id=?")
          .run(status, currentStageKey, quality == null ? null : json(quality), now, now, checkpoint.campaign_id);
      }
      if (action === "needs_input") {
        const questions = normalizeCampaignQuestions(output.questions);
        if (!questions.some((question) => question.blocking !== false)) throw lifecycle("needs_input checkpoint requires a blocking question");
        this.db.prepare("UPDATE campaign_questions SET active=0, updated_at=? WHERE campaign_id=?").run(now, checkpoint.campaign_id);
        for (const question of questions) {
          this.db.prepare(`
            INSERT INTO campaign_questions(campaign_id, question_key, question_json, first_revision, last_revision, active, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 1, ?, ?)
            ON CONFLICT(campaign_id, question_key) DO UPDATE SET question_json=excluded.question_json,
              last_revision=excluded.last_revision, active=1, updated_at=excluded.updated_at
          `).run(checkpoint.campaign_id, question.key, json(question), checkpoint.campaign_revision + 1, checkpoint.campaign_revision + 1, now, now);
        }
        this.db.prepare("UPDATE campaigns SET status='needs_input', questions_json=?, completions_since_checkpoint=0, revision=revision+1, last_checkpoint_at=?, updated_at=? WHERE id=?")
          .run(json(questions), now, now, checkpoint.campaign_id);
      }
      const campaign = this.db.prepare("SELECT revision FROM campaigns WHERE id=?").get(checkpoint.campaign_id);
      this.db.prepare("UPDATE campaign_checkpoints SET status='succeeded', graph_revision=?, output_json=?, usage_json=?, ended_at=? WHERE id=?")
        .run(campaign.revision, json(output), usage == null ? null : json(usage), now, checkpointId);
      this._appendEvent(checkpoint.campaign_id, "checkpoint_succeeded", { checkpointId, action, complete: action === "complete" || action === "fail" }, now);
      return this.getCampaign(ownerIdentity, checkpoint.campaign_id);
    });
  }

  _replaceMutableGraph(campaignId, tasks, existing, instanceId, now) {
    this.db.prepare("DELETE FROM task_dependencies WHERE campaign_id=?").run(campaignId);
    this.db.prepare("DELETE FROM task_resources WHERE campaign_id=?").run(campaignId);
    for (const prior of existing.values()) {
      if (!tasks.some((task) => task.key === prior.task_key)) this.db.prepare("DELETE FROM campaign_tasks WHERE id=?").run(prior.id);
    }
    const ids = new Map();
    for (const task of tasks) {
      const prior = existing.get(task.key);
      const id = prior?.id || generateId("tsk");
      ids.set(task.key, id);
      if (prior && ["succeeded", "failed"].includes(prior.status)) continue;
      const status = task.status === "draft" ? "pending" : task.status;
      this.db.prepare(`
        INSERT INTO campaign_tasks(id,campaign_id,task_key,title,instructions,context,priority,status,allowed_tools_json,max_attempts,contract_json,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(campaign_id,task_key) DO UPDATE SET title=excluded.title,instructions=excluded.instructions,context=excluded.context,
          priority=excluded.priority,status=excluded.status,allowed_tools_json=excluded.allowed_tools_json,max_attempts=excluded.max_attempts,
          contract_json=excluded.contract_json,updated_at=excluded.updated_at
      `).run(id, campaignId, task.key, task.title, task.instructions, task.context, task.priority, status, json(task.allowedTools), task.maxAttempts, json(taskContract(task)), now, now);
    }
    for (const task of tasks) {
      for (const dependency of task.dependencies) this.db.prepare("INSERT INTO task_dependencies(campaign_id,task_id,dependency_task_id) VALUES(?,?,?)").run(campaignId, ids.get(task.key), ids.get(dependency));
      for (const resource of task.resources) this.db.prepare("INSERT INTO task_resources(campaign_id,task_id,resource_key,mode) VALUES(?,?,?,?)").run(campaignId, ids.get(task.key), resource.key, resource.mode);
    }
  }

  failCheckpoint(ownerIdentity, checkpointId, error, now = Date.now()) {
    return this.transaction(() => {
      const checkpoint = this.db.prepare(`SELECT p.*, c.owner_identity FROM campaign_checkpoints p JOIN campaigns c ON c.id=p.campaign_id WHERE p.id=? AND c.owner_identity=?`).get(checkpointId, ownerIdentity);
      if (!checkpoint) return null;
      if (checkpoint.status !== "running") return publicCheckpoint(checkpoint);
      this.db.prepare("UPDATE campaign_checkpoints SET status='failed', error=?, ended_at=? WHERE id=?").run(String(error), now, checkpointId);
      this.db.prepare("UPDATE campaigns SET status='failed', error=?, revision=revision+1, last_checkpoint_at=?, ended_at=?, updated_at=? WHERE id=?").run(String(error), now, now, now, checkpoint.campaign_id);
      this._appendEvent(checkpoint.campaign_id, "checkpoint_failed", { checkpointId, error: String(error) }, now);
      return publicCheckpoint(this.db.prepare("SELECT * FROM campaign_checkpoints WHERE id=?").get(checkpointId));
    });
  }

  listCheckpoints(ownerIdentity, campaignId) {
    if (!this._campaignRow(ownerIdentity, campaignId)) return [];
    return this.db.prepare("SELECT * FROM campaign_checkpoints WHERE campaign_id=? ORDER BY sequence DESC").all(campaignId).map(publicCheckpoint);
  }

  _appendEvent(campaignId, type, payload, now = Date.now()) {
    const sequence = this.db.prepare("SELECT COALESCE(max(sequence),0)+1 sequence FROM campaign_events WHERE campaign_id=?").get(campaignId).sequence;
    this.db.prepare("INSERT INTO campaign_events(campaign_id, sequence, event_type, payload_json, created_at) VALUES (?, ?, ?, ?, ?)").run(campaignId, sequence, type, json(payload || {}), now);
    this.db.prepare(`DELETE FROM campaign_events WHERE campaign_id=? AND sequence <= (SELECT COALESCE(max(sequence),0)-1000 FROM campaign_events WHERE campaign_id=?)`).run(campaignId, campaignId);
    return sequence;
  }

  appendEvent(ownerIdentity, campaignId, type, payload, now = Date.now()) {
    if (!this._campaignRow(ownerIdentity, campaignId)) return null;
    return this._appendEvent(campaignId, type, payload, now);
  }

  listEvents(ownerIdentity, campaignId, afterSequence = 0, limit = 1000) {
    if (!this._campaignRow(ownerIdentity, campaignId)) return [];
    return this.db.prepare("SELECT * FROM campaign_events WHERE campaign_id=? AND sequence>? ORDER BY sequence LIMIT ?")
      .all(campaignId, Number(afterSequence) || 0, Math.max(1, Math.min(Number(limit) || 1000, 1000)))
      .map((row) => ({ sequence: row.sequence, type: row.event_type, payload: parseJson(row.payload_json, {}), createdAt: row.created_at }));
  }

  reconcileOnBoot(now = Date.now()) {
    return this.transaction(() => {
      const running = this.db.prepare("SELECT * FROM task_attempts WHERE status='running'").all();
      let retrying = 0;
      let exhausted = 0;
      for (const attempt of running) {
        const task = this.db.prepare("SELECT * FROM campaign_tasks WHERE id=?").get(attempt.task_id);
        const retry = task && task.attempt_count < task.max_attempts;
        this.db.prepare("UPDATE task_attempts SET status='interrupted', error=COALESCE(error,'Buddy restarted during execution'), ended_at=? WHERE id=?").run(now, attempt.id);
        this.db.prepare("UPDATE campaign_tasks SET status=?, error='Buddy restarted during execution', ended_at=?, updated_at=? WHERE id=?").run(retry ? "pending" : "failed", retry ? null : now, now, attempt.task_id);
        this.db.prepare("UPDATE campaigns SET revision=revision+1, updated_at=? WHERE id=? AND status IN ('running','checkpointing')").run(now, attempt.campaign_id);
        this._appendEvent(attempt.campaign_id, retry ? "task_retrying" : "task_failed", { taskId: attempt.task_id, attemptId: attempt.id, interrupted: true, retry }, now);
        if (retry) retrying++; else exhausted++;
      }
      const unresolvedCleanup = this.db.prepare("SELECT * FROM task_attempts WHERE cleanup_status IN ('pending','running')").all();
      for (const attempt of unresolvedCleanup) {
        const cleanup = parseJson(attempt.cleanup_json, {});
        const summary = {
          status: "failed",
          steps: Array.isArray(cleanup.steps) ? cleanup.steps : [],
          completedAt: now,
          error: "Buddy restarted before cleanup completion was verified",
        };
        this.db.prepare("UPDATE task_attempts SET cleanup_status='failed', cleanup_json=? WHERE id=?").run(json(summary), attempt.id);
        this.db.prepare("UPDATE campaigns SET revision=revision+1, updated_at=? WHERE id=?").run(now, attempt.campaign_id);
        this._appendEvent(attempt.campaign_id, "task_cleanup_failed", {
          taskId: attempt.task_id, attemptId: attempt.id, cleanup: summary, interrupted: true,
        }, now);
      }
      const checkpoints = this.db.prepare("SELECT * FROM campaign_checkpoints WHERE status='running'").all();
      for (const checkpoint of checkpoints) {
        this.db.prepare("UPDATE campaign_checkpoints SET status='interrupted', error='Buddy restarted during checkpoint', ended_at=? WHERE id=?").run(now, checkpoint.id);
        this.db.prepare("UPDATE campaigns SET status='running', revision=revision+1, updated_at=? WHERE id=? AND status='checkpointing'").run(now, checkpoint.campaign_id);
        this._appendEvent(checkpoint.campaign_id, "checkpoint_interrupted", { checkpointId: checkpoint.id }, now);
      }
      const leases = this.db.prepare("DELETE FROM resource_leases").run().changes;
      return { attempts: running.length, retrying, exhausted, cleanup: unresolvedCleanup.length, checkpoints: checkpoints.length, leases };
    });
  }
}
