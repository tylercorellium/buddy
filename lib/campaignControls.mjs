const CONTROL_ROLES = new Set([
  "vulnerable_reproduction",
  "negative_control",
  "instrumentation_off",
  "baseline",
  "comparator",
  "other",
]);
const CONTROL_OUTCOMES = new Set(["passed", "failed", "inconclusive"]);
const HASH_RE = /^(?:sha256:)?[a-f0-9]{64}$/i;
const WAIVER_BOUNDARIES = new Set(["pre_approval", "human_checkpoint"]);

function text(value, max = 5_000) {
  const result = typeof value === "string" ? value.trim() : "";
  return result.length > max ? result.slice(0, max) : result;
}

function strings(value, maxItems = 20, maxLength = 128) {
  return [...new Set((Array.isArray(value) ? value : [])
    .filter((item) => typeof item === "string")
    .map((item) => text(item, maxLength))
    .filter(Boolean))].slice(0, maxItems);
}

function integer(value, fallback = 1, maximum = 100) {
  if (value == null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) throw new Error(`run count must be between 1 and ${maximum}`);
  return parsed;
}

function normalizeRunTarget(value) {
  const minimumDistinctRuns = integer(value.minimumDistinctRuns ?? value.minimum_distinct_runs);
  const minimumPassingRuns = integer(
    value.minimumPassingRuns ?? value.minimum_passing_runs,
    minimumDistinctRuns
  );
  if (minimumPassingRuns > minimumDistinctRuns) {
    throw new Error("minimumPassingRuns cannot exceed minimumDistinctRuns");
  }
  return { minimumDistinctRuns, minimumPassingRuns };
}

export function normalizeControlRequirement(value, index = 0) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`requiredControls[${index}] must be an object`);
  }
  const key = text(value.key, 64);
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(key)) throw new Error(`requiredControls[${index}].key is invalid`);
  const controlRole = CONTROL_ROLES.has(value.controlRole ?? value.control_role)
    ? value.controlRole ?? value.control_role
    : "other";
  return {
    key,
    label: text(value.label ?? value.name, 200) || key,
    description: text(value.description),
    controlRole,
    requiredForOutcomes: strings(value.requiredForOutcomes ?? value.required_for_outcomes),
    ...normalizeRunTarget(value),
    requireSameEnvironment: value.requireSameEnvironment === true || value.require_same_environment === true,
    requireSameInput: value.requireSameInput === true || value.require_same_input === true,
    requireStableSignature: value.requireStableSignature === true || value.require_stable_signature === true,
    compareInputWith: text(value.compareInputWith ?? value.compare_input_with, 64) || null,
    compareSignatureWith: text(value.compareSignatureWith ?? value.compare_signature_with, 64) || null,
    instrumentationEnabled: typeof (value.instrumentationEnabled ?? value.instrumentation_enabled) === "boolean"
      ? value.instrumentationEnabled ?? value.instrumentation_enabled
      : null,
    claimLimitation: text(value.claimLimitation ?? value.claim_limitation),
  };
}

export function normalizeControlRequirements(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 50) throw new Error("requiredControls must contain at most 50 items");
  const controls = value.map(normalizeControlRequirement);
  if (new Set(controls.map((item) => item.key)).size !== controls.length) throw new Error("required control keys must be unique");
  const keys = new Set(controls.map((item) => item.key));
  for (const control of controls) {
    for (const comparison of [control.compareInputWith, control.compareSignatureWith].filter(Boolean)) {
      if (!keys.has(comparison)) throw new Error(`required control ${control.key} compares with unknown control ${comparison}`);
    }
  }
  return controls;
}

export function normalizeReproducibilityRequirement(value) {
  if (value == null) return null;
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    controlKeys: strings(source.controlKeys ?? source.control_keys, 20, 64),
    ...normalizeRunTarget(source),
    requireSameEnvironment: source.requireSameEnvironment === true || source.require_same_environment === true,
    requireSameInput: source.requireSameInput === true || source.require_same_input === true,
    requireStableSignature: source.requireStableSignature === true || source.require_stable_signature === true,
  };
}

