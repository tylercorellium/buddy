// corellium-buddy: standalone HTTP service backing the in-VM /buddy assistant.
//
// Routes (all under /buddy/ once nginx-proxied; paths here are post-strip):
//   GET  /embed.js                 injected loader script (served to the SPA)
//   GET  /                         chat UI (iframe content)
//   GET  /app.js, /app.css         UI assets
//   GET  /api/key                  -> { isSet, model }  (per-user)
//   POST /api/key                  save { apiKey?, model? }
//   POST /api/chat                 SSE stream: { instanceId, userId, messages }
//
// Auth: every /api/* request must carry Authorization: Bearer <corellium-token>
// and a userId; we validate the token resolves to that user before doing
// anything, and key the per-user Anthropic secret on the Corellium user id.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { corellium } from "./lib/corellium.mjs";
import { log, shortId, LEVEL } from "./lib/log.mjs";
import {
  store,
  ALLOWED_MODELS,
  ALLOWED_MASCOTS,
  DEFAULT_MODEL,
  DEFAULT_MAX_ROUNDS,
  MIN_MAX_ROUNDS,
  MAX_MAX_ROUNDS,
  clampMaxRounds,
} from "./lib/store.mjs";
import { runTurn } from "./lib/anthropic.mjs";
import { systemPrompt } from "./lib/persona.mjs";
import { TOOL_DEFS, runTool } from "./lib/tools.mjs";
import { McpHub } from "./lib/mcp.mjs";
import * as pet from "./lib/pet.mjs";
import * as convStore from "./lib/convStore.mjs";
import * as artifactStore from "./lib/artifactStore.mjs";
import * as researchStore from "./lib/researchStore.mjs";
import { ResearchSession } from "./lib/research.mjs";

// MCP host: connects to configured MCP servers and exposes their tools to
// Claude alongside the built-in Corellium tools. Initialized in the background
// at startup so a slow/broken server never blocks boot.
const mcpHub = new McpHub();

// Live research sessions keyed by sessionId. A session's orchestrator loop runs
// detached from any single HTTP request: closing the chat window (or switching
// devices) only drops a stream subscriber, never the run. State is mirrored to
// researchStore so a session can be listed and reconnected from any device by
// the same Corellium identity, and survives the window closing.
const liveSessions = new Map();

// Token-level streaming deltas are fanned out to live subscribers but not
// buffered/persisted — the structural events carry the durable content, and
// keeping deltas out keeps the replay buffer and on-disk file bounded.
const STREAM_DELTA = new Set(["orchestrator_text", "subagent_text"]);
const PERSIST_THROTTLE_MS = 1500;
// How long a finished session lingers in memory for late reconnects before we
// drop it and fall back to the persisted file.
const FINISHED_TTL_MS = 60000;

class LiveResearch {
  constructor({ id, identity, instanceId, objective }) {
    this.id = id;
    this.identity = identity;
    this.instanceId = instanceId;
    this.objective = objective;
    this.status = "running";
    this.startedAt = Date.now();
    this.events = [];            // structural events, for replay to new subscribers
    this.subscribers = new Set(); // live SSE response streams
    this.summary = null;
    this.keyFindings = [];
    this.usage = null;           // latest cumulative token usage from the run
    this.ac = new AbortController();
    this._persistTimer = null;
    this._dirty = false;
  }

