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
  ALLOWED_CRITIC_FAILURE_POLICIES,
  DEFAULT_CRITIC_FAILURE_POLICY,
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
import { CampaignStore } from "./lib/campaignStore.mjs";
import { CampaignManager } from "./lib/campaignManager.mjs";
import { CampaignOrchestrator } from "./lib/campaignOrchestrator.mjs";
import { Scheduler } from "./lib/scheduler.mjs";
import { TaskRunner } from "./lib/taskRunner.mjs";
import { serializeCampaignExport } from "./lib/campaignExport.mjs";
import { normalizeDeviceSnapshot } from "./lib/campaignIntake.mjs";
import { resolveCampaignSource } from "./lib/campaignSources.mjs";

// MCP host: connects to configured MCP servers and exposes their tools to
// Claude alongside the built-in Corellium tools. Initialized in the background
// at startup so a slow/broken server never blocks boot.
const mcpHub = new McpHub();

const campaignStore = new CampaignStore(undefined, {
  telemetryEnabledForOwner(ownerIdentity) {
    return store.getRecord(ownerIdentity)?.campaignTelemetryEnabled === true;
  },
  resolveClaimSource({ ownerIdentity, instanceId, source }) {
    if (source.type !== "artifact") return false;
    const artifact = artifactStore.loadArtifact(ownerIdentity, source.id);
    return !!artifact && artifact.instanceId === instanceId;
  },
});
const scheduler = new Scheduler({
  store: campaignStore,
  taskRunner: new TaskRunner(),
  resolveRuntime: resolveCampaignRuntime,
  logger: log,
});
const campaignManager = new CampaignManager({
  store: campaignStore,
  scheduler,
  orchestrator: new CampaignOrchestrator(),
  resolveRuntime: resolveCampaignRuntime,
  resolveSource: resolveCampaignSource,
  resolveApprovalReadiness(ownerIdentity, instanceId) {
    return {
      campaignCredential: campaignStore.credentialIsSet(ownerIdentity, instanceId),
      anthropicApiKey: !!store.getRecord(ownerIdentity)?.apiKey,
    };
  },
  logger: log,
});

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