function normalizeTimestamp(value, field) {
  const date = typeof value === "number" ? new Date(value) : new Date(String(value || ""));
  if (!Number.isFinite(date.getTime())) throw new Error(`${field} is invalid`);
  return date.toISOString();
}

export function normalizeRunEvidence(value, index = 0) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`runEvidence[${index}] must be an object`);
  const runId = text(value.runId ?? value.run_id, 128);
  if (!runId) throw new Error(`runEvidence[${index}].runId is required`);
  const controlKeys = strings(value.controlKeys ?? value.control_keys, 20, 64);
  if (!controlKeys.length) throw new Error(`runEvidence[${index}].controlKeys is required`);
  const controlRole = CONTROL_ROLES.has(value.controlRole ?? value.control_role)
    ? value.controlRole ?? value.control_role
    : null;
  if (!controlRole) throw new Error(`runEvidence[${index}].controlRole is invalid`);
  const controlOutcome = CONTROL_OUTCOMES.has(value.controlOutcome ?? value.control_outcome)
    ? value.controlOutcome ?? value.control_outcome
    : null;
  if (!controlOutcome) throw new Error(`runEvidence[${index}].controlOutcome is invalid`);
  const environmentId = text(value.environmentId ?? value.environment_id, 256);
  if (!environmentId) throw new Error(`runEvidence[${index}].environmentId is required`);
  const inputHash = text(value.inputHash ?? value.input_hash, 80).toLowerCase();
  if (!HASH_RE.test(inputHash)) throw new Error(`runEvidence[${index}].inputHash must be a SHA-256 hash`);
  const signature = text(value.signature, 2_000);
  if (!signature) throw new Error(`runEvidence[${index}].signature is required`);
  const evidence = (Array.isArray(value.evidence) ? value.evidence : []).slice(0, 20).map((source, sourceIndex) => {
    if (!source || typeof source !== "object" || Array.isArray(source)) throw new Error(`runEvidence[${index}].evidence[${sourceIndex}] is invalid`);
    const type = text(source.type, 64);
    const id = text(source.id, 256);
    if (!type || !id) throw new Error(`runEvidence[${index}].evidence[${sourceIndex}] is invalid`);
    return { type, id };
  });
  if (!evidence.length) throw new Error(`runEvidence[${index}].evidence requires persisted evidence`);
  return {
    runId,
    controlKeys,
    controlRole,
    controlOutcome,
    environmentId,
    inputHash: inputHash.startsWith("sha256:") ? inputHash : `sha256:${inputHash}`,
    timestamp: normalizeTimestamp(value.timestamp, `runEvidence[${index}].timestamp`),
    signature,
    instrumentationEnabled: value.instrumentationEnabled === true || value.instrumentation_enabled === true,
    evidence,
  };
}

export function normalizeRunEvidenceList(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 200) throw new Error("runEvidence must contain at most 200 items");
  const runs = value.map(normalizeRunEvidence);
  if (new Set(runs.map((run) => run.runId)).size !== runs.length) throw new Error("runEvidence runIds must be distinct");
  return runs;
}

