#!/usr/bin/env node
// IPA-repo MCP server for buddy — lets buddy fetch decrypted iOS apps from a
// remote HTTP/REST repository (https://ipas.tfp0labs.com by default) and install
// them onto a Corellium device.
//
// Transport: Streamable HTTP (newline JSON-RPC over POST), so buddy's MCP host
// can forward the caller's Corellium bearer token to us (forwardAuth). The repo
// API key is ours (server-side env); the Corellium token is the user's, arriving
// per-request in the Authorization header and re-used against buddy's local
// /api/v1 proxy to upload + install.
//
// Why async jobs: the repo's IPAs are large (100s of MB) and buddy's MCP host
// aborts any tool call that takes longer than ~30s (REQUEST_TIMEOUT_MS). So
// download_ipa / install_app start a background job and return a jobId; the
// model polls job_status until it's done.
//
// Config (env):
//   IPA_REPO_BASE_URL   repo API base (default https://ipas.tfp0labs.com/api)
//   IPA_REPO_API_KEY    repo bearer key (required; ipa_live_...)
//   BUDDY_API_BASE      Corellium proxy base (default http://127.0.0.1:3000/api/v1)
//   IPA_MCP_PORT        listen port (default 3200)
//   IPA_MCP_HOST        listen host (default 127.0.0.1)
//   IPA_CACHE_DIR       where downloaded IPAs are cached (default
//                       /var/lib/corellium-buddy/ipa-cache)
//   IPA_MAX_BYTES       refuse downloads larger than this (default 3 GB)
//
// Zero external dependencies — Node 22 built-ins only (crlm-node on the appliance).

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

const PROTOCOL_VERSION = "2025-06-18";
const REPO_BASE = (process.env.IPA_REPO_BASE_URL || "https://ipas.tfp0labs.com/api").replace(/\/+$/, "");
const REPO_KEY = process.env.IPA_REPO_API_KEY || "";
const BUDDY_API_BASE = (process.env.BUDDY_API_BASE || "http://127.0.0.1:3000/api/v1").replace(/\/+$/, "");
const PORT = int(process.env.IPA_MCP_PORT, 3200);
const HOST = process.env.IPA_MCP_HOST || "127.0.0.1";
const CACHE_DIR = process.env.IPA_CACHE_DIR || "/var/lib/corellium-buddy/ipa-cache";
const MAX_BYTES = int(process.env.IPA_MAX_BYTES, 3 * 1024 * 1024 * 1024);
const MAX_RESULT = 16000; // mirror buddy's MCP host output cap

function int(v, dflt) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : dflt;
}
function log(msg) {
  // stdout is reserved for nothing here (HTTP transport), but keep logs on stderr
  // to match the stdio servers' discipline.
  console.error(`[ipa-repo] ${msg}`);
}

class ToolError extends Error {}

// ---- repo API client (our key) ---------------------------------------------

async function repoFetch(p, { method = "GET", body, raw, timeoutMs = 25000 } = {}) {
  if (!REPO_KEY) throw new ToolError("IPA_REPO_API_KEY is not set on the server");
  const url = p.startsWith("http") ? p : `${REPO_BASE}${p}`;
  const headers = { Authorization: `Bearer ${REPO_KEY}`, Accept: "application/json" };
  let payload;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, { method, headers, body: payload, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
  if (raw) return res;
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const detail = json && json.error ? json.error : `HTTP ${res.status}`;
    throw new ToolError(`repo ${method} ${p} failed: ${detail}`);
  }
  return json;
}

// ---- Corellium proxy client (caller's token) -------------------------------

