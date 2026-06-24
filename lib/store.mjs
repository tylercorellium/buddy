// Per-user secret store for buddy.
//
// Holds each Corellium user's Anthropic API key + preferred model, keyed by
// Corellium user id. Persisted to a 0600 JSON file owned by the service user.
// The API key is NEVER returned to the browser — only { isSet, model }.

import fs from "node:fs";
import path from "node:path";

const STORE_DIR = process.env.BUDDY_STATE_DIR || "/var/lib/corellium-buddy";
const STORE_FILE = path.join(STORE_DIR, "keys.json");

export const DEFAULT_MODEL = "claude-sonnet-4-6";
export const ALLOWED_MODELS = [
  "claude-sonnet-4-6",
  "claude-opus-4-8",
  "claude-haiku-4-5-20251001",
  "tyler-sonnet-4-6",
];

export const DEFAULT_MASCOT = "glitchcat";
export const ALLOWED_MASCOTS = ["glitchcat", "robot", "ghost", "corey"];

// Max tool-use rounds per chat turn (one round = one model call that may issue
// several parallel tool calls). Tunable per user; clamped to a sane range.
export const DEFAULT_MAX_ROUNDS = 12;
export const MIN_MAX_ROUNDS = 1;
export const MAX_MAX_ROUNDS = 50;

// Coerce to an integer within [MIN, MAX]; returns null if not a finite number.
export function clampMaxRounds(v) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return null;
  return Math.max(MIN_MAX_ROUNDS, Math.min(MAX_MAX_ROUNDS, n));
}

let cache = null;

function ensureLoaded() {
  if (cache) return cache;
  try {
    fs.mkdirSync(STORE_DIR, { recursive: true, mode: 0o700 });
  } catch {
    /* best effort */
  }
  try {
    cache = JSON.parse(fs.readFileSync(STORE_FILE, "utf8"));
  } catch {
    cache = {};
  }
  return cache;
}

function persist() {
  const tmp = `${STORE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, STORE_FILE);
}

export const store = {
  // Returns the full record (including apiKey) for server-side use only.
  getRecord(userId) {
    const all = ensureLoaded();
    return all[userId] || null;
  },

  // Public-safe view for the browser.
  getPublic(userId) {
    const rec = this.getRecord(userId);
    return {
      isSet: !!(rec && rec.apiKey),
      model: (rec && rec.model) || DEFAULT_MODEL,
      mascot: (rec && rec.mascot) || DEFAULT_MASCOT,
      // Custom Anthropic base URL is not a secret; surface it so the UI can
      // show the current value. Blank means "use the server/default endpoint".
      baseUrl: (rec && rec.baseUrl) || "",
      maxRounds: (rec && rec.maxRounds) || DEFAULT_MAX_ROUNDS,
    };
  },

  setKey(userId, { apiKey, model, mascot, baseUrl, maxRounds } = {}) {
    const all = ensureLoaded();
    const rec = all[userId] || {};
    if (apiKey !== undefined && apiKey !== null && apiKey !== "") {
      rec.apiKey = String(apiKey).trim();
    }
    // A provided-but-empty baseUrl clears the override (falls back to default).
    if (baseUrl !== undefined && baseUrl !== null) {
      const v = String(baseUrl).trim();
      if (v === "") delete rec.baseUrl;
      else rec.baseUrl = v;
    }
    if (model && ALLOWED_MODELS.includes(model)) {
      rec.model = model;
    } else if (!rec.model) {
      rec.model = DEFAULT_MODEL;
    }
    if (mascot && ALLOWED_MASCOTS.includes(mascot)) {
      rec.mascot = mascot;
    } else if (!rec.mascot) {
      rec.mascot = DEFAULT_MASCOT;
    }
    if (maxRounds !== undefined && maxRounds !== null) {
      const n = clampMaxRounds(maxRounds);
      if (n !== null) rec.maxRounds = n;
    }
    rec.updatedAt = new Date().toISOString();
    all[userId] = rec;
    persist();
    return this.getPublic(userId);
  },

  clearKey(userId) {
    const all = ensureLoaded();
    if (all[userId]) {
      delete all[userId];
      persist();
    }
  },

  // --- pet state -----------------------------------------------------------
  getPet(userId) {
    const rec = this.getRecord(userId);
    return (rec && rec.pet) || null;
  },

  setPet(userId, pet) {
    const all = ensureLoaded();
    const rec = all[userId] || {};
    rec.pet = pet;
    all[userId] = rec;
    persist();
  },
};