  // Surface the interesting internal events to the journal: methodology pick,
  // sub-agent lifecycle, device-lock waits, and every tool call (orchestrator +
  // sub-agents). Token-delta events are skipped — they carry no new structure.
  logEvent(event) {
    const sid = this.id;
    switch (event.type) {
      case "methodology_selected":
        log.info(`research methodology id=${sid} name=${event.name}`);
        break;
      case "subagent_start":
        log.info(
          `research subagent start id=${sid} agent=${event.agentId} ${event.exclusivity} task=${JSON.stringify(truncate(event.task))}`
        );
        break;
      case "subagent_status":
        if (event.status === "waiting_for_device")
          log.info(`research subagent id=${sid} agent=${event.agentId} waiting for device lock`);
        break;
      case "subagent_complete":
        log.info(`research subagent done id=${sid} agent=${event.agentId}`);
        break;
      case "subagent_error":
        log.warn(`research subagent error id=${sid} agent=${event.agentId}: ${event.error}`);
        break;
      case "orchestrator_tool":
        log.info(`research tool id=${sid} agent=orchestrator name=${event.name}`);
        break;
      case "findings_recorded":
        log.info(
          `research findings id=${sid} +${event.findings?.length || 0} ledger=${event.total}`
        );
        break;
      case "subagent_tool":
        log.info(`research tool id=${sid} agent=${event.agentId} name=${event.name}`);
        break;
      case "error":
        log.warn(`research error id=${sid}: ${event.message}`);
        break;
    }
  }

  // Fan out to live subscribers, buffer structural events, throttle-persist.
  emit(event) {
    this.logEvent(event);
    for (const res of this.subscribers) {
      if (!res.writableEnded) {
        try { res.write(`data: ${JSON.stringify(event)}\n\n`); } catch { /* dropped */ }
      }
    }
    if (event.type === "research_complete") {
      this.summary = event.summary || null;
      this.keyFindings = event.keyFindings || [];
    }
    if (event.type === "usage") {
      // Cumulative — keep only the latest as a field rather than buffering each.
      this.usage = event.usage;
      this._schedulePersist();
      return;
    }
    if (!STREAM_DELTA.has(event.type)) {
      this.events.push(event);
      this._schedulePersist();
    }
  }

  _schedulePersist() {
    this._dirty = true;
    if (this._persistTimer) return;
    this._persistTimer = setTimeout(() => {
      this._persistTimer = null;
      if (this._dirty) this.persist();
    }, PERSIST_THROTTLE_MS);
  }

  persist() {
    this._dirty = false;
    researchStore.saveSession(this.identity, {
      id: this.id,
      instanceId: this.instanceId,
      objective: this.objective,
      status: this.status,
      startedAt: this.startedAt,
      updatedAt: Date.now(),
      summary: this.summary,
      keyFindings: this.keyFindings,
      usage: this.usage,
      events: this.events,
    });
  }

  // Replay buffered events to a freshly-attached stream, then keep it live if
  // the run is still going; if already finished, close after the replay.
  addSubscriber(res) {
    for (const event of this.events) {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
    }
    if (this.usage && !res.writableEnded) {
      res.write(`data: ${JSON.stringify({ type: "usage", usage: this.usage })}\n\n`);
    }
    if (researchStore.TERMINAL.has(this.status)) {
      if (!res.writableEnded) res.end();
      return;
    }
    this.subscribers.add(res);
  }

  removeSubscriber(res) {
    this.subscribers.delete(res);
  }

  finish(status) {
    this.status = status;
    const durSec = Math.round((Date.now() - this.startedAt) / 1000);
    const tokens = this.usage
      ? `tokens_in=${this.usage.input ?? "?"} tokens_out=${this.usage.output ?? "?"} tokens_total=${this.usage.total ?? "?"}`
      : "tokens=n/a";
    log.info(`research ${status} id=${this.id} dur=${durSec}s ${tokens}`);
    if (this._persistTimer) { clearTimeout(this._persistTimer); this._persistTimer = null; }
    this.persist();
    for (const res of this.subscribers) {
      if (!res.writableEnded) res.end();
    }
    this.subscribers.clear();
    setTimeout(() => {
      if (liveSessions.get(this.id) === this) liveSessions.delete(this.id);
    }, FINISHED_TTL_MS);
  }
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");

// Version stamped by the pre-commit hook (.githooks/pre-commit) into the repo
// root, shipped alongside server.mjs by install.sh. Read once at startup and
// injected into index.html in place of the __BUDDY_VERSION__ placeholder so the
// buddy panel can show what's deployed. Falls back to "dev" off a checkout.
const BUDDY_VERSION = (() => {
  try {
    return fs.readFileSync(path.join(__dirname, "VERSION"), "utf8").trim() || "dev";
  } catch {
    return "dev";
  }
})();
const PORT = Number(process.env.BUDDY_PORT || 8088);
const HOST = process.env.BUDDY_HOST || "127.0.0.1";

const STATIC = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/app.css": { file: "app.css", type: "text/css; charset=utf-8" },
  "/embed.js": { file: "embed.js", type: "text/javascript; charset=utf-8" },
};