// Encode a device path segment-by-segment (preserves slashes, escapes each part)
// — matches buddy's corellium.mjs encodePath.
function encodeDevicePath(p) {
  return String(p)
    .replace(/^\/+/, "")
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

async function corellium(token, method, p, { body, raw, timeoutMs = 25000 } = {}) {
  if (!token) throw new ToolError("no Corellium token forwarded — open buddy from a device session");
  const url = `${BUDDY_API_BASE}${p}`;
  const headers = { Authorization: `Bearer ${token}` };
  let payload;
  if (raw !== undefined) {
    headers["Content-Type"] = "application/octet-stream";
    payload = raw;
    headers["Content-Length"] = String(raw.length);
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, { method, headers, body: payload, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const detail = (json && (json.error || json.message)) || `HTTP ${res.status}`;
    throw new ToolError(`corellium ${method} ${p} failed: ${detail}`);
  }
  return json;
}

// ---- app/version resolution -------------------------------------------------

// Resolve {appId, versionId?} to the concrete version record we'll download,
// pulling bundleId/version/size/hash from the app-detail endpoint. When
// versionId is omitted, the newest version (first in appVersions) is used.
async function resolveVersion(appId, versionId) {
  const detail = await repoFetch(`/v1/apps/${encodeURIComponent(appId)}`);
  const versions = Array.isArray(detail.appVersions) ? detail.appVersions : [];
  if (!versions.length) throw new ToolError(`app ${appId} has no available versions`);
  let v;
  if (versionId) {
    v = versions.find((x) => String(x.versionId) === String(versionId));
    if (!v) throw new ToolError(`version ${versionId} not found for app ${appId}`);
  } else {
    v = versions[0];
  }
  return {
    appId: String(appId),
    bundleId: detail.bundleId,
    versionId: String(v.versionId),
    version: v.version,
    size: v.size,
    hash: v.hash, // sha256 of the decrypted IPA, per the repo
    isSigned: v.isSigned,
    minimumOsVersion: v.minimumOsVersion,
  };
}

function ipaCachePath(meta) {
  const safe = `${meta.bundleId || meta.appId}-${meta.version || meta.versionId}-${meta.versionId}`.replace(
    /[^A-Za-z0-9._-]/g,
    "_"
  );
  return path.join(CACHE_DIR, `${safe}.ipa`);
}

// Download the IPA for a resolved version into the cache, verifying sha256
// against the repo's hash. Returns { path, size, sha256, verified }. onProgress
// receives bytes-so-far for job tracking.
async function downloadToCache(meta, onProgress) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const dest = ipaCachePath(meta);

  // Reuse a previously cached + verified IPA when the hash matches.
  if (meta.hash && fs.existsSync(dest)) {
    const existing = await sha256File(dest);
    if (existing === meta.hash) {
      const st = fs.statSync(dest);
      return { path: dest, size: st.size, sha256: existing, verified: true, cached: true };
    }
  }

  const dl = await repoFetch(`/v1/apps/${encodeURIComponent(meta.appId)}/versions/${encodeURIComponent(meta.versionId)}/download`);
  if (!dl || !dl.url) throw new ToolError("download endpoint returned no signed URL");

  const res = await fetch(dl.url);
  if (!res.ok || !res.body) throw new ToolError(`signed URL download failed: HTTP ${res.status}`);
  const declared = int(res.headers.get("content-length"), meta.size || 0);
  if (declared && declared > MAX_BYTES) {
    throw new ToolError(`IPA is ${declared} bytes, exceeds IPA_MAX_BYTES (${MAX_BYTES})`);
  }

  const tmp = `${dest}.part`;
  const hash = createHash("sha256");
  let seen = 0;
  const src = Readable.fromWeb(res.body);
  src.on("data", (chunk) => {
    seen += chunk.length;
    hash.update(chunk);
    if (seen > MAX_BYTES) src.destroy(new ToolError(`download exceeded IPA_MAX_BYTES (${MAX_BYTES})`));
    if (onProgress) onProgress(seen, declared);
  });
  try {
    await pipeline(src, fs.createWriteStream(tmp));
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e instanceof ToolError ? e : new ToolError(`download failed: ${e.message}`);
  }

  const sha256 = hash.digest("hex");
  const verified = meta.hash ? sha256 === meta.hash : null;
  if (verified === false) {
    try { fs.unlinkSync(tmp); } catch {}
    throw new ToolError(`hash mismatch: got ${sha256}, repo expected ${meta.hash}`);
  }
  fs.renameSync(tmp, dest);
  return { path: dest, size: seen, sha256, verified };
}

function sha256File(p) {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    fs.createReadStream(p)
      .on("data", (c) => h.update(c))
      .on("error", reject)
      .on("end", () => resolve(h.digest("hex")));
  });
}

// ---- Corellium install flow -------------------------------------------------

async function appReady(token, instanceId) {
  try {
    const r = await corellium(token, "GET", `/instances/${encodeURIComponent(instanceId)}/agent/v1/app/ready`);
    // Agent returns {ready:true} (or similar) when the app subsystem is up.
    return { ready: r && (r.ready === true || r.ready === undefined), detail: r };
  } catch (e) {
    return { ready: false, detail: { error: e.message } };
  }
}

async function uploadToDevice(token, instanceId, localPath, deviceName) {
  const buf = fs.readFileSync(localPath);
  const devicePath = `tmp/${deviceName}`;
  await corellium(
    token,
    "PUT",
    `/instances/${encodeURIComponent(instanceId)}/agent/v1/file/device/${encodeDevicePath(devicePath)}`,
    { raw: buf, timeoutMs: 120000 }
  );
  return `/${devicePath}`;
}

