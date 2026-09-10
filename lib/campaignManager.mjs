// Campaign lifecycle, planning/checkpoint jobs, and live event subscribers.

import { applyTaskGraphPatch } from "./campaignGraph.mjs";
import { buildCheckpointSnapshot, CampaignOrchestrator } from "./campaignOrchestrator.mjs";

const TERMINAL = new Set(["completed", "failed", "rejected", "cancelled"]);
const nullLogger = { info() {}, warn() {}, error() {} };

export class CampaignManager {
  constructor({
    store,
    scheduler,
    orchestrator = new CampaignOrchestrator(),
    resolveRuntime,
    logger = nullLogger,
    now = Date.now,
  }) {
    if (!store || !scheduler) throw new TypeError("CampaignManager requires store and scheduler");
    if (typeof resolveRuntime !== "function") throw new TypeError("CampaignManager requires resolveRuntime");
    this.store = store;
    this.scheduler = scheduler;
    this.orchestrator = orchestrator;
    this.resolveRuntime = resolveRuntime;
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
    return campaign;
  }

  createTask(ownerIdentity, id, task, expectedRevision, knownTools) {
    const campaign = this.store.createTask(ownerIdentity, id, task, expectedRevision, knownTools, this.now());
    this.notify(id);
    return campaign;
  }

  updateTask(ownerIdentity, id, taskId, patch, expectedRevision, knownTools) {
    const campaign = this.store.updateTask(ownerIdentity, id, taskId, patch, expectedRevision, knownTools, this.now());
    this.notify(id);
    return campaign;
  }

  transitionTask(ownerIdentity, id, taskId, status, options = {}) {
    const campaign = this.store.transitionTask(ownerIdentity, id, taskId, status, { ...options, now: this.now() });
    if (campaign && status === "cancelled") this.scheduler.abortTask(taskId);
    this.notify(id);
    if (campaign?.status === "running") void this.scheduler.pump();
    return campaign;
  }

  approve(ownerIdentity, id, expectedRevision, knownTools) {
    const campaign = this.store.approveCampaign(ownerIdentity, id, expectedRevision, knownTools, this.now());
    this.notify(id);
    if (campaign) void this.scheduler.pump();
    return campaign;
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
      const runtime = await this.resolveRuntime({ campaign: row, purpose: "planning" });
      if (!runtime?.apiKey) throw new Error("No Anthropic API key is configured for the campaign owner");
      const { plan } = await this.orchestrator.plan({
        apiKey: runtime.apiKey,
        model: runtime.model,
        baseUrl: runtime.baseUrl,
        objective: row.objective,
        instanceSummary: runtime.instanceSummary,
        toolDefs: runtime.toolDefs || [],
        signal,
        onEvent: (event) => this._append(row.owner_identity, campaignId, event),
      });
      if (signal.aborted) return;
      this.store.installPlan(row.owner_identity, campaignId, plan.tasks, {
        expectedRevision: baseRevision,
        knownTools: (runtime.toolDefs || []).map((tool) => tool.name),
        now: this.now(),
      });
    } catch (error) {
      if (signal.aborted) return;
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
        signal: controller.signal,
        onEvent: (event) => this._append(row.owner_identity, campaignId, event),
      });
      if (controller.signal.aborted) throw new Error("Campaign checkpoint cancelled");
      const decision = outcome.decision;
      if (decision.action === "complete" || decision.action === "fail") {
        this.store.finishCheckpoint(row.owner_identity, checkpoint.id, {
          complete: true,
          failed: decision.action === "fail",
          summary: decision.summary || decision.reason || "Campaign complete.",
          keyFindings: decision.key_findings || [],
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
          complete: false,
          mutations: {
            added: (decision.add_tasks || []).map((task) => task.key),
            updated: (decision.update_tasks || []).map((task) => task.key),
            cancelled: decision.cancel_tasks || [],
          },
        }, { tasks: patched.tasks, knownTools: (runtime.toolDefs || []).map((tool) => tool.name), usage: outcome.usage, now: this.now() });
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
    const byKey = new Map(campaign.tasks.map((task) => [task.key, task]));
    return campaign.tasks.filter((task) => task.status === "pending").map((task) => {
      const blocked = task.dependencies.filter((key) => byKey.get(key)?.status !== "succeeded");
      return blocked.length ? `${task.key} waits for ${blocked.join(", ")}` : null;
    }).filter(Boolean);
  }

  _append(ownerIdentity, campaignId, event) {
    this.store.appendEvent(ownerIdentity, campaignId, event.type || "orchestrator_event", event, this.now());
    this.notify(campaignId);
  }

  _decorate(campaign) {
    const leases = this.store.listActiveLeases().filter((lease) => lease.campaignId === campaign.id);
    const counts = campaign.taskCounts || {};
    const ready = campaign.tasks.filter((task) => task.status === "pending" && task.dependencies.every((key) => campaign.tasks.find((candidate) => candidate.key === key)?.status === "succeeded")).length;
    const blocked = (counts.pending || 0) - ready;
    const events = this.store.listEvents(this.store.getCampaignInternal(campaign.id).owner_identity, campaign.id);
    return {
      ...campaign,
      counts: { ...counts, total: campaign.tasks.length, ready, running: counts.running || 0, blocked, succeeded: counts.succeeded || 0, failed: counts.failed || 0 },
      resourceLeases: leases,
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
