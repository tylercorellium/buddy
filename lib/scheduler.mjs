// Dependency- and resource-aware campaign task scheduler.

import { TaskRunner } from "./taskRunner.mjs";

const nullLogger = { info() {}, warn() {}, error() {} };

export class Scheduler {
  constructor({
    store,
    taskRunner = new TaskRunner(),
    resolveRuntime,
    requestCheckpoint = null,
    onEvent = null,
    logger = nullLogger,
    now = Date.now,
    tickIntervalMs = 1000,
    maxConcurrentTasks = 4,
  }) {
    if (!store) throw new TypeError("Scheduler requires store");
    if (typeof resolveRuntime !== "function") throw new TypeError("Scheduler requires resolveRuntime");
    this.store = store;
    this.taskRunner = taskRunner;
    this.resolveRuntime = resolveRuntime;
    this.requestCheckpoint = requestCheckpoint;
    this.onEvent = onEvent;
    this.logger = logger;
    this.now = now;
    this.tickIntervalMs = tickIntervalMs;
    this.maxConcurrentTasks = maxConcurrentTasks;
    this.running = false;
    this.timer = null;
    this.pumping = null;
    this.active = new Map();
    this.checkpointRequests = new Set();
  }

  setCheckpointHandler(handler) {
    this.requestCheckpoint = handler;
  }

  setEventHandler(handler) {
    this.onEvent = handler;
  }