async function installFromDevicePath(token, instanceId, devicePath) {
  return corellium(token, "POST", `/instances/${encodeURIComponent(instanceId)}/agent/v1/app/install`, {
    body: { path: devicePath },
    timeoutMs: 120000,
  });
}

// ---- async job registry -----------------------------------------------------

const jobs = new Map(); // jobId -> { id, type, state, step, progress, result, error, createdAt }
let jobSeq = 1;

function newJob(type) {
  const id = `job_${jobSeq++}`;
  const job = { id, type, state: "running", step: "starting", progress: null, result: null, error: null };
  jobs.set(id, job);
  // Bound memory: keep the most recent 50 jobs.
  if (jobs.size > 50) {
    const oldest = jobs.keys().next().value;
    jobs.delete(oldest);
  }
  return job;
}
function jobView(job) {
  if (!job) return null;
  const { id, type, state, step, progress, result, error } = job;
  return { jobId: id, type, state, step, progress, result, error };
}

function runDownloadJob(meta) {
  const job = newJob("download");
  job.meta = { appId: meta.appId, bundleId: meta.bundleId, version: meta.version, versionId: meta.versionId };
  (async () => {
    job.step = "downloading";
    const dl = await downloadToCache(meta, (seen, total) => {
      job.progress = { phase: "download", bytes: seen, total: total || meta.size || null };
    });
    job.state = "done";
    job.step = "complete";
    job.result = { ...job.meta, ...dl };
  })().catch((e) => {
    job.state = "error";
    job.error = e.message;
  });
  return job;
}

function runInstallJob(token, instanceId, meta, ipaPath) {
  const job = newJob("install");
  job.meta = { instanceId, appId: meta && meta.appId, bundleId: meta && meta.bundleId, version: meta && meta.version };
  (async () => {
    // 1. wait for the app subsystem
    job.step = "checking app subsystem";
    const ready = await appReady(token, instanceId);
    if (!ready.ready) throw new ToolError(`device app subsystem not ready: ${JSON.stringify(ready.detail)}`);

    // 2. obtain a local IPA (download if not handed one)
    let local = ipaPath;
    let dlInfo = null;
    if (local) {
      if (!fs.existsSync(local)) throw new ToolError(`ipaPath does not exist: ${local}`);
    } else {
      job.step = "downloading";
      dlInfo = await downloadToCache(meta, (seen, total) => {
        job.progress = { phase: "download", bytes: seen, total: total || meta.size || null };
      });
      local = dlInfo.path;
    }

    // 3. upload to the device
    job.step = "uploading to device";
    job.progress = { phase: "upload" };
    const deviceName = path.basename(local);
    const devicePath = await uploadToDevice(token, instanceId, local, deviceName);

    // 4. trigger install
    job.step = "installing";
    const installResult = await installFromDevicePath(token, instanceId, devicePath);

    job.state = "done";
    job.step = "complete";
    job.result = {
      ...job.meta,
      devicePath,
      download: dlInfo,
      install: installResult,
      note: "Install requested. Poll install_status to confirm the bundle appears in the app list.",
    };
  })().catch((e) => {
    job.state = "error";
    job.error = e.message;
  });
  return job;
}

// ---- tools ------------------------------------------------------------------