export function normalizeControlWaiver(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("control waiver must be an object");
  const controlKey = text(value.controlKey ?? value.control_key, 64);
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(controlKey)) throw new Error("controlKey is invalid");
  const rationale = text(value.rationale, 5_000);
  const claimLimitation = text(value.claimLimitation ?? value.claim_limitation, 5_000);
  if (rationale.length < 8) throw new Error("control waiver requires an explicit rationale");
  if (claimLimitation.length < 8) throw new Error("control waiver requires an explicit claim limitation");
  const expiresAtValue = value.expiresAt ?? value.expires_at;
  return {
    id: text(value.id, 128) || null,
    controlKey,
    rationale,
    claimLimitation,
    methodologyKey: text(value.methodologyKey ?? value.methodology_key, 64) || null,
    methodologyVersion: text(String(value.methodologyVersion ?? value.methodology_version ?? ""), 64) || null,
    targetOutcome: text(value.targetOutcome ?? value.target_outcome, 128) || null,
    stageKey: text(value.stageKey ?? value.stage_key, 64) || null,
    planningRevision: Number.isSafeInteger(Number(value.planningRevision ?? value.planning_revision))
      ? Number(value.planningRevision ?? value.planning_revision) : null,
    checkpointId: text(value.checkpointId ?? value.checkpoint_id, 128) || null,
    boundary: WAIVER_BOUNDARIES.has(value.boundary) ? value.boundary : "pre_approval",
    expiresAt: expiresAtValue == null || expiresAtValue === "" ? null : normalizeTimestamp(expiresAtValue, "expiresAt"),
    createdAt: value.createdAt ?? value.created_at ?? null,
    revokedAt: value.revokedAt ?? value.revoked_at ?? null,
  };
}

export function controlWaiverIsActive(waiver, {
  methodology = null,
  targetOutcome = null,
  currentStageKey = null,
  planningRevision = null,
  now = Date.now(),
} = {}) {
  if (!waiver || waiver.revokedAt) return false;
  if (waiver.expiresAt && new Date(waiver.expiresAt).getTime() <= Number(now)) return false;
  if (waiver.methodologyKey && waiver.methodologyKey !== methodology?.key) return false;
  if (waiver.methodologyVersion && waiver.methodologyVersion !== String(methodology?.version || "")) return false;
  if (waiver.targetOutcome && waiver.targetOutcome !== targetOutcome) return false;
  if (waiver.stageKey && waiver.stageKey !== currentStageKey) return false;
  if (waiver.planningRevision != null && planningRevision != null && waiver.planningRevision !== planningRevision) return false;
  return true;
}

function applicableControls(methodology, targetOutcome) {
  return (methodology?.requiredControls || []).filter((control) =>
    !control.requiredForOutcomes?.length || !targetOutcome || control.requiredForOutcomes.includes(targetOutcome)
  );
}

function taskCriteria(tasks) {
  return (tasks || []).flatMap((task) => (task.acceptanceCriteria || []).map((criterion) => ({ task, criterion })));
}

function distinctRuns(runs) {
  const byId = new Map();
  for (const run of runs) if (!byId.has(run.runId)) byId.set(run.runId, run);
  return [...byId.values()];
}

export function evaluateRunRequirement(requirement, runs = []) {
  const relevant = distinctRuns(runs);
  const passing = relevant.filter((run) => run.controlOutcome === "passed");
  const reasons = [];
  if (relevant.length < requirement.minimumDistinctRuns) {
    reasons.push(`${relevant.length}/${requirement.minimumDistinctRuns} distinct runs retained`);
  }
  if (passing.length < requirement.minimumPassingRuns) {
    reasons.push(`${passing.length}/${requirement.minimumPassingRuns} passing runs retained`);
  }
  if (requirement.requireSameEnvironment && new Set(relevant.map((run) => run.environmentId)).size > 1) reasons.push("run environments differ");
  if (requirement.requireSameInput && new Set(relevant.map((run) => run.inputHash)).size > 1) reasons.push("run inputs differ");
  if (requirement.requireStableSignature && new Set(passing.map((run) => run.signature)).size > 1) reasons.push("fault signatures differ");
  return { complete: reasons.length === 0, reasons, runs: relevant, passingRuns: passing };
}

