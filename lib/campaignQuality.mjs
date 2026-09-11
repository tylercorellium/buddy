import crypto from "node:crypto";

import { evaluateCampaignControls } from "./campaignControls.mjs";
import { buildToolCapabilityCatalog } from "./toolCapabilities.mjs";

export const CAMPAIGN_QUALITY_CONTRACT_VERSION = "2";
export const CAMPAIGN_SEMANTIC_VALIDATOR_VERSION = "1";
export const CAMPAIGN_QUALITY_SCORING_VERSION = "1";

export const CAMPAIGN_QUALITY_DIMENSIONS = [
  "grounding",
  "applicability",
  "observability",
  "controls",
  "reproducibility",
  "toolFit",
  "recovery",
  "dagCoherence",
];

const SEVERITIES = new Set(["blocker", "warning", "advisory"]);
const BUILTIN_EVIDENCE_TYPES = new Set([
  "artifact",
  "finding",
  "limitation",
  "structured_result",
  "task_result",
]);
const ELEVATED_TAGS = new Set(["kernel", "debugging", "instrumentation", "mutation", "elevated"]);
const REAL_VALIDATION_OUTCOMES = new Set(["reachability", "crash_reproducer", "root_cause", "exploitability_assessment"]);
const CONTROLLED_OUTCOMES = new Set(["crash_reproducer", "root_cause", "exploitability_assessment"]);

function clean(value, max = 5_000) {
  const result = typeof value === "string" ? value.trim() : "";
  return result.length > max ? result.slice(0, max) : result;
}

function strings(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string").map((item) => item.trim()).filter(Boolean) : [];
}

function stableId(parts) {
  return `quality-${crypto.createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 16)}`;
}

function finding({ severity, category, location, message, remediation, code, material }) {
  const normalized = {
    severity: SEVERITIES.has(severity) ? severity : "warning",
    category: clean(category, 128) || "semantic",
    location: clean(location, 512) || "campaign",
    message: clean(message),
    remediation: clean(remediation),
    origin: "deterministic",
    validatorVersion: CAMPAIGN_SEMANTIC_VALIDATOR_VERSION,
    ...(material == null ? {} : { material }),
  };
  return {
    id: stableId([code || normalized.category, normalized.location, normalized.message]),
    code: clean(code, 128) || normalized.category,
    ...normalized,
  };
}

function capabilityMap(toolDefs, capabilityCatalog) {
  const catalog = Array.isArray(capabilityCatalog)
    ? capabilityCatalog
    : buildToolCapabilityCatalog(toolDefs || []);
  return new Map(catalog.map((capability) => [capability.name, capability]));
}

function taskText(task) {
  return [
    task.title,
    task.objective,
    task.instructions,
    task.context,
    ...strings(task.inputs),
    ...strings(task.expectedOutputs),
    ...(task.acceptanceCriteria || []).flatMap((criterion) => [criterion.description, criterion.measurement]),
    ...(task.stopConditions || []).flatMap((condition) => [condition.condition, condition.action]),
  ].filter(Boolean).join(" ").toLowerCase();
}

function planText(plan) {
  return [
    ...strings(plan.assumptions),
    ...strings(plan.limitations),
    ...strings(plan.campaignSuccessCriteria),
    ...(plan.tasks || []).map(taskText),
  ].join(" ").toLowerCase();
}

function sourceIsTechnical(source) {
  return source && !(
    source.type === "campaign_input" && source.id === "objective"
  ) && source.type !== "legacy_unknown";
}

function hasTechnicalGrounding(claims) {
  return (claims || []).some((claim) =>
    claim.status === "supported" && (claim.sources || []).some(sourceIsTechnical)
  );
}

function requiredEvidence(task) {
  return new Set((task.acceptanceCriteria || []).flatMap((criterion) => strings(criterion.evidenceTypes)));
}

function possibleTaskEvidence(task, capabilities) {
  const possible = new Set(BUILTIN_EVIDENCE_TYPES);
  for (const name of task.allowedTools || []) {
    for (const type of capabilities.get(name)?.evidenceTypes || []) possible.add(type);
  }
  for (const type of task.evidenceRetention?.retain || []) possible.add(type);
  return possible;
}