const TOOLS = [
  {
    name: "account_info",
    description:
      "Show the IPA repository account: user id, membership tier, and remaining app-request quota (GET /v1/me).",
    inputSchema: { type: "object", properties: {} },
    handler: async () => {
      const me = await repoFetch("/v1/me");
      return me;
    },
  },
  {
    name: "search_apps",
    description:
      "Search the IPA repository for available decrypted iOS apps. Returns appId, bundleId, title, developer, and the latest version. Use the appId with list_app_versions / download_ipa / install_app.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search text (matched against app name / bundle id). Omit to browse." },
        page: { type: "integer", description: "1-based page number (default 1)." },
        limit: { type: "integer", description: "Results per page (default 25, max 100)." },
      },
    },
    handler: async ({ query, page, limit }) => {
      const qs = new URLSearchParams();
      if (query) qs.set("q", query);
      qs.set("page", String(page || 1));
      qs.set("limit", String(Math.min(limit || 25, 100)));
      const r = await repoFetch(`/v1/apps?${qs.toString()}`);
      const apps = (r.data || []).map((a) => ({
        appId: a.appId,
        bundleId: a.bundleId,
        title: a.latestMetadata && a.latestMetadata.title,
        developer: a.developer && a.developer.name,
        latestVersion: a.latestVersion && { versionId: a.latestVersion.versionId, version: a.latestVersion.version },
      }));
      return { pagination: r.pagination, count: apps.length, apps };
    },
  },
  {
    name: "list_app_versions",
    description:
      "List the available versions of an app in the repository (newest first), with versionId, version string, size, minimum iOS version, signed status, and sha256. Pass a versionId to download_ipa/install_app to pin a specific build; otherwise the newest is used.",
    inputSchema: {
      type: "object",
      properties: { appId: { type: "string", description: "The repository appId (from search_apps)." } },
      required: ["appId"],
    },
    handler: async ({ appId }) => {
      const detail = await repoFetch(`/v1/apps/${encodeURIComponent(appId)}`);
      const versions = (detail.appVersions || []).map((v) => ({
        versionId: v.versionId,
        version: v.version,
        size: v.size,
        minimumOsVersion: v.minimumOsVersion,
        isSigned: v.isSigned,
        sha256: v.hash,
        releaseDate: v.releaseDate,
      }));
      return { appId: detail.appId, bundleId: detail.bundleId, appStoreUrl: detail.appStoreUrl, count: versions.length, versions };
    },
  },
  {
    name: "list_requests",
    description:
      "List app-decryption requests you've submitted to the repository (GET /v1/requests), with their status.",
    inputSchema: { type: "object", properties: {} },
    handler: async () => {
      const r = await repoFetch("/v1/requests");
      const list = Array.isArray(r) ? r : r.data || [];
      return { count: list.length, requests: list };
    },
  },
  {
    name: "request_app",
    description:
      "Request that the repository fetch + decrypt an app that isn't in the catalog yet (POST /v1/requests). Consumes one unit of your request quota (see account_info). All four fields are required; the App Store id is the numeric id from the app's apps.apple.com URL.",
    inputSchema: {
      type: "object",
      properties: {
        appStoreId: { type: "string", description: "Numeric App Store id (e.g. 1511601750 from the apps.apple.com URL)." },
        bundleId: { type: "string", description: "App bundle id (e.g. com.1password.1password)." },
        appName: { type: "string", description: "Human-readable app name." },
        developerName: { type: "string", description: "Developer / publisher name." },
      },
      required: ["appStoreId", "bundleId", "appName", "developerName"],
    },
    handler: async ({ appStoreId, bundleId, appName, developerName }) => {
      const r = await repoFetch("/v1/requests", {
        method: "POST",
        body: { appStoreId: String(appStoreId), bundleId, appName, developerName },
      });
      return r;
    },
  },
  {
    name: "download_ipa",
    description:
      "Download an app's IPA from the repository onto the appliance cache (does NOT install). Large files download in the background — returns a jobId immediately; poll job_status until state is 'done' to get the local path + verified sha256. Defaults to the newest version when versionId is omitted.",
    inputSchema: {
      type: "object",
      properties: {
        appId: { type: "string", description: "The repository appId (from search_apps)." },
        versionId: { type: "string", description: "Optional specific versionId (from list_app_versions). Defaults to newest." },
      },
      required: ["appId"],
    },
    handler: async ({ appId, versionId }) => {
      const meta = await resolveVersion(appId, versionId);
      const job = runDownloadJob(meta);
      return { ...jobView(job), resolved: meta };
    },
  },
  {
    name: "install_app",
    description:
      "Install an app from the repository onto a Corellium device: downloads the IPA (or reuses one from download_ipa), uploads it to the device, and triggers install. Runs in the background — returns a jobId; poll job_status until 'done', then call install_status to confirm. Requires an active device session (the Corellium token is taken from your buddy session).",
    inputSchema: {
      type: "object",
      properties: {
        instanceId: { type: "string", description: "The Corellium instance/device id to install onto." },
        appId: { type: "string", description: "Repository appId to install (omit if providing ipaPath)." },
        versionId: { type: "string", description: "Optional specific versionId; defaults to newest." },
        ipaPath: { type: "string", description: "Optional path to an already-downloaded IPA on the appliance (from a download_ipa job result), skipping re-download." },
      },
      required: ["instanceId"],
    },
    handler: async ({ instanceId, appId, versionId, ipaPath }, ctx) => {
      if (!instanceId) throw new ToolError("instanceId is required");
      let meta = null;
      if (!ipaPath) {
        if (!appId) throw new ToolError("provide either appId or ipaPath");
        meta = await resolveVersion(appId, versionId);
      }
      const job = runInstallJob(ctx.token, instanceId, meta, ipaPath);
      return { ...jobView(job), resolved: meta };
    },
  },
  {
    name: "job_status",
    description:
      "Check the status of a download_ipa or install_app background job by its jobId. state is one of running|done|error; when done, result holds the outcome.",
    inputSchema: {
      type: "object",
      properties: { jobId: { type: "string", description: "The jobId returned by download_ipa / install_app." } },
      required: ["jobId"],
    },
    handler: async ({ jobId }) => {
      const job = jobs.get(jobId);
      if (!job) throw new ToolError(`unknown jobId: ${jobId}`);
      return jobView(job);
    },
  },
  {
    name: "install_status",
    description:
      "Verify install state on a device: reports whether the app subsystem is ready and lists installed apps. Pass a bundleId to confirm a specific app installed and report its version.",
    inputSchema: {
      type: "object",
      properties: {
        instanceId: { type: "string", description: "The Corellium instance/device id." },
        bundleId: { type: "string", description: "Optional bundle id to confirm is installed (e.g. com.1password.1password)." },
      },
      required: ["instanceId"],
    },
    handler: async ({ instanceId, bundleId }, ctx) => {
      if (!instanceId) throw new ToolError("instanceId is required");
      const ready = await appReady(ctx.token, instanceId);
      const list = await corellium(ctx.token, "GET", `/instances/${encodeURIComponent(instanceId)}/agent/v1/app/apps?loadIcons=0`);
      const apps = Array.isArray(list) ? list : list.apps || list.data || [];
      const out = { appSubsystemReady: ready.ready, installedCount: apps.length };
      if (bundleId) {
        const found = apps.find((a) => a && (a.bundleID === bundleId || a.bundleId === bundleId));
        out.found = !!found;
        if (found) out.app = { bundleId, name: found.name || found.label, version: found.version || found.bundleVersion };
      }
      return out;
    },
  },
];

