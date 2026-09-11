// Campaign lifecycle, planning/checkpoint jobs, and live event subscribers.

import { applyTaskGraphPatch } from "./campaignGraph.mjs";
import { buildCheckpointSnapshot, CampaignOrchestrator } from "./campaignOrchestrator.mjs";
import { classifyCampaign } from "./methodologies.mjs";

const TERMINAL = new Set(["completed", "failed", "rejected", "cancelled"]);
const nullLogger = { info() {}, warn() {}, error() {} };

function parseJson(value, fallback) {
  try { return value ? JSON.parse(value) : fallback; } catch { return fallback; }
}

export class CampaignManager {
  constructor({
    store,
    scheduler,
    orchestrator = new CampaignOrchestrator(),
    resolveRuntime,
    resolveSource = null,
    resolveApprovalReadiness = null,
    logger = nullLogger,
    now = Date.now,
  }) {
    if (!store || !scheduler) throw new TypeError("CampaignManager requires store and scheduler");
    if (typeof resolveRuntime !== "function") throw new TypeError("CampaignManager requires resolveRuntime");
    this.store = store;
    this.scheduler = scheduler;
    this.orchestrator = orchestrator;
    this.resolveRuntime = resolveRuntime;
    this.resolveSource = typeof resolveSource === "function" ? resolveSource : null;
    this.resolveApprovalReadiness = typeof resolveApprovalReadiness === "function"
      ? resolveApprovalReadiness
      : (ownerIdentity, instanceId) => ({
          campaignCredential: this.store.credentialIsSet(ownerIdentity, instanceId),
          anthropicApiKey: true,
        });
    this.logger = logger;
    this.now = now;
    this.jobs = new Map();
    this.subscribers = new Map();
    this.scheduler.setCheckpointHandler((campaignId, reason) => this.checkpoint(campaignId, reason));
    this.scheduler.setEventHandler((campaignId) => this.notify(campaignId));
  }

  create(input) {
    const campaign = this.store.createCampaign(input, this.now());
    this._startPlanning(campaign.id);
    return campaign;
  }

  list(ownerIdentity, instanceId) {
    return this.store.listCampaigns(ownerIdentity, instanceId).map((summary) => {
      const campaign = this.store.getCampaign(ownerIdentity, summary.id);
      return campaign ? this._decorate(campaign) : summary;
    });
  }

  get(ownerIdentity, id) {
    const campaign = this.store.getCampaign(ownerIdentity, id);
    return campaign ? this._decorate(campaign) : null;
  }

  update(ownerIdentity, id, patch, expectedRevision) {
    const campaign = this.store.updateCampaign(ownerIdentity, id, patch, expectedRevision, this.now());
    if (campaign?.status === "planning") this._startPlanning(id);
    this.notify(id);
    return campaign ? this._decorate(campaign) : null;
  }

  answer(ownerIdentity, id, answers, expectedRevision) {
    const campaign = this.store.submitAnswers(ownerIdentity, id, answers, expectedRevision, this.now());
    if (campaign?.status === "planning") this._startPlanning(id);
    if (campaign?.status === "running") void this.checkpoint(id, "input_answered");
    this.notify(id);
    return campaign;
  }

  replan(ownerIdentity, id, expectedRevision) {
    const campaign = this.store.replanCampaign(ownerIdentity, id, expectedRevision, this.now());
    if (campaign?.status === "planning") this._startPlanning(id);
    this.notify(id);
    return campaign;
  }

  createTask(ownerIdentity, id, task, expectedRevision, toolDefs) {
    const knownTools = (toolDefs || []).map((tool) => typeof tool === "string" ? tool : tool.name);
    const campaign = this.store.createTask(ownerIdentity, id, task, expectedRevision, knownTools, toolDefs, this.now());
    this.notify(id);
    return campaign;
  }