// Clip a (possibly long, user-entered) string for a single log line.
function truncate(s, max = 120) {
  const str = String(s ?? "");
  return str.length > max ? str.slice(0, max) + "…" : str;
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Cache-Control": "no-store", ...headers });
  res.end(body);
}

function sendJson(res, status, obj) {
  send(res, status, JSON.stringify(obj), { "Content-Type": "application/json" });
}

function serveStatic(res, route) {
  const meta = STATIC[route];
  try {
    // index.html carries a __BUDDY_VERSION__ placeholder; substitute the stamped
    // version so the panel can display it. Other assets are served verbatim.
    if (meta.file === "index.html") {
      const html = fs
        .readFileSync(path.join(PUBLIC_DIR, meta.file), "utf8")
        .replaceAll("__BUDDY_VERSION__", BUDDY_VERSION);
      send(res, 200, html, { "Content-Type": meta.type });
      return;
    }
    const data = fs.readFileSync(path.join(PUBLIC_DIR, meta.file));
    send(res, 200, data, { "Content-Type": meta.type });
  } catch {
    send(res, 404, "not found");
  }
}

function bearer(req) {
  const h = req.headers["authorization"] || "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1] : h || null;
}

async function readBody(req, limit = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// Authorize: prove the token via the instance the user is viewing, and derive
// a stable identity from the token itself. Returns { token, identity, instance }
// or sends an error response and returns null.
async function authorize(req, res, instanceId) {
  const token = bearer(req);
  if (!token) {
    sendJson(res, 401, { error: "Missing Authorization bearer token" });
    return null;
  }
  try {
    const { identity, instance } = await corellium.authorize(token, instanceId);
    return { token, identity, instance };
  } catch (e) {
    // Message only — never log the token.
    log.warn(`auth failed ${e.status || 403} ${e.message}`);
    sendJson(res, e.status || 403, { error: e.message });
    return null;
  }
}

function buildInstanceSummary(info) {
  if (!info || typeof info !== "object") return "(device details unavailable)";
  const parts = [];
  if (info.name) parts.push(`Name: ${info.name}`);
  if (info.type) parts.push(`Type: ${info.type}`);
  const os = info.os || info.osVersion;
  if (os) parts.push(`OS: ${os}`);
  if (info.flavor) parts.push(`Flavor: ${info.flavor}`);
  if (info.state) parts.push(`State: ${info.state}`);
  if (info.agent && info.agent.info) parts.push(`Agent: ${info.agent.info}`);
  parts.push(`Instance ID: ${info.id}`);
  return parts.join("\n");
}

// Load the pet, apply time-decay, persist the new tick, and return it.
function loadPet(identity) {
  const now = Date.now();
  const ticked = pet.tick(store.getPet(identity) || pet.fresh(now), now);
  store.setPet(identity, ticked);
  return ticked;
}

async function handlePetGet(req, res, url) {
  const instanceId = url.searchParams.get("instanceId");
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;
  let p = loadPet(auth.identity);
  // Console-activity heartbeat: device output since last sample nourishes buddy.
  try {
    const log = await corellium.getConsoleLog(auth.token, instanceId);
    const text = typeof log === "string" ? log : log?.logs || log?.log || "";
    p = pet.nourishConsole(p, String(text).length);
    store.setPet(auth.identity, p);
  } catch {
    /* console may be unavailable; skip the heartbeat */
  }
  sendJson(res, 200, pet.view(p, Date.now()));
}

async function handleChat(req, res) {
  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch (e) {
    return sendJson(res, 400, { error: `Bad request body: ${e.message}` });
  }
  const { instanceId, messages, convId: incomingConvId } = payload || {};
  if (!instanceId || !Array.isArray(messages)) {
    return sendJson(res, 400, { error: "instanceId and messages[] are required" });
  }
  const convId = incomingConvId || convStore.generateId();

  const auth = await authorize(req, res, instanceId);
  if (!auth) return;

  const rec = store.getRecord(auth.identity);
  if (!rec || !rec.apiKey) {
    return sendJson(res, 412, { error: "No Anthropic API key set for this user." });
  }
  const model = rec.model || DEFAULT_MODEL;
  const maxRounds = clampMaxRounds(rec.maxRounds) ?? DEFAULT_MAX_ROUNDS;

  // Reuse the instance fetched during authorization for the system prompt.
  const summary = buildInstanceSummary(auth.instance);

  // Open SSE stream.
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
  });
  const startedAt = Date.now();
  const id = shortId(auth.identity);
  log.info(`chat turn start id=${id} model=${model} msgs=${messages.length} maxRounds=${maxRounds}`);
  const toolNames = [];
  let lastUsage = null;
  const emit = (event) => {
    if (event && event.type === "tool_use") {
      toolNames.push(event.name);
      log.info(`chat tool id=${id} name=${event.name}`);
    }
    if (event && event.type === "usage") lastUsage = event.usage;
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  // Heartbeat to keep proxies from idling the connection.
  const hb = setInterval(() => {
    if (!res.writableEnded) res.write(": ping\n\n");
  }, 15000);

  try {
    const ctx = { token: auth.token, instanceId, identity: auth.identity };
    // Connect any per-user-auth MCP servers using this user's token (once).
    await mcpHub.ensureReady(auth.token);
    const tools = [...TOOL_DEFS, ...mcpHub.toolDefs()];
    const dispatch = (name, input) =>
      mcpHub.handles(name) ? mcpHub.call(name, input, ctx) : runTool(name, input, ctx);
    const finalHistory = await runTurn({
      apiKey: rec.apiKey,
      model,
      baseUrl: rec.baseUrl,
      system: systemPrompt(summary),
      messages,
      tools,
      dispatch,
      onEvent: emit,
      maxRounds,
    });
    // Operating the device nourishes buddy: each device tool call feeds/levels
    // it; the conversation turn itself only counts a little.
    let rewarded = pet.nourishFromTools(loadPet(auth.identity), toolNames);
    rewarded = pet.nourishMessage(rewarded);
    store.setPet(auth.identity, rewarded);
    // Persist conversation (create or update).
    const now = Date.now();
    const existing = convStore.loadConversation(auth.identity, convId);
    const title = existing?.title || convStore.titleFromMessages(finalHistory);
    convStore.saveConversation(auth.identity, {
      id: convId,
      instanceId,
      title,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      messages: finalHistory,
    });
    const tokens = lastUsage
      ? `tokens_in=${lastUsage.input_tokens ?? "?"} tokens_out=${lastUsage.output_tokens ?? "?"}`
      : "tokens=n/a";
    log.info(
      `chat turn done id=${id} dur=${Date.now() - startedAt}ms tools=${toolNames.length} ${tokens} conv=${JSON.stringify(title)}`
    );
    emit({ type: "done", messages: finalHistory, pet: pet.view(rewarded, Date.now()), convId });
  } catch (e) {
    log.error(`chat turn failed id=${id} dur=${Date.now() - startedAt}ms: ${e.message}`);
    emit({ type: "error", message: e.message });
  } finally {
    clearInterval(hb);
    if (!res.writableEnded) res.end();
  }
}

