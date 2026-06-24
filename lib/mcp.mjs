// MCP host for buddy.
//
// Lets buddy connect to Model Context Protocol servers and surface their tools
// to Claude alongside the built-in Corellium tools. Supports two transports:
//   - stdio: buddy spawns the server process and speaks newline-delimited
//     JSON-RPC over its stdin/stdout (persistent connection).
//   - http:  Streamable HTTP — POST JSON-RPC to the server URL; responses may
//     be JSON or an SSE stream.
//
// Tools are namespaced as `mcp__<server>__<tool>` so they never collide with
// the built-in tools. Zero external dependencies (Node built-ins only).

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { createLogger } from "./log.mjs";

const STATE_DIR = process.env.BUDDY_STATE_DIR || "/var/lib/corellium-buddy";
const CONFIG_PATH = process.env.BUDDY_MCP_CONFIG || path.join(STATE_DIR, "mcp-servers.json");
const PROTOCOL_VERSION = "2025-06-18";
const REQUEST_TIMEOUT_MS = 30000;
const CONNECT_TIMEOUT_MS = 12000;
const MAX_RESULT = 16000;

// Tagged logger: lines come out as "[info] [mcp] …". `log.info` keeps the prior
// behaviour for routine connection lines; failures use warn/error and the
// verbose HTTP-request dumps drop to debug (BUDDY_LOG_LEVEL=debug to see them).
const mlog = createLogger("mcp");
const log = mlog.info;

function loadConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    return Array.isArray(cfg?.servers) ? cfg.servers : [];
  } catch {
    return [];
  }
}

// Claude tool names must match ^[a-zA-Z0-9_-]{1,64}$.
function sanitizeName(name) {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
}

function mcpContentToText(content) {
  if (!Array.isArray(content)) {
    return typeof content === "string" ? content : JSON.stringify(content || {});
  }
  const parts = content.map((b) => {
    if (!b || typeof b !== "object") return String(b);
    if (b.type === "text") return b.text || "";
    if (b.type === "resource" && b.resource) return b.resource.text || JSON.stringify(b.resource);
    return `[${b.type || "unknown"}]`;
  });
  let s = parts.join("\n");
  if (s.length > MAX_RESULT) s = s.slice(0, MAX_RESULT) + "\n…[truncated]";
  return s;
}

// ---- transports ------------------------------------------------------------

class StdioTransport {
  constructor(cfg) {
    this.cfg = cfg;
    this.proc = null;
    this.buf = "";
    this.pending = new Map();
    this.nextId = 1;
  }
  async start() {
    this.proc = spawn(this.cfg.command, this.cfg.args || [], {
      env: { ...process.env, ...(this.cfg.env || {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc.stdout.on("data", (d) => this._onData(d));
    this.proc.stderr.on("data", (d) => mlog.warn(`${this.cfg.name} stderr: ${String(d).trim()}`));
    this.proc.on("exit", (code) => {
      this._failAll(new Error(`process exited (${code})`));
      this.proc = null;
    });
    this.proc.on("error", (e) => this._failAll(e));
  }
  _onData(d) {
    this.buf += d.toString("utf8");
    let idx;
    while ((idx = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || "mcp error"));
        else resolve(msg.result);
      }
    }
  }
  _failAll(err) {
    for (const { reject } of this.pending.values()) reject(err);
    this.pending.clear();
  }
  request(method, params) {
    if (!this.proc) return Promise.reject(new Error("not connected"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`timeout calling ${method}`));
        }
      }, REQUEST_TIMEOUT_MS);
    });
  }
  notify(method, params) {
    if (this.proc) this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }
  async stop() {
    if (this.proc) {
      this.proc.kill();
      this.proc = null;
    }
  }
}

