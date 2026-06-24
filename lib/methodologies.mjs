// Methodology loader and classifier.
//
// Reads all .md files from lib/methodologies/ at startup. Each file has YAML
// frontmatter (name, keywords[]) and a markdown body used as orchestrator
// guidance. classify(objective) scores each methodology against the objective
// text and returns the best-match body (falling back to default.md).

import { readFileSync, readdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "methodologies");

function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return { meta: {}, body: raw.trim() };

  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (!kv) continue;
    const [, key, val] = kv;
    if (val.startsWith("[")) {
      // Simple inline array: [a, b, c] or ["a","b"]
      meta[key] = val
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ""))
        .filter(Boolean);
    } else {
      meta[key] = val.trim();
    }
  }
  return { meta, body: match[2].trim() };
}

function loadMethodologies() {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".md"));
  return files.map((file) => {
    const raw = readFileSync(join(DIR, file), "utf8");
    const { meta, body } = parseFrontmatter(raw);
    return {
      file,
      name: meta.name || file,
      keywords: Array.isArray(meta.keywords) ? meta.keywords.map((k) => k.toLowerCase()) : [],
      body,
      isDefault: file === "default.md",
    };
  });
}

// Loaded once at module initialisation.
const METHODOLOGIES = loadMethodologies();

// Score a methodology against an objective string.
// Simple keyword frequency — each matching keyword adds 1 point.
function score(methodology, objective) {
  const lower = objective.toLowerCase();
  return methodology.keywords.filter((kw) => lower.includes(kw)).length;
}

// Return the body of the best-matching methodology for a given objective.
// Falls back to default.md if nothing scores above zero.
export function classify(objective) {
  let best = null;
  let bestScore = 0;

  for (const m of METHODOLOGIES) {
    if (m.isDefault) continue;
    const s = score(m, objective);
    if (s > bestScore) {
      bestScore = s;
      best = m;
    }
  }

  if (!best) {
    best = METHODOLOGIES.find((m) => m.isDefault) ?? METHODOLOGIES[0];
  }

  return { name: best.name, body: best.body };
}

// Expose the loaded list for diagnostics / tests.
export { METHODOLOGIES };