async function handleKeyGet(req, res, url) {
  const instanceId = url.searchParams.get("instanceId");
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;
  sendJson(res, 200, store.getPublic(auth.identity));
}

async function handleKeyPost(req, res) {
  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch (e) {
    return sendJson(res, 400, { error: `Bad request body: ${e.message}` });
  }
  const { instanceId, apiKey, model, mascot, baseUrl, maxRounds } = payload || {};
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;
  if (model && !ALLOWED_MODELS.includes(model)) {
    return sendJson(res, 400, { error: `Unsupported model: ${model}` });
  }
  if (mascot && !ALLOWED_MASCOTS.includes(mascot)) {
    return sendJson(res, 400, { error: `Unknown buddy: ${mascot}` });
  }
  // A provided maxRounds must be an integer within the supported range.
  if (maxRounds !== undefined && maxRounds !== null && maxRounds !== "") {
    const n = Number(maxRounds);
    if (!Number.isInteger(n) || n < MIN_MAX_ROUNDS || n > MAX_MAX_ROUNDS) {
      return sendJson(res, 400, {
        error: `Max tool rounds must be an integer between ${MIN_MAX_ROUNDS} and ${MAX_MAX_ROUNDS}.`,
      });
    }
  }
  // A non-empty base URL must be a valid http(s) URL ("" clears the override).
  if (baseUrl !== undefined && String(baseUrl).trim() !== "") {
    try {
      const u = new URL(String(baseUrl).trim());
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("bad protocol");
    } catch {
      return sendJson(res, 400, { error: "Base URL must be a valid http(s) URL." });
    }
  }
  if (
    (apiKey === undefined || apiKey === "") &&
    !model &&
    !mascot &&
    baseUrl === undefined &&
    (maxRounds === undefined || maxRounds === null || maxRounds === "")
  ) {
    return sendJson(res, 400, { error: "Provide apiKey, model, buddy, base URL, and/or max tool rounds." });
  }
  const pub = store.setKey(auth.identity, { apiKey, model, mascot, baseUrl, maxRounds });
  sendJson(res, 200, pub);
}