class HttpTransport {
  constructor(cfg) {
    this.cfg = cfg;
    this.nextId = 1;
    this.sessionId = null;
    this.protocolVersion = null;
  }
  async start() {}
  async request(method, params, extraHeaders) {
    const id = this.nextId++;
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(this.cfg.headers || {}),
      ...(extraHeaders || {}),
    };
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
    if (this.protocolVersion) headers["MCP-Protocol-Version"] = this.protocolVersion;
    mlog.debug(`http ${method} auth=${!!headers.Authorization} sid=${this.sessionId || "-"}`);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(this.cfg.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        signal: ac.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    const sid = res.headers.get("mcp-session-id");
    if (sid) this.sessionId = sid;
    const ct = res.headers.get("content-type") || "";
    if (ct.includes("text/event-stream")) {
      const text = await res.text();
      for (const block of text.split("\n\n")) {
        const line = block.split("\n").find((l) => l.startsWith("data:"));
        if (!line) continue;
        try {
          const msg = JSON.parse(line.slice(5).trim());
          if (msg.id === id) {
            if (msg.error) throw new Error(msg.error.message || "mcp error");
            return msg.result;
          }
        } catch {
          /* keep scanning */
        }
      }
      throw new Error("no matching response in SSE stream");
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const msg = await res.json();
    if (msg.error) throw new Error(msg.error.message || "mcp error");
    return msg.result;
  }
  async notify(method, params, extraHeaders) {
    const headers = {
      "Content-Type": "application/json",
      ...(this.cfg.headers || {}),
      ...(extraHeaders || {}),
    };
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
    try {
      await fetch(this.cfg.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", method, params }),
      });
    } catch {
      /* notifications are best-effort */
    }
  }
  async stop() {}
}

// ---- client + hub ----------------------------------------------------------

class McpClient {
  constructor(cfg) {
    this.cfg = cfg;
    this.name = cfg.name;
    this.transport = cfg.transport === "http" ? new HttpTransport(cfg) : new StdioTransport(cfg);
  }
  // extraHeaders (e.g. Authorization) are sent on the discovery requests for
  // servers that require auth even to list tools.
  async connect(extraHeaders) {
    await this.transport.start();
    const init = await withTimeout(
      this.transport.request(
        "initialize",
        {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "corellium-buddy", version: "1.0" },
        },
        extraHeaders
      ),
      CONNECT_TIMEOUT_MS,
      "initialize"
    );
    // Remember the negotiated protocol version (HTTP transport echoes it back
    // as a header on subsequent requests, which the MCP SDK server requires).
    if (init && init.protocolVersion) this.transport.protocolVersion = init.protocolVersion;
    this.transport.notify("notifications/initialized", {}, extraHeaders);
    const list = await this.transport.request("tools/list", {}, extraHeaders);
    return (list && list.tools) || [];
  }
  call(toolName, args, extraHeaders) {
    return this.transport.request("tools/call", { name: toolName, arguments: args || {} }, extraHeaders);
  }
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`timeout: ${label}`)), ms)),
  ]);
}

export class McpHub {
  constructor() {
    this.clients = new Map(); // server name -> McpClient
    this.toolMap = new Map(); // claudeName -> { client, toolName, forwardAuth, serverName }
    this.defs = new Map(); // claudeName -> Anthropic tool def
    this.serverCfgs = new Map(); // server name -> config (for reconnects)
    this.deferred = []; // server cfgs that need a user token before connecting
    this.connecting = new Map(); // server name -> in-flight connect promise
  }

  // Connect to configured servers. Servers that authenticate per-user
  // (HTTP + forwardAuth) can't be listed without a token, so we defer their
  // discovery to the first chat (see ensureReady). Failures are logged and
  // skipped so a bad server never takes buddy down.
  async init() {
    const servers = loadConfig();
    if (!servers.length) {
      log(`no MCP servers configured (${CONFIG_PATH})`);
      return;
    }
    await Promise.all(
      servers.map(async (s) => {
        if (s.enabled === false || !s.name) return;
        if (s.transport === "http" && s.forwardAuth) {
          this.deferred.push(s);
          log(`deferring ${s.name} (per-user auth) until first request`);
          return;
        }
        try {
          await this._connectServer(s);
        } catch (e) {
          mlog.warn(`failed ${s.name}: ${e.message}`);
        }
      })
    );
  }