  updateTask(ownerIdentity, id, taskId, patch, expectedRevision, toolDefs) {
    const knownTools = (toolDefs || []).map((tool) => typeof tool === "string" ? tool : tool.name);
    const campaign = this.store.updateTask(ownerIdentity, id, taskId, patch, expectedRevision, knownTools, toolDefs, this.now());
    this.notify(id);
    return campaign;
  }

  transitionTask(ownerIdentity, id, taskId, status, options = {}) {
    const toolDefs = options.toolDefs || options.knownTools;
    const knownTools = toolDefs?.map((tool) => typeof tool === "string" ? tool : tool.name);
    const campaign = this.store.transitionTask(ownerIdentity, id, taskId, status, {
      ...options, ...(toolDefs ? { toolDefs, knownTools } : {}), now: this.now(),
    });
    if (campaign && status === "cancelled") this.scheduler.abortTask(taskId);
    this.notify(id);
    if (campaign?.status === "running") void this.scheduler.pump();
    return campaign;
  }

  waiveControl(ownerIdentity, id, waiver, expectedRevision) {
    const campaign = this.store.waiveControl(ownerIdentity, id, waiver, expectedRevision, this.now());
    this.notify(id);
    return campaign ? this._decorate(campaign) : null;
  }

  acknowledgeWarnings(ownerIdentity, id, findingIds, expectedRevision) {
    const campaign = this.store.acknowledgeWarnings(ownerIdentity, id, findingIds, expectedRevision, this.now());
    this.notify(id);
    return campaign ? this._decorate(campaign) : null;
  }

  approve(ownerIdentity, id, expectedRevision, knownTools) {
    const reviewable = this.get(ownerIdentity, id);
    if (reviewable && !reviewable.approvalReview.canApprove) {
      this.store.recordApprovalBlocked(ownerIdentity, id, reviewable.approvalReview.blockingReasons, reviewable.revision, this.now());
    }
    const campaign = this.store.approveCampaign(ownerIdentity, id, expectedRevision, knownTools, this.now());
    this.notify(id);
    if (campaign) void this.scheduler.pump();
    return campaign ? this._decorate(campaign) : null;
  }

  transition(ownerIdentity, id, status, options = {}) {
    this.abortCampaign(id);
    const now = this.now();
    const campaign = this.store.transitionCampaign(ownerIdentity, id, status, { ...options, now });
    if (campaign && TERMINAL.has(campaign.status)) {
      this.store.db.prepare("UPDATE campaign_checkpoints SET status='interrupted', error=COALESCE(error, ?), ended_at=? WHERE campaign_id=? AND status='running'")
        .run(`Campaign ${campaign.status}`, now, id);
    }
    this.notify(id);
    return campaign;
  }

  delete(ownerIdentity, id) {
    this.abortCampaign(id);
    const deleted = this.store.deleteCampaign(ownerIdentity, id);
    if (deleted) this._closeSubscribers(id);
    return deleted;
  }

  abortCampaign(id) {
    this.jobs.get(id)?.abort();
    this.scheduler.abortCampaign(id);
  }

  _startPlanning(campaignId) {
    this.jobs.get(campaignId)?.abort();
    const controller = new AbortController();
    this.jobs.set(campaignId, controller);
    Promise.resolve()
      .then(() => this._plan(campaignId, controller.signal))
      .catch((error) => this.logger.error(`campaign planning job failed: ${error.message}`))
      .finally(() => {
        if (this.jobs.get(campaignId) === controller) this.jobs.delete(campaignId);
        this.notify(campaignId);
      });
  }

