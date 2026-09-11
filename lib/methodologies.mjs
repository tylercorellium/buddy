// Versioned security methodology catalog and evidence-aware classifier.

import { readFileSync, readdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

import { normalizeControlRequirements } from "./campaignControls.mjs";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "methodologies");
const CVE_PATTERN = /\bCVE-\d{4}-\d{4,}\b/i;

function parseValue(value) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try { return JSON.parse(trimmed); } catch {
      if (trimmed.startsWith("[")) {
        return trimmed.slice(1, -1).split(",")
          .map((item) => item.trim().replace(/^['"]|['"]$/g, "")).filter(Boolean);
      }
    }
  }
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  if (trimmed === "true" || trimmed === "false") return trimmed === "true";
  return trimmed.replace(/^['"]|['"]$/g, "");
}

function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return { meta: {}, body: raw.trim() };
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) meta[kv[1]] = parseValue(kv[2]);
  }
  return { meta, body: match[2].trim() };
}

function slug(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function strings(value) {
  return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
}

function loadMethodologies() {
  return readdirSync(DIR).filter((file) => file.endsWith(".md")).sort().map((file) => {
    const { meta, body } = parseFrontmatter(readFileSync(join(DIR, file), "utf8"));
    const key = meta.key || slug(file.replace(/\.md$/, ""));
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(key)) throw new Error(`Invalid methodology key in ${file}`);
    const version = String(meta.version || "").trim();
    if (!version) throw new Error(`Methodology ${key} requires an explicit version`);
    if (!Array.isArray(meta.supportedOutcomes) || !Array.isArray(meta.requiredInputs) ||
        !Array.isArray(meta.stageTemplate) || !Array.isArray(meta.qualityRules) ||
        !Array.isArray(meta.toolPolicyHints)) {
      throw new Error(`Methodology ${key} requires structured metadata arrays`);
    }
    return Object.freeze({
      key,
      name: meta.name || key,
      version,
      keywords: strings(meta.keywords).map((item) => item.toLowerCase()),
      supportedOutcomes: strings(meta.supportedOutcomes),
      requiredInputs: strings(meta.requiredInputs),
      requiredControls: normalizeControlRequirements(meta.requiredControls),
      stageTemplate: Array.isArray(meta.stageTemplate) ? meta.stageTemplate : [],
      qualityRules: strings(meta.qualityRules),
      toolPolicyHints: strings(meta.toolPolicyHints),
      body,
      file,
      isDefault: meta.default === true || file === "default.md",
    });
  });
}

const METHODOLOGIES = loadMethodologies();
const BY_KEY = new Map(METHODOLOGIES.map((item) => [item.key, item]));
const DEFAULT = METHODOLOGIES.find((item) => item.isDefault) || METHODOLOGIES[0];

function publicMethodology(methodology, extras = {}) {
  return {
    key: methodology.key,
    name: methodology.name,
    version: methodology.version,
    supportedOutcomes: methodology.supportedOutcomes,
    requiredInputs: methodology.requiredInputs,
    requiredControls: methodology.requiredControls,
    stageTemplate: methodology.stageTemplate,
    qualityRules: methodology.qualityRules,
    toolPolicyHints: methodology.toolPolicyHints,
    ...extras,
  };
}

function score(methodology, objective) {
  const lower = String(objective || "").toLowerCase();
  return methodology.keywords.filter((keyword) => lower.includes(keyword)).length;
}

export function hasTechnicalBasis(researchMaterial = {}, answers = []) {
  const fields = [
    researchMaterial.sourceMaterial,
    researchMaterial.affectedVersions,
    researchMaterial.fixedVersions,
    researchMaterial.knownComponent,
    researchMaterial.existingEvidence,
  ];
  if (Array.isArray(researchMaterial.references) && researchMaterial.references.length) return true;
  if (fields.some((value) => typeof value === "string" && value.trim())) return true;
  return (Array.isArray(answers) ? answers : []).some((answer) => {
    const value = answer?.value;
    return Array.isArray(value) ? value.length > 0 : typeof value === "string" ? !!value.trim() : value != null;
  });
}

export function getMethodology(key) {
  return BY_KEY.get(key) || null;
}

export function listMethodologies() {
  return METHODOLOGIES.map((item) => publicMethodology(item));
}

export function classifyCampaign({ objective = "", researchMaterial = {}, answers = [], requestedKey = null } = {}) {
  if (requestedKey) {
    const requested = getMethodology(requestedKey);
    if (!requested) throw new Error(`Unknown campaign methodology ${requestedKey}`);
    if (requestedKey === "cve-reproduction" && (!CVE_PATTERN.test(objective) || !hasTechnicalBasis(researchMaterial, answers))) {
      throw new Error("CVE Reproduction requires a CVE objective and supplied technical source material");
    }
    return publicMethodology(requested, {
      selection: "reviewer",
      requestedKey,
      classificationReason: "Selected explicitly by the reviewer",
    });
  }

  const cve = getMethodology("cve-reproduction");
  if (cve && CVE_PATTERN.test(objective) && hasTechnicalBasis(researchMaterial, answers)) {
    return publicMethodology(cve, {
      selection: "automatic",
      requestedKey: null,
      classificationReason: "A CVE objective has supplied technical source material",
    });
  }

  let best = null;
  let bestScore = 0;
  for (const methodology of METHODOLOGIES) {
    if (methodology.isDefault || methodology.key === "cve-reproduction") continue;
    const candidateScore = score(methodology, objective);
    if (candidateScore > bestScore) {
      best = methodology;
      bestScore = candidateScore;
    }
  }
  const selected = best || DEFAULT;
  const cveNeedsEvidence = CVE_PATTERN.test(objective) && !hasTechnicalBasis(researchMaterial, answers);
  return publicMethodology(selected, {
    selection: "automatic",
    requestedKey: null,
    classificationReason: cveNeedsEvidence
      ? "CVE reproduction was withheld until technical source material is supplied"
      : best ? "Selected from objective terms" : "No specialized methodology was grounded",
    candidateKey: cveNeedsEvidence ? "cve-reproduction" : null,
  });
}

// Compatibility wrapper for existing non-campaign callers.
export function classify(objective) {
  const selected = classifyCampaign({ objective });
  const methodology = getMethodology(selected.key) || DEFAULT;
  return { name: methodology.name, body: methodology.body };
}

export function methodologyGuidance(methodology) {
  const selected = getMethodology(methodology?.key) || DEFAULT;
  return {
    ...publicMethodology(selected),
    body: selected.body,
  };
}

export { METHODOLOGIES };