export function evaluateCampaignControls({
  methodology,
  targetOutcome = null,
  currentStageKey = null,
  planningRevision = null,
  tasks = [],
  waivers = [],
  now = Date.now(),
} = {}) {
  const requirements = applicableControls(methodology, targetOutcome);
  const criteria = taskCriteria(tasks);
  const runs = distinctRuns((tasks || []).flatMap((task) => task.result?.runEvidence || []));
  const activeWaivers = new Map((waivers || []).filter((waiver) => controlWaiverIsActive(waiver, {
    methodology, targetOutcome, currentStageKey, planningRevision, now,
  })).map((waiver) => [waiver.controlKey, waiver]));
  const evaluations = [];
  for (const requirement of requirements) {
    const matchingCriteria = criteria.filter(({ criterion }) => criterion.reproducibility?.controlKeys?.includes(requirement.key));
    const controlRuns = runs.filter((run) => run.controlKeys?.includes(requirement.key));
    const evaluated = evaluateRunRequirement(requirement, controlRuns);
    const reasons = [...evaluated.reasons];
    if (!matchingCriteria.length) reasons.unshift("no acceptance criterion maps this control");
    if (controlRuns.some((run) => run.controlRole !== requirement.controlRole)) reasons.push(`run role must be ${requirement.controlRole}`);
    if (requirement.instrumentationEnabled != null && controlRuns.some((run) => run.instrumentationEnabled !== requirement.instrumentationEnabled)) {
      reasons.push(`instrumentation must be ${requirement.instrumentationEnabled ? "enabled" : "disabled"}`);
    }
    if (requirement.compareInputWith) {
      const comparison = runs.filter((run) => run.controlKeys?.includes(requirement.compareInputWith));
      const left = new Set(controlRuns.map((run) => run.inputHash));
      const right = new Set(comparison.map((run) => run.inputHash));
      if (!left.size || !right.size || left.size !== 1 || right.size !== 1 || [...left][0] !== [...right][0]) reasons.push(`input does not match ${requirement.compareInputWith}`);
      const leftEnvironments = new Set(controlRuns.map((run) => run.environmentId));
      const rightEnvironments = new Set(comparison.map((run) => run.environmentId));
      if (requirement.requireSameEnvironment && (
        !leftEnvironments.size || !rightEnvironments.size || leftEnvironments.size !== 1 ||
        rightEnvironments.size !== 1 || [...leftEnvironments][0] !== [...rightEnvironments][0]
      )) reasons.push(`environment does not match ${requirement.compareInputWith}`);
    }
    if (requirement.compareSignatureWith) {
      const comparison = runs.filter((run) => run.controlKeys?.includes(requirement.compareSignatureWith) && run.controlOutcome === "passed");
      const left = new Set(controlRuns.filter((run) => run.controlOutcome === "passed").map((run) => run.signature));
      const right = new Set(comparison.map((run) => run.signature));
      if (!left.size || !right.size || left.size !== 1 || right.size !== 1 || [...left][0] !== [...right][0]) reasons.push(`signature does not match ${requirement.compareSignatureWith}`);
    }
    const waiver = activeWaivers.get(requirement.key) || null;
    evaluations.push({
      ...requirement,
      status: waiver ? "waived" : reasons.length ? "pending" : "completed",
      reasons: [...new Set(reasons)],
      criterionIds: matchingCriteria.map(({ criterion }) => criterion.id),
      taskKeys: [...new Set(matchingCriteria.map(({ task }) => task.key))],
      runIds: controlRuns.map((run) => run.runId),
      passingRunIds: evaluated.passingRuns.map((run) => run.runId),
      waiver,
    });
  }
  const limitations = evaluations.flatMap((item) => {
    if (item.status === "completed") return [];
    if (item.status === "waived") return [item.waiver.claimLimitation];
    return [item.claimLimitation || `${item.label} is incomplete; claims requiring this control are unsupported.`];
  }).filter(Boolean);
  return {
    status: evaluations.every((item) => item.status === "completed")
      ? "complete"
      : evaluations.every((item) => ["completed", "waived"].includes(item.status)) ? "limited" : "incomplete",
    controls: evaluations,
    limitations: [...new Set(limitations)],
    complete: evaluations.every((item) => ["completed", "waived"].includes(item.status)),
    fullyControlled: evaluations.every((item) => item.status === "completed"),
  };
}