  async _plan(campaignId, signal) {
    const row = this.store.getCampaignInternal(campaignId);
    if (!row || row.status !== "planning") return;
    const baseRevision = row.revision;
    try {
      if (this.resolveSource) {
        for (const source of this.store.pendingExternalSources(campaignId)) {
          if (signal.aborted) return;
          try {
            const result = await this.resolveSource(source.originalUri, { signal });
            this.store.completeExternalSource(campaignId, source.id, result, this.now());
          } catch (error) {
            if (signal.aborted) return;
            this.store.failExternalSource(campaignId, source.id, error, this.now());
          }
        }
      }
      const runtime = await this.resolveRuntime({ campaign: row, purpose: "planning" });
      if (!runtime?.apiKey) throw new Error("No Anthropic API key is configured for the campaign owner");
      const researchMaterial = parseJson(row.inputs_json, {});
      const answers = this.store.listAnswers(row.owner_identity, campaignId);
      const methodology = classifyCampaign({
        objective: row.objective,
        researchMaterial,
        answers,
        requestedKey: row.methodology_requested_key || null,
      });
      const { plan, usage } = await this.orchestrator.plan({
        apiKey: runtime.apiKey,
        model: runtime.plannerModel || runtime.model,
        criticModel: runtime.criticModel || runtime.plannerModel || runtime.model,
        criticEnabled: runtime.criticEnabled === true,
        criticFailurePolicy: runtime.criticFailurePolicy || "fail_closed",
        baseUrl: runtime.baseUrl,
        objective: row.objective,
        campaignMode: row.campaign_mode || "unspecified",
        targetOutcome: row.target_outcome || null,
        researchMaterial,
        externalSources: this.store.listExternalSources(row.owner_identity, campaignId),
        deviceSnapshot: parseJson(row.device_snapshot_json, {}),
        questions: this.store.listQuestions(row.owner_identity, campaignId),
        answers,
        methodology,
        instanceSummary: runtime.instanceSummary,
        toolDefs: runtime.toolDefs || [],
        signal,
        onEvent: (event) => this._append(row.owner_identity, campaignId, event),
      });
      if (signal.aborted) return;
      this.store.recordQualityEvaluation(row.owner_identity, plan.quality, plan.generation || {}, this.now());
      this.store.installPlanningResult(row.owner_identity, campaignId, plan, {
        expectedRevision: baseRevision,
        knownTools: (runtime.toolDefs || []).map((tool) => tool.name),
        toolDefs: runtime.toolDefs || [],
        requireTaskContracts: true,
        generation: {
          ...(plan.generation || {}),
          plannerUsage: usage || null,
          criticUsage: plan.quality?.critic?.usage || null,
        },
        now: this.now(),
      });
    } catch (error) {
      if (signal.aborted) return;
      this.store.recordQualityEvaluation(row.owner_identity, error.qualityReport, {}, this.now());
      try { this.store.setPlanningError(row.owner_identity, campaignId, error.message, error.validationErrors || [], baseRevision, this.now()); }
      catch (persistError) {
        if (persistError.code !== "REVISION_CONFLICT") this.logger.error(`campaign planning failure persistence failed: ${persistError.message}`);
      }
    }
  }