async function handleArtifactCreate(req, res) {
  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch (e) {
    return sendJson(res, 400, { error: `Bad request body: ${e.message}` });
  }
  const { instanceId, name, type, content } = payload || {};
  if (!instanceId || !name || typeof content !== "string") {
    return sendJson(res, 400, { error: "instanceId, name, and content are required" });
  }
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;
  const artType = artifactStore.ALLOWED_TYPES.includes(type) ? type : "report";
  const art = artifactStore.saveArtifact(auth.identity, {
    id: artifactStore.generateId(),
    instanceId,
    name,
    type: artType,
    content,
  });
  sendJson(res, 200, art);
}

async function handleArtifactsList(req, res, url) {
  const instanceId = url.searchParams.get("instanceId");
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;
  sendJson(res, 200, artifactStore.listArtifacts(auth.identity, instanceId));
}

async function handleArtifactGet(req, res, url, artId) {
  const instanceId = url.searchParams.get("instanceId");
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;
  const art = artifactStore.loadArtifact(auth.identity, artId);
  if (!art) return sendJson(res, 404, { error: "Artifact not found" });
  sendJson(res, 200, art);
}

async function handleArtifactDelete(req, res, url, artId) {
  const instanceId = url.searchParams.get("instanceId");
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;
  const ok = artifactStore.deleteArtifact(auth.identity, artId);
  sendJson(res, ok ? 200 : 404, { ok });
}