async function resolveCampaignRuntime({ campaign, purpose }) {
  const identity = campaign.owner_identity;
  const instanceId = campaign.instance_id;
  const key = store.getRecord(identity);
  if (!key?.apiKey) throw new Error("No Anthropic API key is configured for the campaign owner");

  const token = campaignStore.getCredential(identity, instanceId);
  if (!token && purpose !== "planning") {
    throw new Error("No dedicated Corellium campaign token is configured");
  }

  let persistedSnapshot = {};
  try { persistedSnapshot = JSON.parse(campaign.device_snapshot_json || "{}"); } catch {}
  let instanceSummary = Object.keys(persistedSnapshot).length
    ? buildInstanceSummary({ ...persistedSnapshot, id: persistedSnapshot.id || instanceId })
    : `Instance ID: ${instanceId}`;
  if (token) {
    const instance = await corellium.getInstance(token, instanceId);
    instanceSummary = buildInstanceSummary(instance);
    await mcpHub.ensureReady(token);
  }
  const toolDefs = [...TOOL_DEFS, ...mcpHub.toolDefs()];
  const context = { token, instanceId, identity };
  const dispatch = (name, input) => {
    if (!token) return Promise.resolve({ ok: false, content: "Campaign execution requires a dedicated Corellium token" });
    return mcpHub.handles(name)
      ? mcpHub.call(name, input, context)
      : runTool(name, input, context);
  };
  return {
    apiKey: key.apiKey,
    model: key.model || DEFAULT_MODEL,
    plannerModel: key.plannerModel || key.model || DEFAULT_MODEL,
    criticModel: key.criticModel || key.plannerModel || key.model || DEFAULT_MODEL,
    criticEnabled: true,
    criticFailurePolicy: key.criticFailurePolicy || DEFAULT_CRITIC_FAILURE_POLICY,
    baseUrl: key.baseUrl,
    instanceSummary,
    toolDefs,
    dispatch,
  };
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
  const { instanceId, apiKey, model, plannerModel, criticModel, criticFailurePolicy, campaignTelemetryEnabled, mascot, baseUrl, maxRounds } = payload || {};
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;
  for (const [role, value] of [["model", model], ["planner model", plannerModel], ["critic model", criticModel]]) {
    if (value && !ALLOWED_MODELS.includes(value)) {
      return sendJson(res, 400, { error: `Unsupported ${role}: ${value}` });
    }
  }
  if (criticFailurePolicy && !ALLOWED_CRITIC_FAILURE_POLICIES.includes(criticFailurePolicy)) {
    return sendJson(res, 400, { error: `Unsupported critic failure policy: ${criticFailurePolicy}` });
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
    !plannerModel &&
    !criticModel &&
    !criticFailurePolicy &&
    campaignTelemetryEnabled === undefined &&
    !mascot &&
    baseUrl === undefined &&
    (maxRounds === undefined || maxRounds === null || maxRounds === "")
  ) {
    return sendJson(res, 400, { error: "Provide apiKey, model, buddy, base URL, and/or max tool rounds." });
  }
  const pub = store.setKey(auth.identity, { apiKey, model, plannerModel, criticModel, criticFailurePolicy, campaignTelemetryEnabled, mascot, baseUrl, maxRounds });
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
  if (!art || art.instanceId !== instanceId) return sendJson(res, 404, { error: "Artifact not found" });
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
  if (!art || art.instanceId !== instanceId) return send(res, 404, "Artifact not found");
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

function campaignErrorStatus(error) {
  if (error?.code === "REVISION_CONFLICT" || error?.code === "INVALID_LIFECYCLE") return 409;
  if (["INVALID_TASK_GRAPH", "INVALID_PLANNING_RESULT"].includes(error?.code) || error?.validationErrors) return 400;
  if (/required|must be|invalid|unknown tool/i.test(error?.message || "")) return 400;
  return 500;
}

function sendCampaignError(res, error) {
  sendJson(res, campaignErrorStatus(error), {
    error: error?.message || String(error),
    validationErrors: error?.validationErrors || undefined,
  });
}

async function parseJsonBody(req, res) {
  try {
    return JSON.parse(await readBody(req));
  } catch (error) {
    sendJson(res, 400, { error: `Bad request body: ${error.message}` });
    return null;
  }
}

async function campaignAuth(req, res, instanceId) {
  if (!instanceId) {
    sendJson(res, 400, { error: "instanceId is required" });
    return null;
  }
  return authorize(req, res, instanceId);
}

async function currentToolDefs(token) {
  await mcpHub.ensureReady(token);
  return [...TOOL_DEFS, ...mcpHub.toolDefs()];
}

async function currentToolNames(token) {
  return (await currentToolDefs(token)).map((tool) => tool.name);
}

async function handleCampaignCreate(req, res) {
  const payload = await parseJsonBody(req, res);
  if (!payload) return;
  const { instanceId } = payload;
  const objective = typeof payload.objective === "string" ? payload.objective.trim() : "";
  if (!objective) return sendJson(res, 400, { error: "instanceId and objective are required" });
  const auth = await campaignAuth(req, res, instanceId);
  if (!auth) return;
  if (!store.getRecord(auth.identity)?.apiKey) {
    return sendJson(res, 412, { error: "No Anthropic API key set for this user." });
  }
  try {
    const campaign = campaignManager.create({
      ownerIdentity: auth.identity,
      instanceId,
      objective,
      checkpointThreshold: payload.checkpointThreshold,
      campaignMode: payload.campaignMode,
      targetOutcome: payload.targetOutcome,
      researchMaterial: payload.researchMaterial,
      resolveReferences: payload.resolveReferences === true,
      methodologyRequestedKey: payload.methodologyRequestedKey,
      deviceSnapshot: normalizeDeviceSnapshot(auth.instance),
    });
    sendJson(res, 202, campaign);
  } catch (error) {
    sendCampaignError(res, error);
  }
}

async function handleCampaignList(req, res, url) {
  const instanceId = url.searchParams.get("instanceId");
  const auth = await campaignAuth(req, res, instanceId);
  if (!auth) return;
  sendJson(res, 200, campaignManager.list(auth.identity, instanceId));
}

async function ownedCampaign(req, res, url, id, body) {
  const instanceId = body?.instanceId || url.searchParams.get("instanceId");
  const auth = await campaignAuth(req, res, instanceId);
  if (!auth) return null;
  const campaign = campaignManager.get(auth.identity, id);
  if (!campaign || campaign.instanceId !== instanceId) {
    sendJson(res, 404, { error: "Campaign not found" });
    return null;
  }
  return { auth, campaign, instanceId };
}

async function handleCampaignGet(req, res, url, id) {
  const owned = await ownedCampaign(req, res, url, id);
  if (!owned) return;
  sendJson(res, 200, owned.campaign);
}

async function handleCampaignExport(req, res, url, id) {
  const owned = await ownedCampaign(req, res, url, id);
  if (!owned) return;
  const filename = `buddy-campaign-${id.replace(/[^a-z0-9-]/gi, "-")}.json`;
  let toolDefs = [];
  try {
    toolDefs = await currentToolDefs(owned.auth.token);
  } catch (error) {
    log.warn(`campaign export capability catalog unavailable: ${error.message}`);
  }
  send(res, 200, serializeCampaignExport(owned.campaign, { toolDefs }), {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": `attachment; filename="${filename}"`,
  });
}

async function handleCampaignUpdate(req, res, url, id) {
  const payload = await parseJsonBody(req, res);
  if (!payload) return;
  const owned = await ownedCampaign(req, res, url, id, payload);
  if (!owned) return;
  try {
    const patch = {};
    for (const field of ["objective", "checkpointThreshold", "campaignMode", "targetOutcome", "researchMaterial", "resolveReferences", "methodologyRequestedKey"]) {
      if (Object.hasOwn(payload, field)) patch[field] = payload[field];
    }
    const campaign = campaignManager.update(owned.auth.identity, id, patch, payload.revision);
    sendJson(res, 200, campaign);
  } catch (error) {
    sendCampaignError(res, error);
  }
}

async function handleCampaignAnswers(req, res, url, id) {
  const payload = await parseJsonBody(req, res);
  if (!payload) return;
  const owned = await ownedCampaign(req, res, url, id, payload);
  if (!owned) return;
  try {
    const campaign = campaignManager.answer(owned.auth.identity, id, payload.answers, payload.revision);
    sendJson(res, 202, campaign);
  } catch (error) {
    sendCampaignError(res, error);
  }
}

async function handleCampaignReplan(req, res, url, id) {
  const payload = await parseJsonBody(req, res);
  if (!payload) return;
  const owned = await ownedCampaign(req, res, url, id, payload);
  if (!owned) return;
  try {
    const campaign = campaignManager.replan(owned.auth.identity, id, payload.revision);
    sendJson(res, 202, campaign);
  } catch (error) {
    sendCampaignError(res, error);
  }
}

async function handleCampaignControlWaiver(req, res, url, id) {
  const payload = await parseJsonBody(req, res);
  if (!payload) return;
  const owned = await ownedCampaign(req, res, url, id, payload);
  if (!owned) return;
  try {
    const campaign = campaignManager.waiveControl(owned.auth.identity, id, {
      controlKey: payload.controlKey,
      rationale: payload.rationale,
      claimLimitation: payload.claimLimitation,
      expiresAt: payload.expiresAt,
    }, payload.revision);
    sendJson(res, 200, campaign);
  } catch (error) {
    sendCampaignError(res, error);
  }
}

async function handleCampaignWarningAcknowledgement(req, res, url, id) {
  const payload = await parseJsonBody(req, res);
  if (!payload) return;
  const owned = await ownedCampaign(req, res, url, id, payload);
  if (!owned) return;
  try {
    const campaign = campaignManager.acknowledgeWarnings(
      owned.auth.identity, id, payload.findingIds, payload.revision
    );
    sendJson(res, 200, campaign);
  } catch (error) {
    sendCampaignError(res, error);
  }
}

async function handleCampaignTelemetry(req, res, url) {
  const instanceId = url.searchParams.get("instanceId");
  const auth = await authorize(req, res, instanceId);
  if (!auth) return;
  if (store.getRecord(auth.identity)?.campaignTelemetryEnabled !== true) {
    return sendJson(res, 403, { error: "Campaign quality telemetry is not enabled." });
  }
  sendJson(res, 200, campaignStore.telemetrySnapshot());
}

async function handleCampaignTransition(req, res, url, id, action) {
  const payload = await parseJsonBody(req, res);
  if (!payload) return;
  const owned = await ownedCampaign(req, res, url, id, payload);
  if (!owned) return;
  try {
    let campaign;
    if (action === "approve") {
      if (!campaignStore.credentialIsSet(owned.auth.identity, owned.instanceId)) {
        campaignStore.recordApprovalBlocked(owned.auth.identity, id, [{ code: "campaign_credential" }], payload.revision);
        return sendJson(res, 412, { error: "A dedicated Corellium campaign token is required before approval." });
      }
      if (!store.getRecord(owned.auth.identity)?.apiKey) {
        campaignStore.recordApprovalBlocked(owned.auth.identity, id, [{ code: "anthropic_api_key" }], payload.revision);
        return sendJson(res, 412, { error: "No Anthropic API key set for this user." });
      }
      const tools = await currentToolNames(owned.auth.token);
      campaign = campaignManager.approve(owned.auth.identity, id, payload.revision, tools);
    } else {
      campaign = campaignManager.transition(owned.auth.identity, id,
        action === "reject" ? "rejected" : "cancelled", {
          expectedRevision: payload.revision,
          reason: payload.reason,
        });
    }
    sendJson(res, 200, campaign);
  } catch (error) {
    sendCampaignError(res, error);
  }
}

async function handleCampaignDelete(req, res, url, id) {
  const owned = await ownedCampaign(req, res, url, id);
  if (!owned) return;
  const deleted = campaignManager.delete(owned.auth.identity, id);
  sendJson(res, deleted ? 200 : 409, deleted ? { ok: true } : { error: "Only terminal campaigns can be deleted" });
}

function taskInput(payload) {
  const task = {};
  const fields = [
    "key", "title", "instructions", "context", "objective", "objectiveType", "inputs",
    "expectedOutputs", "acceptanceCriteria", "stopConditions", "impact", "recovery",
    "evidenceRetention", "budgets", "stageKey", "allowedTools", "resources", "priority", "maxAttempts",
  ];
  for (const field of fields) {
    if (Object.hasOwn(payload, field)) task[field] = payload[field];
  }
  if (Object.hasOwn(payload, "dependencyContracts")) task.dependencyContracts = payload.dependencyContracts;
  else if (Object.hasOwn(payload, "dependencies")) task.dependencies = payload.dependencies;
  return task;
}

async function handleCampaignTaskCreate(req, res, url, campaignId) {
  const payload = await parseJsonBody(req, res);
  if (!payload) return;
  const owned = await ownedCampaign(req, res, url, campaignId, payload);
  if (!owned) return;
  try {
    const tools = await currentToolDefs(owned.auth.token);
    const campaign = campaignManager.createTask(owned.auth.identity, campaignId, taskInput(payload), payload.revision, tools);
    sendJson(res, 201, campaign);
  } catch (error) {
    sendCampaignError(res, error);
  }
}

async function handleCampaignTaskUpdate(req, res, url, campaignId, taskId) {
  const payload = await parseJsonBody(req, res);
  if (!payload) return;
  const owned = await ownedCampaign(req, res, url, campaignId, payload);
  if (!owned) return;
  try {
    const tools = await currentToolDefs(owned.auth.token);
    const campaign = campaignManager.updateTask(owned.auth.identity, campaignId, taskId, taskInput(payload), payload.revision, tools);
    if (!campaign) return sendJson(res, 404, { error: "Task not found" });
    sendJson(res, 200, campaign);
  } catch (error) {
    sendCampaignError(res, error);
  }
}

async function handleCampaignTaskTransition(req, res, url, campaignId, taskId, action) {
  const payload = await parseJsonBody(req, res);
  if (!payload) return;
  const owned = await ownedCampaign(req, res, url, campaignId, payload);
  if (!owned) return;
  try {
    const tools = await currentToolDefs(owned.auth.token);
    const campaign = campaignManager.transitionTask(
      owned.auth.identity,
      campaignId,
      taskId,
      action === "reject" ? "rejected" : "cancelled",
      { expectedRevision: payload.revision, toolDefs: tools, reason: payload.reason }
    );
    if (!campaign) return sendJson(res, 404, { error: "Task not found" });
    sendJson(res, 200, campaign);
  } catch (error) {
    sendCampaignError(res, error);
  }
}

async function handleCampaignStream(req, res, url, id) {
  const owned = await ownedCampaign(req, res, url, id);
  if (!owned) return;
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
  });
  const unsubscribe = campaignManager.subscribe(
    owned.auth.identity,
    id,
    res,
    Number(url.searchParams.get("after")) || 0
  );
  if (!unsubscribe || res.writableEnded) return;
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(": ping\n\n");
  }, 15000);
  req.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
}