  async checkpoint(campaignId, reason) {
    if (this.jobs.has(campaignId)) return;
    const row = this.store.getCampaignInternal(campaignId);
    if (!row || row.status !== "running") return;
    const campaign = this.store.getCampaign(row.owner_identity, campaignId);
    if (!campaign) return;
    const blockedReasons = this._blockedReasons(campaign);
    const { snapshot } = buildCheckpointSnapshot({ campaign, tasks: campaign.tasks, blockedReasons, trigger: reason });
    let checkpoint;
    try {
      checkpoint = this.store.startCheckpoint(row.owner_identity, campaignId, reason, snapshot, campaign.revision, this.now());
    } catch (error) {
      if (error.code !== "REVISION_CONFLICT" && error.code !== "INVALID_LIFECYCLE") throw error;
      return;
    }
    if (!checkpoint) return;
    const controller = new AbortController();
    this.jobs.set(campaignId, controller);
    this.notify(campaignId);
    try {
      const currentRow = this.store.getCampaignInternal(campaignId);
      const current = this.store.getCampaign(row.owner_identity, campaignId);
      const runtime = await this.resolveRuntime({ campaign: currentRow, purpose: "checkpoint" });
      if (!runtime?.apiKey) throw new Error("No Anthropic API key is configured for the campaign owner");
      const outcome = await this.orchestrator.checkpoint({
        apiKey: runtime.apiKey,
        model: runtime.model,
        baseUrl: runtime.baseUrl,
        campaign: current,
        tasks: current.tasks,
        findings: current.tasks.flatMap((task) => task.result?.findings || []),
        blockedReasons,
        trigger: reason,
        toolDefs: runtime.toolDefs || [],
        methodology: current.methodology,
        signal: controller.signal,
        onEvent: (event) => this._append(row.owner_identity, campaignId, event),
      });
      if (controller.signal.aborted) throw new Error("Campaign checkpoint cancelled");
      const decision = outcome.decision;
      const campaignCriterionChecks = (decision.campaign_criterion_checks || []).map((check) => ({
        criterionId: check.criterionId || check.criterion_id,
        status: check.status,
        reason: check.reason,
        evidence: check.evidence || [],
      }));
      const stageCheck = (check) => ({
        criterionIndex: check.criterionIndex ?? check.criterion_index,
        status: check.status,
        reason: check.reason,
        evidence: check.evidence || [],
      });
      const stageExitChecks = (decision.stage_exit_checks || []).map(stageCheck);
      const nextStageEntryChecks = (decision.next_stage_entry_checks || []).map(stageCheck);
      if (decision.action === "complete" || decision.action === "fail") {
        this.store.finishCheckpoint(row.owner_identity, checkpoint.id, {
          action: decision.action,
          complete: true,
          failed: decision.action === "fail",
          summary: decision.summary || decision.reason || "Campaign complete.",
          keyFindings: decision.key_findings || [],
          campaignCriterionChecks,
        }, { usage: outcome.usage, now: this.now() });
      } else if (decision.action === "needs_input") {
        this.store.finishCheckpoint(row.owner_identity, checkpoint.id, {
          action: "needs_input",
          complete: false,
          questions: decision.questions || [],
          reason: decision.reason || "Additional evidence is required.",
        }, { usage: outcome.usage, now: this.now() });
      } else {
        const patched = applyTaskGraphPatch(current.tasks, {
          add: decision.add_tasks || [],
          update: decision.update_tasks || [],
          remove: decision.cancel_tasks || [],
        }, {
          instanceId: current.instanceId,
          knownTools: (runtime.toolDefs || []).map((tool) => tool.name),
        });
        this.store.finishCheckpoint(row.owner_identity, checkpoint.id, {
          action: decision.action,
          complete: false,
          mutations: {
            added: (decision.add_tasks || []).map((task) => task.key),
            updated: (decision.update_tasks || []).map((task) => task.key),
            cancelled: decision.cancel_tasks || [],
          },
          stageExitChecks,
          nextStageEntryChecks,
        }, {
          tasks: patched.tasks,
          knownTools: (runtime.toolDefs || []).map((tool) => tool.name),
          toolDefs: runtime.toolDefs || [],
          usage: outcome.usage,
          now: this.now(),
        });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        this.store.failCheckpoint(row.owner_identity, checkpoint.id, error.message, this.now());
      }
    } finally {
      if (this.jobs.get(campaignId) === controller) this.jobs.delete(campaignId);
      this.notify(campaignId);
      void this.scheduler.pump();
    }
  }

  _blockedReasons(campaign) {
    return campaign.tasks.filter((task) => task.status === "pending")
      .flatMap((task) => this.store.dependencyBlocks(task.id));
  }

  _append(ownerIdentity, campaignId, event) {
    this.store.appendEvent(ownerIdentity, campaignId, event.type || "orchestrator_event", event, this.now());
    this.notify(campaignId);
  }