function impactRank(level) {
  return { none: 0, low: 1, medium: 2, high: 3, destructive: 4 }[level] ?? 1;
}

function requiredImpact(capability) {
  if (!capability?.annotated || capability.sideEffectLevel === "unknown") return null;
  return {
    read_only: 0,
    instrumenting: 2,
    mutating: 2,
    disruptive: 3,
    destructive: 4,
  }[capability.sideEffectLevel] ?? 1;
}

function recoveryDeclared(task) {
  return !!task.recovery?.strategy || (
    task.recovery?.irreversibilityAccepted === true && !!task.recovery?.irreversibilityRationale
  );
}

function normalizeCriticFinding(value, index, critic = {}) {
  const severity = SEVERITIES.has(value?.severity) ? value.severity : "warning";
  const category = clean(value?.category, 128) || "critic";
  const location = clean(value?.location, 512) || "campaign";
  const message = clean(value?.message ?? value?.explanation);
  if (!message) return null;
  return {
    id: clean(value?.id, 128) || stableId(["model", category, location, message, String(index)]),
    code: clean(value?.code, 128) || category,
    severity,
    category,
    location,
    message,
    remediation: clean(value?.remediation),
    origin: "model",
    material: value?.material !== false && severity === "warning",
    criticModel: clean(critic.model ?? value?.criticModel, 256) || "unknown",
    criticVersion: clean(critic.version ?? value?.criticVersion, 128) || "unknown",
  };
}

const CATEGORY_DIMENSIONS = {
  grounding: ["grounding", "applicability"],
  tool_fit: ["toolFit", "observability"],
  controls: ["controls", "reproducibility"],
  recovery: ["recovery", "controls"],
  least_privilege: ["controls", "toolFit"],
  executability: ["dagCoherence", "observability"],
  reproducibility: ["reproducibility"],
  critic: ["applicability"],
};

const DEDUCTIONS = { blocker: 35, warning: 15, advisory: 5 };

function dimensionsForFinding(item) {
  const requested = Array.isArray(item?.dimensions)
    ? item.dimensions.filter((name) => CAMPAIGN_QUALITY_DIMENSIONS.includes(name))
    : [];
  return requested.length ? requested : CATEGORY_DIMENSIONS[item?.category] || ["applicability"];
}

function scoreQuality(findings) {
  const dimensions = Object.fromEntries(CAMPAIGN_QUALITY_DIMENSIONS.map((name) => [name, {
    id: name,
    score: 100,
    deductions: [],
  }]));
  for (const item of findings) {
    const affected = dimensionsForFinding(item);
    const total = DEDUCTIONS[item.severity] || DEDUCTIONS.warning;
    const points = Math.max(1, Math.ceil(total / affected.length));
    for (const name of affected) {
      const deduction = {
        id: stableId(["deduction", item.id, name, CAMPAIGN_QUALITY_SCORING_VERSION]),
        points,
        findingId: item.id,
        checkId: item.code,
        severity: item.severity,
      };
      dimensions[name].deductions.push(deduction);
      dimensions[name].score = Math.max(0, dimensions[name].score - points);
    }
  }
  const list = CAMPAIGN_QUALITY_DIMENSIONS.map((name) => dimensions[name]);
  return {
    version: CAMPAIGN_QUALITY_SCORING_VERSION,
    aggregate: Math.round(list.reduce((sum, item) => sum + item.score, 0) / list.length),
    dimensions: list,
  };
}

function report(findings, metadata = {}) {
  const counts = { blocker: 0, warning: 0, advisory: 0 };
  const normalized = findings.map((item) => ({
    ...item,
    material: item.material ?? item.severity === "warning",
    dimensions: dimensionsForFinding(item),
  }));
  for (const item of normalized) counts[item.severity]++;
  return {
    contractVersion: CAMPAIGN_QUALITY_CONTRACT_VERSION,
    validatorVersion: CAMPAIGN_SEMANTIC_VALIDATOR_VERSION,
    status: counts.blocker ? "blocked" : counts.warning ? "warnings" : "passed",
    counts,
    findings: normalized,
    scoring: scoreQuality(normalized),
    ...metadata,
  };
}

