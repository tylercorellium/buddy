// Conversation persistence — one JSON file per conversation, stored under
// /var/lib/corellium-buddy/convs/{identity_hash}/{convId}.json.
// Each file: { id, instanceId, title, createdAt, updatedAt, messages }.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const CONV_DIR =
  process.env.BUDDY_CONV_DIR ||
  path.join(process.env.BUDDY_STATE_DIR || "/var/lib/corellium-buddy", "convs");
const MAX_PER_USER = 50;
// convId format: base36-timestamp + 3-byte hex, e.g. "lkj3z9f-a1b2c3"
const CONV_ID_RE = /^[a-z0-9-]+$/;

function identityHash(identity) {
  return crypto.createHash("sha256").update(identity).digest("hex").slice(0, 16);
}

function userDir(identity) {
  return path.join(CONV_DIR, identityHash(identity));
}

function convFile(identity, convId) {
  return path.join(userDir(identity), `${convId}.json`);
}

function mkdirp(dir) {
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch {}
}

export function generateId() {
  return `${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
}

// Title = first 60 chars of the first user message.
export function titleFromMessages(messages) {
  if (!Array.isArray(messages)) return "Untitled";
  const first = messages.find((m) => m.role === "user");
  if (!first) return "Untitled";
  let text = "";
  if (typeof first.content === "string") {
    text = first.content;
  } else if (Array.isArray(first.content)) {
    text = first.content.find((b) => b.type === "text")?.text || "";
  }
  return text.trim().slice(0, 60) || "Untitled";
}

// Returns metadata array sorted newest-first (no messages payload).
export function listConversations(identity, instanceId) {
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
          title: d.title,
          createdAt: d.createdAt,
          updatedAt: d.updatedAt,
          messageCount: Array.isArray(d.messages) ? d.messages.length : 0,
        });
      } catch { /* skip corrupt */ }
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export function loadConversation(identity, convId) {
  if (!convId || !CONV_ID_RE.test(convId)) return null;
  try {
    return JSON.parse(fs.readFileSync(convFile(identity, convId), "utf8"));
  } catch {
    return null;
  }
}

export function saveConversation(identity, { id, instanceId, title, createdAt, updatedAt, messages }) {
  if (!id || !CONV_ID_RE.test(id)) return;
  const dir = userDir(identity);
  mkdirp(dir);
  fs.writeFileSync(
    convFile(identity, id),
    JSON.stringify({ id, instanceId, title, createdAt, updatedAt, messages }),
    "utf8"
  );
  pruneOldest(dir);
}

export function deleteConversation(identity, convId) {
  if (!convId || !CONV_ID_RE.test(convId)) return false;
  try { fs.unlinkSync(convFile(identity, convId)); return true; } catch { return false; }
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