  _approvalReview(campaign) {
    const impactRank = { none: 0, low: 1, medium: 2, high: 3, destructive: 4 };
    const stages = [...(campaign.stages || [])].sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
    const currentStage = stages.find((stage) => stage.key === campaign.currentStageKey) || null;
    const impactCeiling = currentStage?.maxImpact || "destructive";
    const tasks = campaign.tasks || [];
    const inCurrentStage = tasks.filter((task) => !currentStage || !task.stageKey || task.stageKey === currentStage.key);
    const releasableTasks = inCurrentStage.filter((task) =>
      ["draft", "pending", "ready"].includes(task.status) &&
      (impactRank[task.impact?.level || "low"] ?? 1) <= (impactRank[impactCeiling] ?? 4));
    const maximumImpact = tasks.reduce((maximum, task) =>
      (impactRank[task.impact?.level || "low"] ?? 1) > (impactRank[maximum] ?? 0)
        ? task.impact?.level || "low"
        : maximum, "none");
    const elevatedTasks = tasks.filter((task) => (impactRank[task.impact?.level || "low"] ?? 1) >= impactRank.high)
      .map((task) => ({
        key: task.key,
        title: task.title,
        stageKey: task.stageKey || null,
        impact: task.impact || { level: "low", rationale: "" },
        recovery: task.recovery || null,
        allowedTools: task.allowedTools || [],
      }));
    const acknowledged = new Set((campaign.warningAcknowledgements || []).map((item) => item.findingId));
    const qualityFindings = campaign.quality?.findings || [];
    const blockingReasons = [];
    if (campaign.status !== "awaiting_approval") blockingReasons.push({ code: "lifecycle", message: "Campaign is not awaiting approval." });
    if (campaign.disposition !== "ready") blockingReasons.push({ code: "disposition", message: "Only a grounded ready disposition can be approved." });
    for (const error of campaign.validationErrors || []) {
      blockingReasons.push({ code: error.code || "graph", message: error.message || String(error) });
    }
    for (const finding of qualityFindings.filter((item) => item.severity === "blocker")) {
      blockingReasons.push({ code: finding.code || finding.id || "quality", message: finding.message || "Semantic quality blocker remains unresolved.", findingId: finding.id || null });
    }
    for (const control of campaign.controlState?.controls || []) {
      if (control.criterionIds?.length || control.status === "waived") continue;
      blockingReasons.push({
        code: "required_control_missing",
        message: `${control.label || control.key} requires a structured acceptance criterion or an explicit scoped waiver.`,
      });
    }
    for (const finding of qualityFindings.filter((item) =>
      item.severity === "warning" && item.material !== false && !acknowledged.has(item.id))) {
      blockingReasons.push({ code: "warning_acknowledgement", message: `Acknowledge material warning: ${finding.message || finding.id}`, findingId: finding.id || null });
    }
    if (campaign.quality?.critic?.status === "failed" && campaign.quality.critic.failurePolicy !== "deterministic_only") {
      blockingReasons.push({ code: "critic", message: "The campaign critic failed under fail-closed policy." });
    }
    const ownerIdentity = this.store.getCampaignInternal(campaign.id)?.owner_identity;
    const readiness = this.resolveApprovalReadiness(ownerIdentity, campaign.instanceId) || {};
    if (!readiness.campaignCredential) blockingReasons.push({ code: "campaign_credential", message: "Add a dedicated Corellium campaign token before approval." });
    if (!readiness.anthropicApiKey) blockingReasons.push({ code: "anthropic_api_key", message: "Add an Anthropic API key before approval." });
    if (!releasableTasks.length && tasks.some((task) => task.status === "draft")) {
      blockingReasons.push({ code: "approval_scope", message: "No draft task is releasable within the current stage and impact ceiling." });
    }
    return {
      canApprove: blockingReasons.length === 0,
      blockingReasons,
      credentialReadiness: {
        campaignCredential: !!readiness.campaignCredential,
        anthropicApiKey: !!readiness.anthropicApiKey,
      },
      currentStage: currentStage ? { key: currentStage.key, purpose: currentStage.purpose, maxImpact: currentStage.maxImpact } : null,
      impactCeiling,
      releasableTaskKeys: releasableTasks.map((task) => task.key),
      maximumPlannedImpact: maximumImpact,
      elevatedTasks,
      unresolvedRecovery: campaign.tasks.flatMap((task) => (task.attempts || [])
        .filter((attempt) => ["pending", "running", "failed"].includes(attempt.cleanupStatus))
        .map((attempt) => ({ taskKey: task.key, attemptId: attempt.id, status: attempt.cleanupStatus, cleanup: attempt.cleanup }))),
    };
  }

