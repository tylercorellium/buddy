// Artifact persistence — one JSON file per artifact, stored under
// /var/lib/corellium-buddy/artifacts/{identity_hash}/{artifactId}.json
// Each file: { id, instanceId, name, type, content, createdAt }.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ART_DIR =
  process.env.BUDDY_ART_DIR ||
  path.join(process.env.BUDDY_STATE_DIR || "/var/lib/corellium-buddy", "artifacts");
const MAX_PER_USER = 200;
const MAX_CONTENT_BYTES = 4 * 1024 * 1024; // 4 MB per artifact
const ART_ID_RE = /^[a-z0-9-]+$/;

export const ALLOWED_TYPES = ["frida_script", "disassembly", "report", "file_dump", "other"];

function identityHash(identity) {
  return crypto.createHash("sha256").update(identity).digest("hex").slice(0, 16);
}

function userDir(identity) {
  return path.join(ART_DIR, identityHash(identity));
}

function artFile(identity, artId) {
  return path.join(userDir(identity), `${artId}.json`);
}

function mkdirp(dir) {
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch {}
}

export function generateId() {
  return `${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
}

export function listArtifacts(identity, instanceId) {
  const dir = userDir(identity);
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    const out = [];
    for (const file of files) {
      try {
        const d = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
        if (instanceId && d.instanceId !== instanceId) continue;
        // Return metadata only — omit content for list responses.
        out.push({
          id: d.id,
          instanceId: d.instanceId,
          name: d.name,
          type: d.type,
          createdAt: d.createdAt,
          size: typeof d.content === "string" ? d.content.length : 0,
        });
      } catch { /* skip corrupt */ }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

export function loadArtifact(identity, artId) {
  if (!artId || !ART_ID_RE.test(artId)) return null;
  try {
    return JSON.parse(fs.readFileSync(artFile(identity, artId), "utf8"));
  } catch {
    return null;
  }
}

export function saveArtifact(identity, { id, instanceId, name, type, content, createdAt }) {
  if (!id || !ART_ID_RE.test(id)) return null;
  if (typeof content === "string" && Buffer.byteLength(content) > MAX_CONTENT_BYTES) {
    content = content.slice(0, MAX_CONTENT_BYTES) + "\n\n…[truncated]";
  }
  const dir = userDir(identity);
  mkdirp(dir);
  const art = { id, instanceId, name, type, content, createdAt: createdAt || Date.now() };
  fs.writeFileSync(artFile(identity, id), JSON.stringify(art), "utf8");
  pruneOldest(dir);
  return art;
}

export function deleteArtifact(identity, artId) {
  if (!artId || !ART_ID_RE.test(artId)) return false;
  try { fs.unlinkSync(artFile(identity, artId)); return true; } catch { return false; }
}

function pruneOldest(dir) {
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    if (files.length <= MAX_PER_USER) return;
    const items = files.map((f) => {
      try {
        const d = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
        return { file: f, createdAt: d.createdAt || 0 };
      } catch { return { file: f, createdAt: 0 }; }
    }).sort((a, b) => a.createdAt - b.createdAt);
    for (const { file } of items.slice(0, items.length - MAX_PER_USER)) {
      try { fs.unlinkSync(path.join(dir, file)); } catch {}
    }
  } catch {}
}
