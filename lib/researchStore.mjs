// Research session persistence — one JSON file per session, stored under
// /var/lib/corellium-buddy/research/{identity_hash}/{sessionId}.json.
// Each file: { id, instanceId, objective, status, startedAt, updatedAt,
//              summary, keyFindings, events }.
//
// Persisting the event log lets a session survive the chat window closing and
// be reconnected from any device by the same Corellium identity. The run itself
// lives in the server process (see server.mjs liveSessions); this is the
// durable mirror it writes through.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const RESEARCH_DIR =
  process.env.BUDDY_RESEARCH_DIR ||
  path.join(process.env.BUDDY_STATE_DIR || "/var/lib/corellium-buddy", "research");
const MAX_PER_USER = 50;
// Hard cap on stored events so a runaway session can't bloat its file. The
// oldest events are dropped first; the final summary lives outside the array.
const MAX_STORED_EVENTS = 4000;
const ID_RE = /^[a-z0-9-]+$/;

// Terminal statuses — a session in any of these is done running.
export const TERMINAL = new Set(["complete", "error", "stopped", "interrupted"]);

function identityHash(identity) {
  return crypto.createHash("sha256").update(identity).digest("hex").slice(0, 16);
}

function userDir(identity) {
  return path.join(RESEARCH_DIR, identityHash(identity));
}

function sessionFile(identity, id) {
  return path.join(userDir(identity), `${id}.json`);
}

function mkdirp(dir) {
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch {}
}

export function generateId() {
  return `rs-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
}

// Returns metadata array sorted newest-first (no events payload).
export function listSessions(identity, instanceId) {
  const dir = userDir(identity);
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    const out = [];
    for (const file of files) {
      try {
        const d = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
        if (instanceId && d.instanceId !== instanceId) continue;
        out.push({
          id: d.id,
          instanceId: d.instanceId,
          objective: d.objective,
          status: d.status,
          startedAt: d.startedAt,
          updatedAt: d.updatedAt,
          summary: d.summary || null,
          usage: d.usage || null,
        });
      } catch { /* skip corrupt */ }
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export function loadSession(identity, id) {
  if (!id || !ID_RE.test(id)) return null;
  try {
    return JSON.parse(fs.readFileSync(sessionFile(identity, id), "utf8"));
  } catch {
    return null;
  }
}

export function saveSession(identity, record) {
  const { id, instanceId, objective, status, startedAt, updatedAt, summary, keyFindings, usage } = record;
  if (!id || !ID_RE.test(id)) return;
  let events = Array.isArray(record.events) ? record.events : [];
  if (events.length > MAX_STORED_EVENTS) {
    events = events.slice(events.length - MAX_STORED_EVENTS);
  }
  const dir = userDir(identity);
  mkdirp(dir);
  fs.writeFileSync(
    sessionFile(identity, id),
    JSON.stringify({
      id,
      instanceId,
      objective,
      status,
      startedAt,
      updatedAt: updatedAt || Date.now(),
      summary: summary || null,
      keyFindings: keyFindings || [],
      usage: usage || null,
      events,
    }),
    "utf8"
  );
  pruneOldest(dir);
}

export function deleteSession(identity, id) {
  if (!id || !ID_RE.test(id)) return false;
  try { fs.unlinkSync(sessionFile(identity, id)); return true; } catch { return false; }
}

// Boot reconciliation: the server process holds the only live copy of a running
// session's loop. If we restarted, any persisted session still marked "running"
// is orphaned — its loop is gone and can't be rehydrated. Mark those
// "interrupted" so the UI shows them as stopped rather than perpetually live.
// `liveIds` is the set of session ids the freshly-started process is actually
// running (empty at cold boot).
export function reconcileOnBoot(liveIds = new Set()) {
  let fixed = 0;
  let dirs = [];
  try { dirs = fs.readdirSync(RESEARCH_DIR); } catch { return 0; }
  for (const sub of dirs) {
    const dir = path.join(RESEARCH_DIR, sub);
    let files = [];
    try {
      if (!fs.statSync(dir).isDirectory()) continue;
      files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    } catch { continue; }
    for (const file of files) {
      const fp = path.join(dir, file);
      try {
        const d = JSON.parse(fs.readFileSync(fp, "utf8"));
        if (d.status === "running" && !liveIds.has(d.id)) {
          d.status = "interrupted";
          d.updatedAt = Date.now();
          fs.writeFileSync(fp, JSON.stringify(d), "utf8");
          fixed++;
        }
      } catch { /* skip corrupt */ }
    }
  }
  return fixed;
}

function pruneOldest(dir) {
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    if (files.length <= MAX_PER_USER) return;
    const items = files.map((f) => {
      try {
        const d = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
        return { file: f, updatedAt: d.updatedAt || 0 };
      } catch { return { file: f, updatedAt: 0 }; }
    }).sort((a, b) => a.updatedAt - b.updatedAt);
    for (const { file } of items.slice(0, items.length - MAX_PER_USER)) {
      try { fs.unlinkSync(path.join(dir, file)); } catch {}
    }
  } catch {}
}