  _decorate(campaign) {
    const leases = this.store.listActiveLeases().filter((lease) => lease.campaignId === campaign.id);
    const counts = campaign.taskCounts || {};
    const pendingBlocks = new Map(campaign.tasks.filter((task) => task.status === "pending")
      .map((task) => [task.id, this.store.dependencyBlocks(task.id)]));
    const ready = [...pendingBlocks.values()].filter((blocks) => blocks.length === 0).length;
    const blocked = (counts.pending || 0) - ready;
    const outcomes = campaign.tasks.reduce((totals, task) => {
      const outcome = task.result?.outcome;
      if (outcome) totals[outcome] = (totals[outcome] || 0) + 1;
      return totals;
    }, {});
    const events = this.store.listEvents(this.store.getCampaignInternal(campaign.id).owner_identity, campaign.id);
    return {
      ...campaign,
      tasks: campaign.tasks.map((task) => ({
        ...task,
        dependencyBlocks: pendingBlocks.get(task.id) || [],
        blockedReason: (pendingBlocks.get(task.id) || []).map((item) => item.reason).join("; ") || null,
      })),
      counts: { ...counts, ...outcomes, total: campaign.tasks.length, ready, running: counts.running || 0, blocked, finished: counts.succeeded || 0, succeeded: counts.succeeded || 0, executionFailed: counts.failed || 0, failed: outcomes.failed || 0 },
      resourceLeases: leases,
      approvalReview: this._approvalReview(campaign),
      approvalHistory: events.filter((event) => event.type === "campaign_approved").map((event) => ({
        ...event.payload,
        sequence: event.sequence,
        approvedAt: event.createdAt,
      })),
      lastEventSequence: events.at(-1)?.sequence || 0,
    };
  }

  subscribe(ownerIdentity, campaignId, res, afterSequence = 0) {
    const campaign = this.store.getCampaign(ownerIdentity, campaignId, { detail: false });
    if (!campaign) return false;
    const subscriber = { ownerIdentity, res, sequence: Number(afterSequence) || 0 };
    let set = this.subscribers.get(campaignId);
    if (!set) this.subscribers.set(campaignId, set = new Set());
    set.add(subscriber);
    this._flushSubscriber(campaignId, subscriber);
    if (TERMINAL.has(campaign.status)) this._removeSubscriber(campaignId, subscriber, true);
    return () => this._removeSubscriber(campaignId, subscriber, false);
  }

  notify(campaignId) {
    for (const subscriber of this.subscribers.get(campaignId) || []) this._flushSubscriber(campaignId, subscriber);
  }

  _flushSubscriber(campaignId, subscriber) {
    if (subscriber.res.writableEnded) return this._removeSubscriber(campaignId, subscriber, false);
    for (const event of this.store.listEvents(subscriber.ownerIdentity, campaignId, subscriber.sequence)) {
      try { subscriber.res.write(`data: ${JSON.stringify(event)}\n\n`); }
      catch { return this._removeSubscriber(campaignId, subscriber, false); }
      subscriber.sequence = event.sequence;
    }
    const campaign = this.store.getCampaign(subscriber.ownerIdentity, campaignId, { detail: false });
    if (!campaign || TERMINAL.has(campaign.status)) this._removeSubscriber(campaignId, subscriber, true);
  }

  _removeSubscriber(campaignId, subscriber, close) {
    this.subscribers.get(campaignId)?.delete(subscriber);
    if (!this.subscribers.get(campaignId)?.size) this.subscribers.delete(campaignId);
    if (close && !subscriber.res.writableEnded) subscriber.res.end();
  }

  _closeSubscribers(campaignId) {
    for (const subscriber of this.subscribers.get(campaignId) || []) this._removeSubscriber(campaignId, subscriber, true);
  }
}
