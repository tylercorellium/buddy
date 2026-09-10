import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import {
  assertValidTaskGraph,
  CAMPAIGN_STATUSES,
  TERMINAL_CAMPAIGN_STATUSES,
  TERMINAL_TASK_STATUSES,
  validateTaskGraph,
} from "./campaignGraph.mjs";

const DEFAULT_DB = path.join(process.env.BUDDY_STATE_DIR || "/var/lib/corellium-buddy", "scheduler.db");
const ID_RE = /^[a-z0-9-]+$/;
const CHECKPOINT_TRIGGERS = new Set(["completion_threshold", "blocked", "retries_exhausted", "final"]);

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

function publicCampaign(row) {
  if (!row) return null;
  return {
    id: row.id,
    instanceId: row.instance_id,
    objective: row.objective,
    status: row.status,
    revision: row.revision,
    checkpointThreshold: row.checkpoint_threshold,
    completionsSinceCheckpoint: row.completions_since_checkpoint,
    summary: row.summary,
    keyFindings: parseJson(row.key_findings_json, []),
    validationErrors: parseJson(row.validation_errors_json, []),
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    approvedAt: row.approved_at,
    endedAt: row.ended_at,
    lastCheckpointAt: row.last_checkpoint_at,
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
    summary: row.summary,
    findings: parseJson(row.findings_json, []),
    artifacts: parseJson(row.artifacts_json, []),
    details: parseJson(row.details_json, null),
    createdAt: row.created_at,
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
    usage: parseJson(row.usage_json, null),
    error: row.error,
    createdAt: row.created_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  };
}

