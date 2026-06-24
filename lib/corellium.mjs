// Corellium REST API client for buddy-server.
//
// All calls go to the local frontend Express server (which proxies /api/v1/* to
// the coordinator) so we ride the exact same path the browser uses. The
// coordinator's auth() accepts both "Bearer <token>" and a raw token, so we
// always send "Bearer <token>" — works for JWT session tokens and 20hex.128hex
// API tokens alike.

const API_BASE = process.env.BUDDY_API_BASE || "http://127.0.0.1:3000/api/v1";
const DEFAULT_TIMEOUT_MS = 25000;

class CorelliumError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = "CorelliumError";
    this.status = status;
    this.body = body;
  }
}

// Transient status codes worth retrying.
const RETRYABLE = new Set([429, 502, 503, 504]);
const MAX_RETRIES = 3;
const RETRY_BASE_MS = 500;

async function apiFetch(token, method, path, { body, raw, binary, timeoutMs } = {}) {
  const url = path.startsWith("http") ? path : `${API_BASE}${path}`;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const headers = { Authorization: `Bearer ${token}` };
    let payload;
    if (raw !== undefined) {
      headers["Content-Type"] = "application/octet-stream";
      payload = raw;
    } else if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs || DEFAULT_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(url, { method, headers, body: payload, signal: ac.signal });
    } catch (err) {
      clearTimeout(timer);
      if (err.name === "AbortError") {
        throw new CorelliumError(`Request to ${path} timed out`, 504);
      }
      // Network-level errors are retryable.
      if (attempt < MAX_RETRIES) {
        await sleep(RETRY_BASE_MS * 2 ** attempt);
        continue;
      }
      throw new CorelliumError(`Network error calling ${path}: ${err.message}`, 502);
    }
    clearTimeout(timer);

    // Honour Retry-After on 429, otherwise use exponential backoff.
    if (RETRYABLE.has(res.status) && attempt < MAX_RETRIES) {
      const retryAfter = parseInt(res.headers.get("retry-after") || "0", 10);
      const delay = retryAfter > 0 ? retryAfter * 1000 : RETRY_BASE_MS * 2 ** attempt;
      await sleep(delay);
      continue;
    }

    const ct = res.headers.get("content-type") || "";
    let data;
    if (binary) {
      data = await res.arrayBuffer();
    } else if (ct.includes("application/json")) {
      data = await res.json().catch(() => null);
    } else {
      data = await res.text();
    }
    if (!res.ok) {
      const msg =
        (data && typeof data === "object" && (data.error || data.message)) ||
        (typeof data === "string" && data.slice(0, 300)) ||
        `HTTP ${res.status}`;
      throw new CorelliumError(msg, res.status, data);
    }
    return data;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---- Identity & authorization ---------------------------------------------

// Derive a stable per-user identity from the Corellium token WITHOUT trusting
// the browser. Session tokens are JWTs carrying the user id in a `user` claim;
// API tokens have the form 20hex.128hex (the 20-hex prefix is a stable id).
// We only trust this identity after `authorize()` proves the token is genuine.
function decodeIdentity(token) {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length === 3) {
    try {
      const json = Buffer.from(
        parts[1].replace(/-/g, "+").replace(/_/g, "/"),
        "base64"
      ).toString("utf8");
      const p = JSON.parse(json);
      const id = p.user || p.userId || p.sub || p.uuid || p.email;
      if (id) return `user:${id}`;
    } catch {
      /* not a JWT we can read */
    }
  }
  const m = token.match(/^([\da-f]{20})\.[\da-f]{128}$/);
  if (m) return `apitoken:${m[1]}`;
  return null;
}

// Authorize a buddy request: prove the token is genuine by fetching the
// instance the user is viewing (throws on invalid/no-access), then derive the
// identity from that same verified token. Returns { identity, instance }.
async function authorize(token, instanceId) {
  if (!token) throw new CorelliumError("Missing authorization token", 401);
  if (!instanceId) throw new CorelliumError("Missing instanceId", 400);
  const instance = await apiFetch(token, "GET", `/instances/${encodeURIComponent(instanceId)}`); // throws if invalid
  const identity = decodeIdentity(token);
  if (!identity) throw new CorelliumError("Could not resolve identity from token", 401);
  return { identity, instance };
}

// ---- Instance & VM operations ---------------------------------------------

const inst = (id) => `/instances/${encodeURIComponent(id)}`;
const agent = (id) => `${inst(id)}/agent/v1`;

export const corellium = {
  CorelliumError,
  authorize,
  decodeIdentity,

  getInstance: (t, id) => apiFetch(t, "GET", inst(id)),

  getConsoleLog: (t, id) => apiFetch(t, "GET", `${inst(id)}/consoleLog`),

  listApps: (t, id) =>
    apiFetch(t, "GET", `${agent(id)}/app/apps?loadIcons=0`),

  appAction: (t, id, bundleId, action /* run|kill|uninstall */) =>
    apiFetch(t, "POST", `${agent(id)}/app/apps/${encodeURIComponent(bundleId)}/${action}`),

  getProp: (t, id, property) =>
    apiFetch(t, "POST", `${agent(id)}/system/getprop`, { body: { property } }),

  getNetwork: (t, id) => apiFetch(t, "GET", `${agent(id)}/system/network`),

  readFile: (t, id, devicePath) =>
    apiFetch(t, "GET", `${agent(id)}/file/device/${encodePath(devicePath)}`),

  writeFile: (t, id, devicePath, contents) =>
    apiFetch(t, "PUT", `${agent(id)}/file/device/${encodePath(devicePath)}`, {
      raw: typeof contents === "string" ? Buffer.from(contents, "utf8") : contents,
    }),

  fridaPs: (t, id) => apiFetch(t, "POST", `${agent(id)}/frida/run-frida-ps`),

  fridaAttach: (t, id, { target_pid, target_name }) =>
    apiFetch(t, "POST", `${agent(id)}/frida/run-frida`, {
      body: { target_pid, target_name },
    }),

  fridaKill: (t, id) => apiFetch(t, "POST", `${agent(id)}/frida/run-frida-kill`),

  listHooks: (t, id) =>
    apiFetch(t, "GET", `${inst(id)}/hooks?limit=100&offset=0&sort=ASC`),

  createHook: (t, id, { label, enabled = true, patch, address, patchType }) =>
    apiFetch(t, "POST", `${inst(id)}/hooks`, {
      body: { label, enabled, patch, address, patchType },
    }),

  sendInput: (t, id, events) =>
    apiFetch(t, "POST", `${inst(id)}/input`, { body: events }),

  takeScreenshot: (t, id, scale = 2) =>
    apiFetch(t, "GET", `${inst(id)}/screenshot.png?scale=${scale}`, { binary: true }),
};

// Encode a device path segment-by-segment so slashes are preserved but each
// component is safely escaped (matches how the SPA builds file/device URLs).
function encodePath(p) {
  return String(p)
    .replace(/^\/+/, "")
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}