async function handleAutomationCredentialGet(req, res, url) {
  const instanceId = url.searchParams.get("instanceId");
  const auth = await campaignAuth(req, res, instanceId);
  if (!auth) return;
  sendJson(res, 200, { isSet: campaignStore.credentialIsSet(auth.identity, instanceId) });
}

async function handleAutomationCredentialPost(req, res) {
  const payload = await parseJsonBody(req, res);
  if (!payload) return;
  const { instanceId } = payload;
  const token = typeof payload.token === "string" ? payload.token.trim() : "";
  if (!token) return sendJson(res, 400, { error: "instanceId and token are required" });
  const auth = await campaignAuth(req, res, instanceId);
  if (!auth) return;
  try {
    await corellium.getInstance(token, instanceId);
    campaignStore.setCredential(auth.identity, instanceId, token);
    sendJson(res, 200, { isSet: true });
  } catch (error) {
    sendJson(res, error.status || 403, { error: `Automation token validation failed: ${error.message}` });
  }
}

async function handleAutomationCredentialDelete(req, res, url) {
  const instanceId = url.searchParams.get("instanceId");
  const auth = await campaignAuth(req, res, instanceId);
  if (!auth) return;
  sendJson(res, 200, { ok: campaignStore.deleteCredential(auth.identity, instanceId) });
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
    if (route === "/api/campaigns") {
      if (req.method === "GET") return handleCampaignList(req, res, url);
      if (req.method === "POST") return handleCampaignCreate(req, res);
    }
    if (route === "/api/campaign-telemetry" && req.method === "GET") {
      return handleCampaignTelemetry(req, res, url);
    }
    if (route === "/api/automation-credential") {
      if (req.method === "GET") return handleAutomationCredentialGet(req, res, url);
      if (req.method === "POST") return handleAutomationCredentialPost(req, res);
      if (req.method === "DELETE") return handleAutomationCredentialDelete(req, res, url);
    }
    const campaignAnswersMatch = route.match(/^\/api\/campaigns\/([a-z0-9-]+)\/answers$/);
    if (campaignAnswersMatch && req.method === "POST") return handleCampaignAnswers(req, res, url, campaignAnswersMatch[1]);
    const campaignReplanMatch = route.match(/^\/api\/campaigns\/([a-z0-9-]+)\/replan$/);
    if (campaignReplanMatch && req.method === "POST") return handleCampaignReplan(req, res, url, campaignReplanMatch[1]);
    const campaignExportMatch = route.match(/^\/api\/campaigns\/([a-z0-9-]+)\/export$/);
    if (campaignExportMatch && req.method === "GET") return handleCampaignExport(req, res, url, campaignExportMatch[1]);
    const campaignStreamMatch = route.match(/^\/api\/campaigns\/([a-z0-9-]+)\/stream$/);
    if (campaignStreamMatch && req.method === "GET") return handleCampaignStream(req, res, url, campaignStreamMatch[1]);
    const campaignTaskTransitionMatch = route.match(/^\/api\/campaigns\/([a-z0-9-]+)\/tasks\/([a-z0-9-]+)\/(reject|cancel)$/);
    if (campaignTaskTransitionMatch && req.method === "POST") {
      return handleCampaignTaskTransition(req, res, url, campaignTaskTransitionMatch[1], campaignTaskTransitionMatch[2], campaignTaskTransitionMatch[3]);
    }
    const campaignTaskMatch = route.match(/^\/api\/campaigns\/([a-z0-9-]+)\/tasks\/([a-z0-9-]+)$/);
    if (campaignTaskMatch && req.method === "PATCH") return handleCampaignTaskUpdate(req, res, url, campaignTaskMatch[1], campaignTaskMatch[2]);
    const campaignTasksMatch = route.match(/^\/api\/campaigns\/([a-z0-9-]+)\/tasks$/);
    if (campaignTasksMatch && req.method === "POST") return handleCampaignTaskCreate(req, res, url, campaignTasksMatch[1]);
    const campaignWaiverMatch = route.match(/^\/api\/campaigns\/([a-z0-9-]+)\/control-waivers$/);
    if (campaignWaiverMatch && req.method === "POST") return handleCampaignControlWaiver(req, res, url, campaignWaiverMatch[1]);
    const campaignWarningsMatch = route.match(/^\/api\/campaigns\/([a-z0-9-]+)\/warning-acknowledgements$/);
    if (campaignWarningsMatch && req.method === "POST") return handleCampaignWarningAcknowledgement(req, res, url, campaignWarningsMatch[1]);
    const campaignTransitionMatch = route.match(/^\/api\/campaigns\/([a-z0-9-]+)\/(approve|reject|cancel)$/);
    if (campaignTransitionMatch && req.method === "POST") return handleCampaignTransition(req, res, url, campaignTransitionMatch[1], campaignTransitionMatch[2]);
    const campaignMatch = route.match(/^\/api\/campaigns\/([a-z0-9-]+)$/);
    if (campaignMatch) {
      if (req.method === "GET") return handleCampaignGet(req, res, url, campaignMatch[1]);
      if (req.method === "PATCH") return handleCampaignUpdate(req, res, url, campaignMatch[1]);
      if (req.method === "DELETE") return handleCampaignDelete(req, res, url, campaignMatch[1]);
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
  // Resolve the current MCP catalog before campaign recovery so queued tasks are
  // checked against the same tool surface they will execute with.
  mcpHub
    .init()
    .then(async () => {
      log.info(`mcp ready: ${mcpHub.toolDefs().length} tool(s) available`);
      await scheduler.start();
      log.info("campaign scheduler ready");
    })
    .catch((e) => log.error(`startup service error: ${e.message}`));
});

function shutdown() {
  scheduler.stop();
  campaignStore.close();
  server.close(() => process.exit(0));
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