// Serve raw artifact content for full-screen viewing in a new browser tab.
// Auth is via query-string token since this is navigated to directly.
async function handleArtifactRaw(req, res, url, artId) {
  const token = url.searchParams.get("token");
  const instanceId = url.searchParams.get("instanceId");
  if (!token) return send(res, 401, "Missing token");
  // Re-use authorize by faking Bearer header via a synthetic request wrapper.
  const fakeReq = { headers: { authorization: `Bearer ${token}` } };
  let auth;
  try {
    const { identity, instance } = await corellium.authorize(token, instanceId);
    auth = { identity, instance };
  } catch (e) {
    return send(res, 403, e.message);
  }
  const art = artifactStore.loadArtifact(auth.identity, artId);
  if (!art) return send(res, 404, "Artifact not found");
  const ext = art.name.split(".").pop().toLowerCase();
  const mime =
    ext === "js" ? "text/javascript; charset=utf-8" :
    ext === "ts" ? "text/plain; charset=utf-8" :
    ext === "md" ? "text/markdown; charset=utf-8" :
    ext === "json" ? "application/json; charset=utf-8" :
    "text/plain; charset=utf-8";
  send(res, 200, art.content, {
    "Content-Type": mime,
    "Content-Disposition": `inline; filename="${art.name.replace(/"/g, "")}"`,
  });
}

async function handleConversationsList(req, res, url) {
  const instanceId = url.searchParams.get("instanceId");
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;
  sendJson(res, 200, convStore.listConversations(auth.identity, instanceId));
}

async function handleConversationGet(req, res, url, convId) {
  const instanceId = url.searchParams.get("instanceId");
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;
  const conv = convStore.loadConversation(auth.identity, convId);
  if (!conv) return sendJson(res, 404, { error: "Conversation not found" });
  sendJson(res, 200, conv);
}

async function handleConversationDelete(req, res, url, convId) {
  const instanceId = url.searchParams.get("instanceId");
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;
  const ok = convStore.deleteConversation(auth.identity, convId);
  sendJson(res, ok ? 200 : 404, { ok });
}

// Start a research session. The orchestrator loop runs detached from this
// request — we respond immediately with the sessionId, and the client attaches
// to GET /api/research/:id/stream to watch it. Closing that stream (or the whole
// window) does not stop the run.
async function handleResearch(req, res) {
  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch (e) {
    return sendJson(res, 400, { error: `Bad request body: ${e.message}` });
  }
  const { instanceId, objective, priorSummary } = payload || {};
  if (!instanceId || !objective || typeof objective !== "string" || !objective.trim()) {
    return sendJson(res, 400, { error: "instanceId and objective are required" });
  }

  const auth = await authorize(req, res, instanceId);
  if (!auth) return;

  const rec = store.getRecord(auth.identity);
  if (!rec || !rec.apiKey) {
    return sendJson(res, 412, { error: "No Anthropic API key set for this user." });
  }
  const model = rec.model || DEFAULT_MODEL;
  const summary = buildInstanceSummary(auth.instance);

  const id = researchStore.generateId();
  const live = new LiveResearch({
    id,
    identity: auth.identity,
    instanceId,
    objective: objective.trim(),
  });
  liveSessions.set(id, live);
  live.persist(); // appear in lists immediately, even before the first event
  log.info(
    `research start id=${id} user=${shortId(auth.identity)} model=${model} obj=${JSON.stringify(objective.trim())}`
  );

  // Build the tool surface up front so the detached run has everything it needs.
  await mcpHub.ensureReady(auth.token);
  const allToolDefs = [...TOOL_DEFS, ...mcpHub.toolDefs()];
  const ctx = { token: auth.token, instanceId, identity: auth.identity };
  const dispatch = (name, input) =>
    mcpHub.handles(name) ? mcpHub.call(name, input, ctx) : runTool(name, input, ctx);

  const session = new ResearchSession({
    apiKey: rec.apiKey,
    model,
    baseUrl: rec.baseUrl,
    instanceSummary: summary,
    allToolDefs,
    dispatch,
    emit: (event) => live.emit(event),
    signal: live.ac.signal,
  });

  // Fire-and-forget: the run owns its own lifecycle from here.
  session
    .run(objective.trim(), priorSummary || null)
    .then(() => live.finish(live.ac.signal.aborted ? "stopped" : "complete"))
    .catch((e) => {
      if (!live.ac.signal.aborted) {
        log.error(`research failed id=${id}: ${e.message}`);
        live.emit({ type: "error", message: e.message });
      }
      live.finish(live.ac.signal.aborted ? "stopped" : "error");
    });

  sendJson(res, 200, { sessionId: id });
}