  // Connect deferred (per-user-auth) servers using the given token. Idempotent:
  // once a server is connected its tools are cached and reused for all users.
  async ensureReady(token) {
    for (const cfg of this.deferred) {
      if (this.clients.has(cfg.name)) continue;
      if (!this.connecting.has(cfg.name)) {
        const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
        const p = this._connectServer(cfg, headers)
          .catch((e) => mlog.warn(`failed ${cfg.name}: ${e.message}`))
          .finally(() => this.connecting.delete(cfg.name));
        this.connecting.set(cfg.name, p);
      }
      try {
        await this.connecting.get(cfg.name);
      } catch {
        /* logged above */
      }
    }
  }

  async _connectServer(cfg, extraHeaders) {
    this.serverCfgs.set(cfg.name, cfg);
    const client = new McpClient(cfg);
    try {
      const tools = await client.connect(extraHeaders);
      this.clients.set(cfg.name, client);
      let added = 0;
      for (const t of tools) {
        let claudeName = sanitizeName(`mcp__${cfg.name}__${t.name}`);
        let n = 1;
        while (this.toolMap.has(claudeName)) claudeName = sanitizeName(`${claudeName}_${n++}`);
        this.toolMap.set(claudeName, {
          client,
          toolName: t.name,
          forwardAuth: !!cfg.forwardAuth,
          serverName: cfg.name,
        });
        const schema =
          t.inputSchema && typeof t.inputSchema === "object"
            ? t.inputSchema
            : { type: "object", properties: {} };
        this.defs.set(claudeName, {
          name: claudeName,
          description: `[${cfg.name}] ${t.description || t.name}`,
          input_schema: schema,
        });
        added++;
      }
      log(`connected ${cfg.name} via ${cfg.transport || "stdio"} (${added} tools)`);
    } catch (e) {
      try {
        await client.transport.stop();
      } catch {}
      throw e;
    }
  }

  // Remove a server's tools/client so it can be reconnected fresh.
  _dropServer(name) {
    const client = this.clients.get(name);
    if (client) {
      try {
        client.transport.stop();
      } catch {}
      this.clients.delete(name);
    }
    for (const [k, v] of this.toolMap) {
      if (v.serverName === name) {
        this.toolMap.delete(k);
        this.defs.delete(k);
      }
    }
  }

  _isSessionError(e) {
    return /HTTP 40[0-9]|session|initialize/i.test((e && e.message) || "");
  }

  toolDefs() {
    return [...this.defs.values()];
  }
  handles(name) {
    return this.toolMap.has(name);
  }

  // Dispatch an MCP tool call. ctx may carry the user's Corellium token, which
  // is forwarded as a Bearer header to servers configured with forwardAuth.
  async call(name, input, ctx) {
    let entry = this.toolMap.get(name);
    if (!entry) return { ok: false, content: `Unknown MCP tool: ${name}` };
    mlog.debug(`call ${name} forwardAuth=${entry.forwardAuth} hasToken=${!!(ctx && ctx.token)}`);
    const headers = (e) =>
      e.forwardAuth && ctx && ctx.token ? { Authorization: `Bearer ${ctx.token}` } : undefined;
    const exec = async (e) => {
      const r = await e.client.call(e.toolName, input || {}, headers(e));
      return { ok: !(r && r.isError), content: mcpContentToText(r && r.content) || "(no output)" };
    };
    try {
      return await exec(entry);
    } catch (e) {
      // The MCP server may have restarted, invalidating our cached session.
      // Reconnect once (using this user's token) and retry the call.
      if (this._isSessionError(e) && ctx && ctx.token) {
        const cfg = this.serverCfgs.get(entry.serverName);
        if (cfg) {
          mlog.warn(`reconnecting ${entry.serverName} after session error: ${e.message}`);
          this._dropServer(entry.serverName);
          try {
            await this._connectServer(cfg, { Authorization: `Bearer ${ctx.token}` });
            const fresh = this.toolMap.get(name);
            if (fresh) return await exec(fresh);
          } catch (e2) {
            return { ok: false, content: `${name} failed after reconnect: ${e2.message}` };
          }
        }
      }
      return { ok: false, content: `${name} failed: ${e.message}` };
    }
  }

  async shutdown() {
    for (const c of this.clients.values()) {
      try {
        await c.transport.stop();
      } catch {}
    }
  }
}