  async start() {
    if (this.running) return;
    this.running = true;
    const reconciled = this.store.reconcileOnBoot(this.now());
    if (reconciled.attempts || reconciled.checkpoints || reconciled.leases) {
      this.logger.info(`campaign scheduler reconciled attempts=${reconciled.attempts} checkpoints=${reconciled.checkpoints} leases=${reconciled.leases}`);
    }
    await this.pump();
    this._arm();
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const { controller } of this.active.values()) controller.abort();
  }

  abortTask(taskId) {
    for (const active of this.active.values()) {
      if (active.taskId === taskId) active.controller.abort();
    }
  }

  abortCampaign(campaignId) {
    for (const active of this.active.values()) {
      if (active.campaignId === campaignId) active.controller.abort();
    }
  }

  _arm() {
    if (!this.running || this.timer) return;
    this.timer = setTimeout(async () => {
      this.timer = null;
      try { await this.pump(); }
      catch (error) { this.logger.error(`campaign scheduler pump failed: ${error.message}`); }
      this._arm();
    }, this.tickIntervalMs);
    this.timer.unref?.();
  }

  async pump() {
    if (this.pumping) return this.pumping;
    this.pumping = this._pump().finally(() => { this.pumping = null; });
    return this.pumping;
  }

  async _pump() {
    if (!this.running) return;
    const campaignIds = this._runningCampaignIds();
    for (const campaignId of campaignIds) await this._evaluateCampaign(campaignId);
    if (!this.running && this.timer === null) return;

    let capacity = this.maxConcurrentTasks - this.active.size;
    if (capacity <= 0) return;
    for (const candidate of this.store.listReadyTasks(Math.max(50, capacity * 4))) {
      if (capacity <= 0) break;
      const campaign = this.store.getCampaignInternal(candidate.campaignId);
      if (!campaign || campaign.status !== "running") continue;
      if (campaign.completions_since_checkpoint >= campaign.checkpoint_threshold) continue;
      let model = null;
      try {
        const runtime = await this.resolveRuntime({ campaign, task: candidate, purpose: "task-metadata" });
        model = runtime?.model || null;
      } catch {
        // Runtime resolution is repeated by the attempt so failures are durable.
      }
      const claimed = this.store.claimTask(candidate.id, { model, now: this.now() });
      if (!claimed) continue;
      capacity--;
      this._launch(campaign, claimed);
    }
  }

  _runningCampaignIds() {
    // CampaignStore deliberately exposes owner-scoped public lists. The scheduler
    // is the trusted internal consumer and only needs opaque IDs here.
    return this.store.db.prepare("SELECT id FROM campaigns WHERE status='running' ORDER BY updated_at").all().map((row) => row.id);
  }

  _launch(campaignRow, task) {
    const attemptId = task.attempt.id;
    const controller = new AbortController();
    const active = { attemptId, taskId: task.id, campaignId: task.campaignId, controller };
    this.active.set(attemptId, active);
    Promise.resolve()
      .then(() => this._execute(campaignRow, task, controller.signal))
      .catch((error) => this.logger.error(`campaign task ${task.id} failed outside runner: ${error.message}`))
      .finally(async () => {
        this.active.delete(attemptId);
        try {
          await this._evaluateCampaign(task.campaignId);
          await this.pump();
        } catch (error) {
          this.logger.error(`campaign task cleanup failed: ${error.message}`);
        }
      });
  }

  async _execute(campaignRow, task, signal) {
    let usage = null;
    try {
      const runtime = await this.resolveRuntime({ campaign: campaignRow, task, purpose: "task" });
      if (!runtime?.apiKey) throw new Error("No Anthropic API key is configured for the campaign owner");
      const campaign = this.store.getCampaign(campaignRow.owner_identity, task.campaignId);
      if (!campaign) throw new Error("Campaign not found");
      const dependencyResults = task.dependencies
        .map((key) => campaign.tasks.find((candidate) => candidate.key === key)?.result)
        .filter(Boolean);
      const campaignFindings = campaign.tasks.flatMap((candidate) => candidate.result?.findings || []);
      const outcome = await this.taskRunner.run({
        apiKey: runtime.apiKey,
        model: runtime.model,
        baseUrl: runtime.baseUrl,
        campaignObjective: campaign.objective,
        task,
        instanceSummary: runtime.instanceSummary,
        allToolDefs: runtime.toolDefs || [],
        dependencyResults,
        campaignFindings,
        dispatch: runtime.dispatch,
        signal,
        onEvent: (event) => this._recordProgress(campaignRow.owner_identity, task.campaignId, task, event),
      });
      usage = outcome.usage;
      const result = this.store.completeAttempt(task.attempt.id, outcome.result, { usage, now: this.now() });
      if (result) this._notify(task.campaignId);
    } catch (error) {
      const interrupted = signal.aborted;
      const failure = this.store.failAttempt(task.attempt.id, error?.message || String(error), {
        usage,
        interrupted,
        now: this.now(),
      });
      if (failure) {
        this._notify(task.campaignId);
        if (failure.exhausted) await this._requestCheckpoint(task.campaignId, "retries_exhausted");
      }
    }
  }

  _recordProgress(ownerIdentity, campaignId, task, event) {
    const type = event?.type || "task_progress";
    const payload = { ...event, taskId: task.id, taskKey: task.key, attemptId: task.attempt.id };
    this.store.appendEvent(ownerIdentity, campaignId, type, payload, this.now());
    this._notify(campaignId);
  }

  _notify(campaignId) {
    try { this.onEvent?.(campaignId); } catch (error) { this.logger.warn(`campaign event notification failed: ${error.message}`); }
  }

  async _evaluateCampaign(campaignId) {
    const state = this.store.campaignExecutionState(campaignId);
    if (!state || state.campaign.status !== "running" || state.running > 0) return;
    const counts = state.counts;
    if ((counts.failed || 0) > 0) {
      await this._requestCheckpoint(campaignId, "retries_exhausted");
      return;
    }
    if (state.campaign.completionsSinceCheckpoint >= state.campaign.checkpointThreshold) {
      await this._requestCheckpoint(campaignId, "completion_threshold");
      return;
    }
    if (state.unfinished === 0) {
      await this._requestCheckpoint(campaignId, "final");
      return;
    }
    // Dependency-ready tasks may merely be waiting on a lease held by another
    // campaign, so only classify a graph as blocked when no dependency-ready work exists.
    if (state.ready === 0) await this._requestCheckpoint(campaignId, "blocked");
  }

  async _requestCheckpoint(campaignId, reason) {
    if (this.checkpointRequests.has(campaignId) || typeof this.requestCheckpoint !== "function") return;
    this.checkpointRequests.add(campaignId);
    try {
      await this.requestCheckpoint(campaignId, reason);
    } finally {
      this.checkpointRequests.delete(campaignId);
    }
  }
}