// Subscribe to a session's event stream: replay what's happened so far, then
// stream live updates. Disconnecting only detaches this subscriber.
async function handleResearchStream(req, res, url, id) {
  const instanceId = url.searchParams.get("instanceId");
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
  });
  const hb = setInterval(() => {
    if (!res.writableEnded) res.write(": ping\n\n");
  }, 15000);

  const live = liveSessions.get(id);
  if (live && live.identity === auth.identity) {
    live.addSubscriber(res);
    // A finished session is replayed-then-closed inside addSubscriber.
    if (res.writableEnded) { clearInterval(hb); return; }
    req.on("close", () => {
      live.removeSubscriber(res);
      clearInterval(hb);
    });
    return;
  }

  // Not live in memory — replay from disk if this identity owns it, then close.
  const rec = researchStore.loadSession(auth.identity, id);
  if (!rec) {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ type: "error", message: "Session not found" })}\n\n`);
      res.end();
    }
    clearInterval(hb);
    return;
  }
  for (const event of rec.events || []) {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
  }
  if (rec.usage && !res.writableEnded) {
    res.write(`data: ${JSON.stringify({ type: "usage", usage: rec.usage })}\n\n`);
  }
  if (!res.writableEnded) res.end();
  clearInterval(hb);
}

async function handleResearchList(req, res, url) {
  const instanceId = url.searchParams.get("instanceId");
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;
  const list = researchStore.listSessions(auth.identity, instanceId);
  // A live session is authoritative for its status (the file lags by the
  // persist throttle).
  for (const item of list) {
    const live = liveSessions.get(item.id);
    if (live && live.identity === auth.identity) {
      item.status = live.status;
      if (live.usage) item.usage = live.usage;
    }
  }
  sendJson(res, 200, list);
}

async function handleResearchGet(req, res, url, id) {
  const instanceId = url.searchParams.get("instanceId");
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;
  const live = liveSessions.get(id);
  if (live && live.identity === auth.identity) {
    return sendJson(res, 200, {
      id: live.id,
      instanceId: live.instanceId,
      objective: live.objective,
      status: live.status,
      startedAt: live.startedAt,
      updatedAt: Date.now(),
      summary: live.summary,
      keyFindings: live.keyFindings,
      usage: live.usage,
      events: live.events,
    });
  }
  const rec = researchStore.loadSession(auth.identity, id);
  if (!rec) return sendJson(res, 404, { error: "Session not found" });
  sendJson(res, 200, rec);
}

async function handleResearchDelete(req, res, url, id) {
  const instanceId = url.searchParams.get("instanceId");
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;
  const live = liveSessions.get(id);
  if (live && live.identity === auth.identity) {
    live.ac.abort();
  }
  const ok = researchStore.deleteSession(auth.identity, id);
  sendJson(res, ok ? 200 : 404, { ok });
}

async function handleResearchStop(req, res) {
  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch {
    payload = {};
  }
  const { sessionId, instanceId } = payload || {};
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;
  const live = liveSessions.get(sessionId);
  if (!live || live.identity !== auth.identity) {
    return sendJson(res, 404, { error: "No active research session with that id." });
  }
  live.ac.abort();
  sendJson(res, 200, { ok: true });
}

// Routes we don't want in the access log: static assets, the health probe, and
// the pet heartbeat (polled every ~20s by every open UI) would otherwise drown
// out the interesting lines.
function isQuietRoute(method, route) {
  if (route === "/api/health") return true;
  if (route === "/api/pet") return true;
  if (method === "GET" && STATIC[route]) return true;
  return false;
}

const server = http.createServer(async (req, res) => {
  const startedAt = Date.now();
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const route = url.pathname;
  res.on("finish", () => {
    if (isQuietRoute(req.method, route)) return;
    log.info(`http ${req.method} ${route} ${res.statusCode} ${Date.now() - startedAt}ms`);
  });
  try {
    if (req.method === "GET" && STATIC[route]) return serveStatic(res, route);
    if (route === "/api/key" && req.method === "GET") return handleKeyGet(req, res, url);
    if (route === "/api/key" && req.method === "POST") return handleKeyPost(req, res);
    if (route === "/api/pet" && req.method === "GET") return handlePetGet(req, res, url);
    if (route === "/api/chat" && req.method === "POST") return handleChat(req, res);
    if (route === "/api/research" && req.method === "POST") return handleResearch(req, res);
    if (route === "/api/research" && req.method === "GET") return handleResearchList(req, res, url);
    if (route === "/api/research/stop" && req.method === "POST") return handleResearchStop(req, res);
    const rsStreamMatch = route.match(/^\/api\/research\/([a-z0-9-]+)\/stream$/);
    if (rsStreamMatch && req.method === "GET") return handleResearchStream(req, res, url, rsStreamMatch[1]);
    const rsMatch = route.match(/^\/api\/research\/([a-z0-9-]+)$/);
    if (rsMatch) {
      if (req.method === "GET") return handleResearchGet(req, res, url, rsMatch[1]);
      if (req.method === "DELETE") return handleResearchDelete(req, res, url, rsMatch[1]);
    }
    if (route === "/api/health") return sendJson(res, 200, { ok: true });
    if (route === "/api/conversations" && req.method === "GET") return handleConversationsList(req, res, url);
    const convMatch = route.match(/^\/api\/conversations\/([a-z0-9-]+)$/);
    if (convMatch) {
      if (req.method === "GET") return handleConversationGet(req, res, url, convMatch[1]);
      if (req.method === "DELETE") return handleConversationDelete(req, res, url, convMatch[1]);
    }
    if (route === "/api/artifacts" && req.method === "GET") return handleArtifactsList(req, res, url);
    if (route === "/api/artifacts" && req.method === "POST") return handleArtifactCreate(req, res);
    const artMatch = route.match(/^\/api\/artifacts\/([a-z0-9-]+)$/);
    if (artMatch) {
      if (req.method === "GET") return handleArtifactGet(req, res, url, artMatch[1]);
      if (req.method === "DELETE") return handleArtifactDelete(req, res, url, artMatch[1]);
    }
    const artRawMatch = route.match(/^\/artifacts\/([a-z0-9-]+)$/);
    if (artRawMatch && req.method === "GET") return handleArtifactRaw(req, res, url, artRawMatch[1]);

    send(res, 404, "not found");
  } catch (e) {
    log.error(`unhandled ${req.method} ${route}: ${e.stack || e.message}`);
    if (!res.headersSent) sendJson(res, 500, { error: e.message });
    else if (!res.writableEnded) res.end();
  }
});

server.listen(PORT, HOST, () => {
  const stateDir = process.env.BUDDY_STATE_DIR || "/var/lib/corellium-buddy";
  log.info(`corellium-buddy listening on http://${HOST}:${PORT} state=${stateDir} loglevel=${LEVEL}`);
  // Any persisted session still marked "running" is from a previous process —
  // its loop didn't survive the restart, so mark it interrupted rather than
  // leaving it perpetually "live". (liveSessions is empty at cold boot.)
  try {
    const fixed = researchStore.reconcileOnBoot(new Set(liveSessions.keys()));
    if (fixed) log.info(`reconciled ${fixed} interrupted research session(s)`);
  } catch (e) {
    log.error(`research reconcile error: ${e.message}`);
  }
  // Connect to MCP servers in the background; tools appear once ready.
  mcpHub
    .init()
    .then(() => log.info(`mcp ready: ${mcpHub.toolDefs().length} tool(s) available`))
    .catch((e) => log.error(`mcp init error: ${e.message}`));
});