export function validateCampaignQuality({ campaign = {}, plan = {}, toolDefs = [], capabilityCatalog } = {}) {
  const tasks = Array.isArray(plan.tasks) ? plan.tasks : [];
  const claims = Array.isArray(plan.claims) ? plan.claims : [];
  const capabilities = capabilityMap(toolDefs, capabilityCatalog);
  const findings = [];
  const mode = plan.campaignMode || campaign.campaignMode || "unspecified";
  const targetOutcome = campaign.targetOutcome || plan.targetOutcome || null;
  const methodology = plan.methodology || campaign.methodology || null;

  if (methodology?.supportedOutcomes?.length && targetOutcome && !methodology.supportedOutcomes.includes(targetOutcome)) {
    findings.push(finding({
      severity: "blocker", category: "applicability", code: "methodology_outcome_unsupported", location: "campaign.methodology",
      message: `${methodology.name || methodology.key} does not support the ${targetOutcome} outcome.`,
      remediation: "Select a methodology that supports the requested outcome or narrow the requested outcome before approval.",
    }));
  }
  if (methodology?.stageTemplate?.length) {
    const plannedStages = Array.isArray(plan.stages) ? plan.stages : [];
    const templateKeys = methodology.stageTemplate.map((stage) => stage?.key).filter(Boolean);
    const plannedKeys = new Set(plannedStages.map((stage) => stage?.key));
    const missing = templateKeys.filter((key) => !plannedKeys.has(key));
    if (missing.length) {
      findings.push(finding({
        severity: "warning", category: "executability", code: "methodology_stage_template_incomplete", location: "campaign.stages",
        message: `${methodology.name || methodology.key} stage template is missing: ${missing.join(", ")}.`,
        remediation: "Add the missing evidence stages or document why the current plan stops at an earlier evidence boundary.",
      }));
    }
  }

  for (const claim of claims) {
    const location = `claims.${claim.id || "unknown"}`;
    if (claim.status === "supported" && !(claim.sources || []).length) {
      findings.push(finding({
        severity: "blocker", category: "grounding", code: "supported_claim_missing_source", location,
        message: `Supported claim ${claim.id || "(unknown)"} has no source.`,
        remediation: "Attach a valid campaign input, answer, device observation, artifact, task result, or approved external source.",
      }));
    }
    if (claim.status === "supported" && (claim.sources || []).every((source) => source.type === "legacy_unknown")) {
      findings.push(finding({
        severity: "blocker", category: "grounding", code: "legacy_only_grounding", location,
        message: `Supported claim ${claim.id || "(unknown)"} relies only on unknown legacy provenance.`,
        remediation: "Re-establish the claim from reviewable evidence or mark it unverified.",
      }));
    }
    if (mode === "synthetic" && claim.status === "supported" && claim.scope === "real_target") {
      findings.push(finding({
        severity: "blocker", category: "grounding", code: "synthetic_real_target_claim", location,
        message: `Synthetic campaign claim ${claim.id || "(unknown)"} is labeled as supported real-target evidence.`,
        remediation: "Relabel the claim as synthetic or supply real-target evidence in a real or mixed campaign.",
      }));
    }
  }

  const claimsByText = new Map();
  for (const claim of claims) {
    const key = clean(claim.text).toLowerCase().replace(/\s+/g, " ");
    if (!key) continue;
    const previous = claimsByText.get(key);
    if (previous && previous.status !== claim.status && new Set([previous.status, claim.status]).has("supported")) {
      findings.push(finding({
        severity: "blocker", category: "grounding", code: "contradictory_claim_status", location: `claims.${claim.id || "unknown"}`,
        message: `Equivalent claims ${previous.id || "(unknown)"} and ${claim.id || "(unknown)"} have contradictory support status.`,
        remediation: "Resolve the conflict explicitly and supersede or relabel the stale claim before approval.",
      }));
    } else if (!previous) claimsByText.set(key, claim);
  }

  const elevatedTasks = tasks.filter((task) => (task.allowedTools || []).some((name) =>
    (capabilities.get(name)?.capabilityTags || []).some((tag) => ELEVATED_TAGS.has(tag))
  ));
  if (mode === "real" && REAL_VALIDATION_OUTCOMES.has(targetOutcome) && elevatedTasks.length && !hasTechnicalGrounding(claims)) {
    findings.push(finding({
      severity: "blocker", category: "grounding", code: "technical_grounding_missing", location: "campaign.claims",
      message: "Real-target validation proposes elevated work without a supported technical source or device observation.",
      remediation: "Supply an advisory, patch, crash report, artifact, device observation, or other reviewable technical basis before elevated work.",
    }));
  }

  const byKey = new Map(tasks.map((task) => [task.key, task]));
  for (const task of tasks) {
    const location = `tasks.${task.key}`;
    const evidence = requiredEvidence(task);
    const possible = possibleTaskEvidence(task, capabilities);

    for (const type of evidence) {
      if (!possible.has(type)) {
        findings.push(finding({
          severity: "blocker", category: "tool_fit", code: "unproducible_acceptance_evidence", location: `${location}.acceptanceCriteria`,
          message: `Task ${task.key} requires ${type} evidence, but none of its allowed tools can produce it.`,
          remediation: `Grant an annotated tool that produces ${type}, or correct the acceptance criterion to require evidence the task can actually obtain.`,
        }));
      }
    }

    for (const name of task.allowedTools || []) {
      const capability = capabilities.get(name);
      if (!capability) {
        findings.push(finding({
          severity: "blocker", category: "tool_fit", code: "tool_capability_missing", location: `${location}.allowedTools.${name}`,
          message: `Task ${task.key} grants ${name}, but the tool is absent from the capability catalog.`,
          remediation: "Remove the unavailable tool or make its current annotated capability metadata available before approval.",
        }));
        continue;
      }
      if (!capability.annotated) {
        findings.push(finding({
          severity: "blocker", category: "tool_fit", code: "unannotated_tool", location: `${location}.allowedTools.${name}`,
          message: `Task ${task.key} grants unannotated tool ${name}; its impact and evidence properties are unknown.`,
          remediation: "Annotate the tool capability before approval or remove it from the task.",
        }));
        continue;
      }
      const minimumImpact = requiredImpact(capability);
      if (minimumImpact != null && impactRank(task.impact?.level) < minimumImpact) {
        findings.push(finding({
          severity: "blocker", category: "controls", code: "tool_impact_understated", location: `${location}.impact`,
          message: `Task ${task.key} declares ${task.impact?.level || "low"} impact but ${name} is ${capability.sideEffectLevel}.`,
          remediation: "Raise the declared impact to match the tool, narrow the grant, and obtain any required approval and recovery controls.",
        }));
      }
      if (minimumImpact >= 2 && !recoveryDeclared(task)) {
        findings.push(finding({
          severity: minimumImpact >= 4 ? "blocker" : "warning", category: "recovery", code: "tool_recovery_missing", location: `${location}.recovery`,
          message: `Task ${task.key} grants ${name} without a declared recovery strategy or accepted irreversibility.`,
          remediation: "Define cleanup and recovery steps, or explicitly accept irreversibility with a rationale before approval.",
        }));
      }
      const usefulEvidence = (capability.evidenceTypes || []).some((type) => evidence.has(type));
      const elevatedGrant = minimumImpact >= 2 || (capability.capabilityTags || []).some((tag) => ELEVATED_TAGS.has(tag));
      if (elevatedGrant && evidence.size && !usefulEvidence) {
        findings.push(finding({
          severity: "warning", category: "least_privilege", code: "elevated_tool_not_tied_to_evidence", location: `${location}.allowedTools.${name}`,
          message: `Elevated tool ${name} is not tied to any declared acceptance evidence for task ${task.key}.`,
          remediation: "Remove the grant or identify the criterion and evidence type that require this capability.",
        }));
      }
    }

    if (task.recovery?.irreversibilityAccepted && task.recovery?.strategy) {
      findings.push(finding({
        severity: "warning", category: "recovery", code: "recovery_irreversibility_conflict", location: `${location}.recovery`,
        message: `Task ${task.key} both declares a recovery strategy and accepts irreversibility.`,
        remediation: "Clarify which effects are recoverable and scope the irreversibility acceptance to the remainder.",
      }));
    }

    for (const dependency of task.dependencyContracts || []) {
      const prerequisite = byKey.get(dependency.taskKey);
      if (!prerequisite) continue;
      const predecessorEvidence = possibleTaskEvidence(prerequisite, capabilities);
      for (const type of dependency.requiredEvidenceTypes || []) {
        if (!predecessorEvidence.has(type)) {
          findings.push(finding({
            severity: "blocker", category: "executability", code: "dependency_evidence_unproducible", location: `${location}.dependencyContracts.${dependency.taskKey}`,
            message: `Task ${task.key} requires ${type} from ${dependency.taskKey}, but that prerequisite cannot produce it.`,
            remediation: `Revise ${dependency.taskKey} to produce ${type}, or correct the dependency evidence contract.`,
          }));
        }
      }
    }
  }

  if (mode === "synthetic" && /\b(reproduce[sd]?|validate[sd]?|confirm(?:ed|s)?)\b.{0,80}\b(real|target|cve-|vulnerab)/i.test(planText(plan))) {
    findings.push(finding({
      severity: "blocker", category: "grounding", code: "synthetic_label_inconsistent", location: "campaign",
      message: "Synthetic campaign language presents planned work as real-target vulnerability reproduction or validation.",
      remediation: "State the synthetic boundary explicitly and limit conclusions to the simulated scenario.",
    }));
  }

  if (mode === "real" && CONTROLLED_OUTCOMES.has(targetOutcome)) {
    const controlState = evaluateCampaignControls({
      methodology,
      targetOutcome,
      currentStageKey: campaign.currentStageKey || plan.currentStageKey,
      planningRevision: campaign.revision || plan.revision,
      tasks,
      waivers: plan.waivers || campaign.waivers,
    });
    if (!controlState.controls.length) {
      findings.push(finding({
        severity: "blocker", category: "controls", code: "required_control_metadata_missing", location: "campaign.methodology",
        message: `${methodology?.name || "The selected methodology"} declares no structured controls for the ${targetOutcome} endpoint.`,
        remediation: "Select a methodology with explicit required controls or narrow the requested outcome before approval.",
      }));
    }
    for (const control of controlState.controls) {
      if (control.criterionIds.length || control.waiver) continue;
      findings.push(finding({
        severity: "blocker", category: "controls", code: "required_control_missing", location: "campaign.tasks",
        material: false,
        message: `${control.label} is required for the ${targetOutcome} endpoint but no acceptance criterion maps control ${control.key}.`,
        remediation: "Add a task criterion with structured reproducibility requirements for this control, request a pre-approval waiver with a claim limitation, or narrow the endpoint.",
      }));
    }
  }

  return report(findings);
}

export function mergeCampaignQuality(deterministicReport, criticReport = null, critic = {}) {
  const deterministic = (deterministicReport?.findings || []).filter((item) => item?.origin !== "model");
  const model = (criticReport?.findings || []).map((item, index) => normalizeCriticFinding(item, index, critic)).filter(Boolean);
  const merged = [...deterministic];
  const seen = new Set(merged.map((item) => item.id));
  for (const item of model) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return report(merged, {
    critic: criticReport ? {
      status: "completed",
      model: clean(critic.model, 256) || "unknown",
      version: clean(critic.version, 128) || "unknown",
    } : { status: "not_run" },
  });
}

export function assertCampaignQuality(input) {
  const quality = validateCampaignQuality(input);
  if (quality.counts.blocker) {
    const error = new Error(quality.findings.filter((item) => item.severity === "blocker").map((item) => item.message).join("; "));
    error.code = "CAMPAIGN_QUALITY_BLOCKED";
    error.qualityReport = quality;
    error.validationErrors = quality.findings.filter((item) => item.severity === "blocker");
    throw error;
  }
  return quality;
}