export class CampaignStore {
  constructor(dbPath = process.env.BUDDY_SCHEDULER_DB || DEFAULT_DB) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(dbPath);
    this.closed = false;
    if (dbPath !== ":memory:") {
      try { fs.chmodSync(dbPath, 0o600); } catch {}
    }
    this.db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
    this.migrate();
  }

  migrate() {
    const version = this.db.prepare("PRAGMA user_version").get().user_version;
    if (version > 2) throw new Error(`Unsupported campaign database version ${version}`);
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
    });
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
    this.transaction(() => {
      this.db.prepare(`
        INSERT INTO campaigns(id, owner_identity, instance_id, objective, status, checkpoint_threshold, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'planning', ?, ?, ?)
      `).run(id, input.ownerIdentity, input.instanceId, objective, threshold, now, now);
      this._appendEvent(id, "campaign_created", { status: "planning" }, now);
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
    campaign.tasks = this.listTasks(ownerIdentity, id);
    campaign.checkpoints = this.listCheckpoints(ownerIdentity, id);
    return campaign;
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
      if (!["planning", "awaiting_approval"].includes(row.status)) throw lifecycle("Campaign can only be edited before approval");
      const objective = patch.objective !== undefined ? String(patch.objective).trim() : row.objective;
      const threshold = patch.checkpointThreshold !== undefined ? Number(patch.checkpointThreshold) : row.checkpoint_threshold;
      if (!objective) throw new Error("objective is required");
      if (!Number.isSafeInteger(threshold) || threshold < 1 || threshold > 100) throw new Error("checkpointThreshold must be between 1 and 100");
      const status = patch.objective !== undefined && objective !== row.objective ? "planning" : row.status;
      this.db.prepare(`UPDATE campaigns SET objective=?, checkpoint_threshold=?, status=?, revision=revision+1, updated_at=?, validation_errors_json='[]', error=NULL WHERE id=?`).run(objective, threshold, status, now, id);
      if (status === "planning") this.db.prepare("DELETE FROM campaign_tasks WHERE campaign_id=?").run(id);
      this._appendEvent(id, "campaign_updated", { status }, now);
      return this.getCampaign(ownerIdentity, id);
    });
  }

  installPlan(ownerIdentity, id, tasks, { expectedRevision, knownTools, approved = false, now = Date.now() } = {}) {
    return this.transaction(() => {
      const campaign = this._campaignRow(ownerIdentity, id);
      if (!campaign) return null;
      if (expectedRevision != null && campaign.revision !== expectedRevision) throw conflict("Campaign revision changed");
      if (!approved && !["planning", "awaiting_approval"].includes(campaign.status)) throw lifecycle("Campaign is not reviewable");
      if (approved && !["running", "checkpointing"].includes(campaign.status)) throw lifecycle("Campaign is not executing");
      const validation = assertValidTaskGraph(tasks, { instanceId: campaign.instance_id, knownTools });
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
          INSERT INTO campaign_tasks(id, campaign_id, task_key, title, instructions, context, priority, status, allowed_tools_json, max_attempts, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(campaign_id, task_key) DO UPDATE SET title=excluded.title, instructions=excluded.instructions,
            context=excluded.context, priority=excluded.priority, status=excluded.status,
            allowed_tools_json=excluded.allowed_tools_json, max_attempts=excluded.max_attempts, updated_at=excluded.updated_at
        `).run(taskId, id, task.key, task.title, task.instructions, task.context, task.priority, status, json(task.allowedTools), task.maxAttempts, now, now);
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
      this.db.prepare(`UPDATE campaigns SET status=?, revision=revision+1, validation_errors_json='[]', error=NULL, updated_at=? WHERE id=?`).run(status, now, id);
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

  validateCampaign(ownerIdentity, id, knownTools) {
    const campaign = this._campaignRow(ownerIdentity, id);
    if (!campaign) return null;
    return validateTaskGraph(this.listTasks(ownerIdentity, id), { instanceId: campaign.instance_id, knownTools });
  }

  approveCampaign(ownerIdentity, id, expectedRevision, knownTools, now = Date.now()) {
    return this.transaction(() => {
      const row = this._campaignRow(ownerIdentity, id);
      if (!row) return null;
      if (expectedRevision != null && row.revision !== expectedRevision) throw conflict("Campaign revision changed");
      if (row.status !== "awaiting_approval") throw lifecycle("Campaign is not awaiting approval");
      const validation = assertValidTaskGraph(this.listTasks(ownerIdentity, id), { instanceId: row.instance_id, knownTools });
      this.db.prepare("UPDATE campaign_tasks SET status='pending', updated_at=? WHERE campaign_id=? AND status='draft'").run(now, id);
      this.db.prepare("UPDATE campaigns SET status='running', revision=revision+1, approved_at=?, updated_at=?, validation_errors_json='[]' WHERE id=?").run(now, now, id);
      this._appendEvent(id, "campaign_approved", { taskCount: validation.tasks.length }, now);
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
      if (status === "rejected" && !["planning", "awaiting_approval"].includes(row.status)) throw lifecycle("Only a draft campaign can be rejected");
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

  createTask(ownerIdentity, campaignId, task, expectedRevision, knownTools, now = Date.now()) {
    const campaign = this.getCampaign(ownerIdentity, campaignId);
    if (!campaign) return null;
    if (campaign.revision !== expectedRevision) throw conflict("Campaign revision changed");
    return this.installPlan(ownerIdentity, campaignId, [...campaign.tasks, task], { expectedRevision, knownTools, now });
  }

  updateTask(ownerIdentity, campaignId, taskIdOrKey, patch, expectedRevision, knownTools, now = Date.now()) {
    const campaign = this.getCampaign(ownerIdentity, campaignId);
    if (!campaign) return null;
    if (campaign.revision !== expectedRevision) throw conflict("Campaign revision changed");
    if (!["planning", "awaiting_approval"].includes(campaign.status)) throw lifecycle("Tasks can only be edited before approval");
    const index = campaign.tasks.findIndex((task) => task.id === taskIdOrKey || task.key === taskIdOrKey);
    if (index < 0) return null;
    campaign.tasks[index] = { ...campaign.tasks[index], ...patch, key: patch.key ?? campaign.tasks[index].key };
    return this.installPlan(ownerIdentity, campaignId, campaign.tasks, { expectedRevision, knownTools, now });
  }

  transitionTask(ownerIdentity, campaignId, taskIdOrKey, status, { expectedRevision, knownTools, reason, now = Date.now() } = {}) {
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
    return this.installPlan(ownerIdentity, campaignId, replacement, { expectedRevision: campaign.revision, knownTools, now });
  }

  listReadyTasks(limit = 50) {
    const rows = this.db.prepare(`
      SELECT t.*, c.owner_identity, c.instance_id, c.objective campaign_objective,
             c.revision campaign_revision
      FROM campaign_tasks t JOIN campaigns c ON c.id=t.campaign_id
      WHERE c.status='running' AND t.status='pending'
        AND NOT EXISTS (
          SELECT 1 FROM task_dependencies d JOIN campaign_tasks p ON p.id=d.dependency_task_id
          WHERE d.task_id=t.id AND p.status<>'succeeded'
        )
      ORDER BY t.priority DESC, t.created_at LIMIT ?
    `).all(Math.max(1, Math.min(Number(limit) || 50, 500)));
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
      const blocked = this.db.prepare(`
        SELECT 1 FROM task_dependencies d JOIN campaign_tasks p ON p.id=d.dependency_task_id
        WHERE d.task_id=? AND p.status<>'succeeded' LIMIT 1
      `).get(taskId);
      if (blocked || !this._resourcesAvailable(taskId) || row.attempt_count >= row.max_attempts) return null;
      const attemptId = generateId("att");
      const attemptNumber = row.attempt_count + 1;
      this.db.prepare(`INSERT INTO task_attempts(id, campaign_id, task_id, attempt_number, status, model, created_at, started_at) VALUES (?, ?, ?, ?, 'running', ?, ?, ?)`).run(attemptId, row.campaign_id, taskId, attemptNumber, model, now, now);
      this.db.prepare("UPDATE campaign_tasks SET status='running', attempt_count=?, error=NULL, started_at=COALESCE(started_at, ?), updated_at=? WHERE id=?").run(attemptNumber, now, now, taskId);
      const resources = this.db.prepare("SELECT resource_key, mode FROM task_resources WHERE task_id=?").all(taskId);
      for (const resource of resources) {
        this.db.prepare("INSERT INTO resource_leases(resource_key, attempt_id, campaign_id, task_id, mode, acquired_at) VALUES (?, ?, ?, ?, ?, ?)").run(resource.resource_key, attemptId, row.campaign_id, taskId, resource.mode, now);
      }
      this._appendEvent(row.campaign_id, "task_started", { taskId, attemptId, attemptNumber }, now);
      const task = publicTask(this.db.prepare("SELECT * FROM campaign_tasks WHERE id=?").get(taskId));
      task.attempt = publicAttempt(this.db.prepare("SELECT * FROM task_attempts WHERE id=?").get(attemptId));
      task.dependencies = this.db.prepare(`SELECT p.task_key FROM task_dependencies d JOIN campaign_tasks p ON p.id=d.dependency_task_id WHERE d.task_id=? ORDER BY p.task_key`).all(taskId).map((item) => item.task_key);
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
      const resultId = generateId("res");
      this.db.prepare(`INSERT INTO task_results(id, campaign_id, task_id, attempt_id, summary, findings_json, artifacts_json, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(resultId, attempt.campaign_id, attempt.task_id, attemptId, summary, json(result.findings || []), json(result.artifacts || []), result.details == null ? null : json(result.details), now);
      this.db.prepare("UPDATE task_attempts SET status='succeeded', usage_json=?, ended_at=? WHERE id=?").run(usage == null ? null : json(usage), now, attemptId);
      this.db.prepare("DELETE FROM resource_leases WHERE attempt_id=?").run(attemptId);
      this.db.prepare("UPDATE campaign_tasks SET status='succeeded', error=NULL, ended_at=?, updated_at=? WHERE id=?").run(now, now, attempt.task_id);
      this.db.prepare("UPDATE campaigns SET completions_since_checkpoint=completions_since_checkpoint+1, revision=revision+1, updated_at=? WHERE id=?").run(now, attempt.campaign_id);
      this._appendEvent(attempt.campaign_id, "task_succeeded", { taskId: attempt.task_id, attemptId, resultId }, now);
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
      this.db.prepare("DELETE FROM resource_leases WHERE attempt_id=?").run(attemptId);
      this.db.prepare("UPDATE campaign_tasks SET status=?, error=?, ended_at=?, updated_at=? WHERE id=?").run(retry ? "pending" : "failed", String(error), retry ? null : now, now, task.id);
      this.db.prepare("UPDATE campaigns SET revision=revision+1, updated_at=? WHERE id=?").run(now, attempt.campaign_id);
      this._appendEvent(attempt.campaign_id, retry ? "task_retrying" : "task_failed", { taskId: task.id, attemptId, error: String(error), interrupted, retry }, now);
      return { task: publicTask(this.db.prepare("SELECT * FROM campaign_tasks WHERE id=?").get(task.id)), exhausted: !retry };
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
    const ready = this.db.prepare(`
      SELECT count(*) count FROM campaign_tasks t WHERE t.campaign_id=? AND t.status='pending'
      AND NOT EXISTS (SELECT 1 FROM task_dependencies d JOIN campaign_tasks p ON p.id=d.dependency_task_id WHERE d.task_id=t.id AND p.status<>'succeeded')
    `).get(campaignId).count;
    return { campaign: publicCampaign(campaign), counts, ready, running: counts.running || 0, unfinished: (counts.pending || 0) + (counts.running || 0) };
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
      this.db.prepare(`INSERT INTO campaign_checkpoints(id, campaign_id, sequence, trigger_reason, status, base_revision, input_json, created_at, started_at) VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?)`)
        .run(checkpointId, campaignId, sequence, trigger, campaign.revision, json(input), now, now);
      this.db.prepare("UPDATE campaigns SET status='checkpointing', revision=revision+1, updated_at=? WHERE id=?").run(now, campaignId);
      this._appendEvent(campaignId, "checkpoint_started", { checkpointId, sequence, trigger }, now);
      return publicCheckpoint(this.db.prepare("SELECT * FROM campaign_checkpoints WHERE id=?").get(checkpointId));
    });
  }

  finishCheckpoint(ownerIdentity, checkpointId, output, { tasks, knownTools, usage = null, now = Date.now() } = {}) {
    return this.transaction(() => {
      const checkpoint = this.db.prepare(`SELECT p.*, c.owner_identity, c.instance_id, c.status campaign_status, c.revision campaign_revision FROM campaign_checkpoints p JOIN campaigns c ON c.id=p.campaign_id WHERE p.id=? AND c.owner_identity=?`).get(checkpointId, ownerIdentity);
      if (!checkpoint) return null;
      if (checkpoint.status !== "running" || checkpoint.campaign_status !== "checkpointing") throw lifecycle("Checkpoint is not running");
      if (output?.complete) {
        const terminalStatus = output.failed ? "failed" : "completed";
        const taskReason = output.failed
          ? "Campaign ended at a failed checkpoint"
          : "Campaign objective completed at checkpoint";
        this.db.prepare("UPDATE campaign_tasks SET status='cancelled', error=COALESCE(error, ?), ended_at=?, updated_at=? WHERE campaign_id=? AND status IN ('draft','pending')")
          .run(taskReason, now, now, checkpoint.campaign_id);
        this.db.prepare("UPDATE campaigns SET status=?, summary=?, key_findings_json=?, completions_since_checkpoint=0, revision=revision+1, last_checkpoint_at=?, ended_at=?, updated_at=? WHERE id=?")
          .run(terminalStatus, output.summary || "", json(output.keyFindings || output.key_findings || []), now, now, now, checkpoint.campaign_id);
      } else {
        const validation = assertValidTaskGraph(tasks, { instanceId: checkpoint.instance_id, knownTools });
        const existing = new Map(this.db.prepare("SELECT task_key, id, status FROM campaign_tasks WHERE campaign_id=?").all(checkpoint.campaign_id).map((row) => [row.task_key, row]));
        for (const prior of existing.values()) {
          if (["running", "succeeded", "failed"].includes(prior.status)) {
            const candidate = validation.tasks.find((task) => task.key === prior.task_key);
            if (!candidate) throw lifecycle(`Checkpoint cannot remove immutable task ${prior.task_key}`);
            const oldTask = this.db.prepare("SELECT * FROM campaign_tasks WHERE id=?").get(prior.id);
            if (candidate.title !== oldTask.title || candidate.instructions !== oldTask.instructions || json(candidate.allowedTools) !== oldTask.allowed_tools_json) {
              throw lifecycle(`Checkpoint cannot modify immutable task ${prior.task_key}`);
            }
          }
        }
        this._replaceMutableGraph(checkpoint.campaign_id, validation.tasks, existing, checkpoint.instance_id, now);
        this.db.prepare("UPDATE campaigns SET status='running', completions_since_checkpoint=0, revision=revision+1, last_checkpoint_at=?, updated_at=? WHERE id=?").run(now, now, checkpoint.campaign_id);
      }
      const campaign = this.db.prepare("SELECT revision FROM campaigns WHERE id=?").get(checkpoint.campaign_id);
      this.db.prepare("UPDATE campaign_checkpoints SET status='succeeded', graph_revision=?, output_json=?, usage_json=?, ended_at=? WHERE id=?")
        .run(campaign.revision, json(output), usage == null ? null : json(usage), now, checkpointId);
      this._appendEvent(checkpoint.campaign_id, "checkpoint_succeeded", { checkpointId, complete: !!output?.complete }, now);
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
        INSERT INTO campaign_tasks(id,campaign_id,task_key,title,instructions,context,priority,status,allowed_tools_json,max_attempts,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(campaign_id,task_key) DO UPDATE SET title=excluded.title,instructions=excluded.instructions,context=excluded.context,
          priority=excluded.priority,status=excluded.status,allowed_tools_json=excluded.allowed_tools_json,max_attempts=excluded.max_attempts,updated_at=excluded.updated_at
      `).run(id, campaignId, task.key, task.title, task.instructions, task.context, task.priority, status, json(task.allowedTools), task.maxAttempts, now, now);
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
      const checkpoints = this.db.prepare("SELECT * FROM campaign_checkpoints WHERE status='running'").all();
      for (const checkpoint of checkpoints) {
        this.db.prepare("UPDATE campaign_checkpoints SET status='interrupted', error='Buddy restarted during checkpoint', ended_at=? WHERE id=?").run(now, checkpoint.id);
        this.db.prepare("UPDATE campaigns SET status='running', revision=revision+1, updated_at=? WHERE id=? AND status='checkpointing'").run(now, checkpoint.campaign_id);
        this._appendEvent(checkpoint.campaign_id, "checkpoint_interrupted", { checkpointId: checkpoint.id }, now);
      }
      const leases = this.db.prepare("DELETE FROM resource_leases").run().changes;
      return { attempts: running.length, retrying, exhausted, checkpoints: checkpoints.length, leases };
    });
  }
}