const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));

// ---- JSON-RPC over Streamable HTTP -----------------------------------------

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}
function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function toolResult(obj) {
  let text = typeof obj === "string" ? obj : JSON.stringify(obj, null, 2);
  if (text.length > MAX_RESULT) text = text.slice(0, MAX_RESULT) + "\n…[truncated]";
  return { content: [{ type: "text", text }] };
}
function toolError(message) {
  return { content: [{ type: "text", text: message }], isError: true };
}

async function handleRpc(msg, ctx) {
  const { id, method, params } = msg || {};
  if (method === "initialize") {
    return rpcResult(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { name: "ipa-repo", version: "1.0" },
    });
  }
  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return null; // notification — no response
  }
  if (method === "tools/list") {
    return rpcResult(id, {
      tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
    });
  }
  if (method === "tools/call") {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    const tool = TOOL_MAP.get(name);
    if (!tool) return rpcResult(id, toolError(`unknown tool: ${name}`));
    try {
      const out = await tool.handler(args, ctx);
      return rpcResult(id, toolResult(out));
    } catch (e) {
      const msg = e instanceof ToolError ? e.message : `${name} failed: ${e.message}`;
      return rpcResult(id, toolError(msg));
    }
  }
  if (id === undefined) return null;
  return rpcError(id, -32601, `method not found: ${method}`);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > 5 * 1024 * 1024) reject(new Error("request body too large"));
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET") {
    // Health check / liveness.
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, server: "ipa-repo", tools: TOOLS.length }));
    return;
  }
  if (req.method !== "POST") {
    res.writeHead(405).end();
    return;
  }
  // The caller's Corellium bearer token (forwarded by buddy's MCP host).
  const auth = req.headers["authorization"] || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  const ctx = { token };

  let body;
  try {
    body = await readBody(req);
  } catch (e) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify(rpcError(null, -32700, e.message)));
    return;
  }

  let msg;
  try {
    msg = JSON.parse(body);
  } catch {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify(rpcError(null, -32700, "parse error")));
    return;
  }

  try {
    const out = await handleRpc(msg, ctx);
    if (out === null) {
      res.writeHead(202).end(); // notification
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(out));
  } catch (e) {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify(rpcError(msg && msg.id, -32603, e.message)));
  }
});

server.listen(PORT, HOST, () => {
  log(`listening on http://${HOST}:${PORT}  repo=${REPO_BASE}  proxy=${BUDDY_API_BASE}`);
  if (!REPO_KEY) log("WARNING: IPA_REPO_API_KEY is not set — repo calls will fail");
});
