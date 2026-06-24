// Kernel debugger client — speaks the GDB Remote Serial Protocol (RSP) to a
// Corellium device's kernel debug stub, which listens on the device's
// serviceIp:4000 (confirmed against a live aarch64 device).
//
// Probe findings that shape this client:
//   qSupported -> PacketSize=4096;swbreak+;hwbreak+;vContSupported+;qXfer:features:read+
//   * Ack mode is REQUIRED (no QStartNoAckMode) — '+'/'-' after every packet.
//   * PacketSize 4096 -> chunk memory reads/writes to fit.
//   * target.xml describes the aarch64 register layout (x0..x30, sp, pc, cpsr, …).
//   * Connecting HALTS the kernel (stub reports T02 immediately), so the whole
//     device is frozen while attached. Detach must reliably resume it.
//
// A SessionManager holds one live session per device (keyed by instanceId — the
// physical stub allows a single connection and freezes the device globally).
// An idle watchdog and a process-exit hook always resume+detach, so a forgotten
// session or a buddy restart never leaves a device bricked.

import net from "node:net";
import { createLogger } from "./log.mjs";

const log = createLogger("gdb");

const STUB_PORT = 4000;
const CONNECT_TIMEOUT_MS = 8000;
const CMD_TIMEOUT_MS = 10000;
const IDLE_TIMEOUT_MS = 10 * 60 * 1000; // auto-detach after 10 min of no activity
const MAX_MEM_CHUNK = 1024; // bytes per m/M packet (1024*2 hex = 2048 < 4096 PacketSize)

// ---- RSP framing helpers ---------------------------------------------------

function checksum(s) {
  let c = 0;
  for (let i = 0; i < s.length; i++) c = (c + s.charCodeAt(i)) & 0xff;
  return c.toString(16).padStart(2, "0");
}

function frame(data) {
  return `$${data}#${checksum(data)}`;
}

// Decode an RSP packet payload: expand '}' escapes (next byte XOR 0x20) and '*'
// run-length encoding (preceding char repeated by nextChar-29 additional times).
function decodePayload(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "}" && i + 1 < s.length) {
      out += String.fromCharCode(s.charCodeAt(i + 1) ^ 0x20);
      i++;
    } else if (ch === "*" && out.length && i + 1 < s.length) {
      const count = s.charCodeAt(i + 1) - 29;
      out += out[out.length - 1].repeat(Math.max(0, count));
      i++;
    } else {
      out += ch;
    }
  }
  return out;
}

// Little-endian hex (as the stub emits register/memory bytes) -> BigInt.
function hexLEtoBigInt(hex) {
  let be = "";
  for (let i = hex.length - 2; i >= 0; i -= 2) be += hex.slice(i, i + 2);
  return BigInt("0x" + (be || "0"));
}

// BigInt/number -> little-endian hex of the given byte width.
function bigIntToHexLE(value, bytes) {
  let v = BigInt(value);
  let out = "";
  for (let i = 0; i < bytes; i++) {
    out += Number(v & 0xffn).toString(16).padStart(2, "0");
    v >>= 8n;
  }
  return out;
}

function toHexAddr(addr) {
  return BigInt(addr).toString(16);
}

// ---- target.xml register map ----------------------------------------------

// Parse <reg name= bitsize=> elements in document order into an ordered list
// with byte offsets into the 'g' block. Good enough for the GP/pc/cpsr set we
// care about (they live in the first, inline core feature).
function parseRegisters(xml) {
  const regs = [];
  let offset = 0;
  const re = /<reg\s+([^>]*?)\/?>/g;
  let m;
  while ((m = re.exec(xml))) {
    const attrs = m[1];
    const name = /name="([^"]+)"/.exec(attrs)?.[1];
    const bitsize = parseInt(/bitsize="(\d+)"/.exec(attrs)?.[1] || "0", 10);
    if (!name || !bitsize) continue;
    const bytes = bitsize / 8;
    regs.push({ name, bytes, offset, index: regs.length });
    offset += bytes;
  }
  return regs;
}

// ---- one live RSP session --------------------------------------------------

class GdbSession {
  constructor(host, { instanceId, identity }) {
    this.host = host;
    this.port = STUB_PORT;
    this.instanceId = instanceId;
    this.identity = identity;
    this.sock = null;
    this.rxBuf = "";
    this.state = "disconnected"; // disconnected | stopped | running
    this.lastStop = null; // raw stop-reply payload (e.g. "T02thread:1;")
    this.regs = []; // ordered register map from target.xml
    this.outputBuf = ""; // accumulated 'O' console output from the target
    this.lastActivity = 0;

    // Strictly serial command pipeline: one packet in flight at a time.
    this._chain = Promise.resolve();
    this._pendingResponse = null; // { resolve, reject, timer }
    this._pendingAck = null; // resolve fn for the next '+'/'-'
    this._pendingStop = null; // { resolve, reject, timer } for async stop replies
    this._idleTimer = null;
  }

  // ---- connection + handshake ----

  connect() {
    return new Promise((resolve, reject) => {
      const sock = net.connect({ host: this.host, port: this.port });
      this.sock = sock;
      const onFail = (e) => reject(new Error(`connect ${this.host}:${this.port}: ${e.code || e.message}`));
      const timer = setTimeout(() => { sock.destroy(); reject(new Error("connect timed out")); }, CONNECT_TIMEOUT_MS);
      sock.once("error", onFail);
      sock.on("data", (d) => this._onData(d));
      sock.on("close", () => this._onClose());
      sock.once("connect", async () => {
        clearTimeout(timer);
        sock.removeListener("error", onFail);
        sock.on("error", (e) => log.warn(`socket error ${this.instanceId}: ${e.message}`));
        try {
          await this._handshake();
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  }

  async _handshake() {
    // The stub starts in ack mode; negotiate features and learn the reg layout.
    await this.sendCommand("qSupported:swbreak+;hwbreak+;vContSupported+;xmlRegisters=arm");
    const xml = await this._readTargetXml();
    this.regs = parseRegisters(xml);
    // The target is halted on attach — read the current stop reason.
    const stop = await this.sendCommand("?");
    this._recordStop(stop);
    this.state = "stopped";
    this._touch();
    log.info(`attached ${this.instanceId} @ ${this.host}:${this.port} (${this.regs.length} regs, stop=${this.lastStop})`);
  }

  async _readTargetXml() {
    // qXfer reads return 'm<data>' (more) or 'l<data>' (last); page through.
    let xml = "";
    let off = 0;
    for (let i = 0; i < 64; i++) {
      const reply = await this.sendCommand(`qXfer:features:read:target.xml:${off.toString(16)},3ff`);
      if (!reply) break;
      const kind = reply[0];
      xml += reply.slice(1);
      if (kind === "l") break;
      off += reply.length - 1;
    }
    return xml;
  }

  // ---- low-level RX parser ----

  _onData(chunk) {
    this.rxBuf += chunk.toString("binary");
    // Consume acks and complete packets as they arrive.
    let progressed = true;
    while (progressed) {
      progressed = false;
      // Leading ack/nack byte.
      if (this.rxBuf[0] === "+" || this.rxBuf[0] === "-") {
        const ack = this.rxBuf[0];
        this.rxBuf = this.rxBuf.slice(1);
        if (this._pendingAck) { const r = this._pendingAck; this._pendingAck = null; r(ack); }
        progressed = true;
        continue;
      }
      const m = this.rxBuf.match(/\$([^#]*)#[0-9a-fA-F]{2}/);
      if (m && m.index === 0) {
        const payload = decodePayload(m[1]);
        this.rxBuf = this.rxBuf.slice(m[0].length);
        this._send("+"); // ack every packet we receive
        this._handlePacket(payload);
        progressed = true;
      } else if (m && m.index > 0) {
        // Drop noise before a packet start (shouldn't happen on a clean stream).
        this.rxBuf = this.rxBuf.slice(m.index);
        progressed = true;
      }
    }
  }

  _handlePacket(payload) {
    // 'O…' is asynchronous console output from the target — buffer, don't treat
    // as a command response.
    if (payload[0] === "O" && payload.length > 1 && /^[0-9a-fA-F]*$/.test(payload.slice(1))) {
      this.outputBuf += Buffer.from(payload.slice(1), "hex").toString("utf8");
      if (this.outputBuf.length > 64 * 1024) this.outputBuf = this.outputBuf.slice(-64 * 1024);
      return;
    }
    if (this._pendingResponse) {
      const p = this._pendingResponse;
      this._pendingResponse = null;
      clearTimeout(p.timer);
      p.resolve(payload);
      return;
    }
    // Unsolicited packet with no command waiting: it's a stop reply (breakpoint
    // hit, signal) that ended a 'continue'. Update state and wake any waiter.
    if (/^[TSWX]/.test(payload)) {
      this._recordStop(payload);
      this.state = "stopped";
      if (this._pendingStop) {
        const p = this._pendingStop;
        this._pendingStop = null;
        clearTimeout(p.timer);
        p.resolve(payload);
      }
    }
  }

  _recordStop(payload) {
    if (payload && /^[TSWX]/.test(payload)) this.lastStop = payload;
  }

  _onClose() {
    this.state = "disconnected";
    if (this._pendingResponse) { this._pendingResponse.reject(new Error("connection closed")); this._pendingResponse = null; }
    if (this._pendingStop) { this._pendingStop.reject(new Error("connection closed")); this._pendingStop = null; }
  }

  _send(raw) {
    if (this.sock && !this.sock.destroyed) this.sock.write(raw);
  }

  _touch() {
    this.lastActivity = Date.now();
  }

  // ---- command pipeline (serialized) ----

  // Send a packet, wait for its '+' ack, then resolve with the response packet
  // payload. Serialized so packets never interleave.
  sendCommand(data, { timeout = CMD_TIMEOUT_MS } = {}) {
    const run = () =>
      new Promise((resolve, reject) => {
        if (!this.sock || this.sock.destroyed) return reject(new Error("not connected"));
        this._pendingAck = () => {}; // ack is informational; response is what we await
        const timer = setTimeout(() => {
          this._pendingResponse = null;
          reject(new Error(`command '${data.slice(0, 24)}' timed out`));
        }, timeout);
        this._pendingResponse = { resolve, reject, timer };
        this._send(frame(data));
      });
    // Chain to enforce one-in-flight; isolate failures so the chain survives.
    const result = this._chain.then(run, run);
    this._chain = result.catch(() => {});
    return result;
  }

  // Fire a command that produces no immediate response (the target starts
  // running and only replies later, asynchronously, with a stop event).
  _sendNoResponse(data) {
    return this._chain.then(() => {
      this._send(frame(data));
    });
  }

  // ---- public operations ----

  status() {
    return {
      state: this.state,
      host: this.host,
      instanceId: this.instanceId,
      lastStop: this.lastStop,
      pc: this.lastStop ? this._stopPc() : null,
      signal: this.lastStop ? this.lastStop.slice(1, 3) : null,
      registers: this.regs.length,
      output: this.outputBuf || undefined,
    };
  }

  // Pull PC out of a T-packet's reg list if present (T<sig>NN:val;…) by matching
  // the register index of "pc"; otherwise null.
  _stopPc() {
    const pcReg = this.regs.find((r) => r.name === "pc");
    if (!pcReg || !this.lastStop?.startsWith("T")) return null;
    const re = new RegExp(`(?:^|;)${pcReg.index.toString(16)}:([0-9a-fA-F]+);`);
    const mm = re.exec(this.lastStop);
    return mm ? "0x" + hexLEtoBigInt(mm[1]).toString(16) : null;
  }

  _requireStopped() {
    if (this.state === "running") throw new Error("target is running — interrupt it first");
    if (this.state === "disconnected") throw new Error("not attached");
  }

  async readRegisters() {
    this._requireStopped();
    const hex = await this.sendCommand("g");
    this._touch();
    if (hex.startsWith("E")) throw new Error(`read registers failed (${hex})`);
    const out = {};
    for (const r of this.regs) {
      const slice = hex.slice(r.offset * 2, (r.offset + r.bytes) * 2);
      if (slice.length < r.bytes * 2) break;
      out[r.name] = "0x" + hexLEtoBigInt(slice).toString(16);
    }
    return out;
  }

  async writeRegister(name, value) {
    this._requireStopped();
    const r = this.regs.find((x) => x.name === name);
    if (!r) throw new Error(`unknown register: ${name}`);
    const reply = await this.sendCommand(`P${r.index.toString(16)}=${bigIntToHexLE(value, r.bytes)}`);
    this._touch();
    if (reply !== "OK") throw new Error(`write register ${name} failed (${reply || "no reply"})`);
    return { name, value: "0x" + BigInt(value).toString(16) };
  }

  async readMemory(addr, length) {
    this._requireStopped();
    let base = BigInt(addr);
    let remaining = Number(length);
    let hex = "";
    while (remaining > 0) {
      const n = Math.min(remaining, MAX_MEM_CHUNK);
      const reply = await this.sendCommand(`m${base.toString(16)},${n.toString(16)}`);
      if (reply.startsWith("E") || reply.length === 0) {
        throw new Error(`read memory @0x${base.toString(16)} failed (${reply || "empty"})`);
      }
      hex += reply;
      base += BigInt(n);
      remaining -= n;
    }
    this._touch();
    return hex;
  }

  async writeMemory(addr, hexBytes) {
    this._requireStopped();
    const clean = hexBytes.replace(/\s+/g, "").toLowerCase();
    if (!/^[0-9a-f]*$/.test(clean) || clean.length % 2) throw new Error("bytes must be an even-length hex string");
    let base = BigInt(addr);
    for (let i = 0; i < clean.length; i += MAX_MEM_CHUNK * 2) {
      const piece = clean.slice(i, i + MAX_MEM_CHUNK * 2);
      const n = piece.length / 2;
      const reply = await this.sendCommand(`M${base.toString(16)},${n.toString(16)}:${piece}`);
      if (reply !== "OK") throw new Error(`write memory @0x${base.toString(16)} failed (${reply || "no reply"})`);
      base += BigInt(n);
    }
    this._touch();
    return { address: "0x" + BigInt(addr).toString(16), bytes: clean.length / 2 };
  }

  async setBreakpoint(addr, hardware) {
    this._requireStopped();
    const type = hardware ? "Z1" : "Z0";
    const reply = await this.sendCommand(`${type},${toHexAddr(addr)},4`);
    this._touch();
    if (reply !== "OK") throw new Error(`set ${hardware ? "hw" : "sw"} breakpoint failed (${reply || "unsupported"})`);
    return { address: "0x" + toHexAddr(addr), type: hardware ? "hardware" : "software" };
  }

  async removeBreakpoint(addr, hardware) {
    this._requireStopped();
    const type = hardware ? "z1" : "z0";
    const reply = await this.sendCommand(`${type},${toHexAddr(addr)},4`);
    this._touch();
    if (reply !== "OK") throw new Error(`remove breakpoint failed (${reply || "no reply"})`);
    return { address: "0x" + toHexAddr(addr), removed: true };
  }

  // Resume execution. Returns immediately; the device runs (and is frozen no
  // more) until it hits a breakpoint/signal or is interrupted.
  async cont() {
    this._requireStopped();
    this.state = "running";
    await this._sendNoResponse("vCont;c");
    this._touch();
    return { state: "running" };
  }

  // Single-step one instruction; the stop reply is the command response.
  async step() {
    this._requireStopped();
    const reply = await this.sendCommand("vCont;s", { timeout: 15000 });
    this._recordStop(reply);
    this.state = "stopped";
    this._touch();
    return this.status();
  }

  // Interrupt a running target with a raw 0x03 byte and await the stop reply.
  async interrupt() {
    if (this.state !== "running") return this.status();
    const stop = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this._pendingStop = null; reject(new Error("interrupt timed out")); }, CMD_TIMEOUT_MS);
      this._pendingStop = { resolve, reject, timer };
      this._send("\x03");
    });
    this._recordStop(stop);
    this.state = "stopped";
    this._touch();
    return this.status();
  }

  // Run a "monitor" command (GDB qRcmd) — Corellium's hypervisor-side debug
  // surface (info, sr, pt, v2p/p2v, bt, slide/unslide, patch, …). Output streams
  // back as O-packets (buffered into outputBuf) terminated by OK; some replies
  // carry the text hex-encoded directly. Run "help" to list available commands.
  async monitor(command) {
    if (this.state === "disconnected") throw new Error("not attached");
    this.outputBuf = "";
    const reply = await this.sendCommand(
      "qRcmd," + Buffer.from(command, "utf8").toString("hex"),
      { timeout: 15000 }
    );
    this._touch();
    if (reply === "") throw new Error("monitor command not supported by this stub");
    if (/^E/.test(reply)) throw new Error(`monitor error (${reply})`);
    let text = this.outputBuf;
    if (!text && reply !== "OK" && /^[0-9a-fA-F]+$/.test(reply) && reply.length % 2 === 0) {
      text = Buffer.from(reply, "hex").toString("utf8");
    }
    return text.replace(/\s+$/, "") || "(no output)";
  }

  // Resume the device and drop the debug connection. Best-effort: we always
  // close the socket so a half-broken session can never wedge the device.
  async detach() {
    try {
      if (this.sock && !this.sock.destroyed) {
        // 'D' detaches AND resumes the target on this stub.
        await this.sendCommand("D", { timeout: 3000 }).catch(() => {});
      }
    } finally {
      this.destroy();
    }
    log.info(`detached ${this.instanceId}`);
    return { detached: true };
  }

  destroy() {
    if (this._idleTimer) clearInterval(this._idleTimer);
    this._idleTimer = null;
    this.state = "disconnected";
    if (this.sock) { try { this.sock.destroy(); } catch {} this.sock = null; }
  }
}

// ---- manager: one session per device, with safety watchdogs ----------------

class SessionManager {
  constructor() {
    this.sessions = new Map(); // instanceId -> GdbSession
    this._exitHooked = false;
  }

  has(instanceId) {
    const s = this.sessions.get(instanceId);
    return !!s && s.state !== "disconnected";
  }

  get(instanceId) {
    const s = this.sessions.get(instanceId);
    if (!s || s.state === "disconnected") throw new Error("not attached to the kernel debugger — call kdebug_attach first");
    return s;
  }

  async attach(host, { instanceId, identity }) {
    const existing = this.sessions.get(instanceId);
    if (existing && existing.state !== "disconnected") return existing;
    this._hookProcessExit();
    const session = new GdbSession(host, { instanceId, identity });
    await session.connect();
    // Idle watchdog: a forgotten halted session freezes the device, so auto
    // resume+detach once it goes quiet.
    session._idleTimer = setInterval(() => {
      if (Date.now() - session.lastActivity > IDLE_TIMEOUT_MS) {
        log.warn(`idle timeout — auto-detaching ${instanceId}`);
        this.detach(instanceId).catch(() => {});
      }
    }, 30000);
    session.lastActivity = Date.now();
    this.sessions.set(instanceId, session);
    return session;
  }

  async detach(instanceId) {
    const s = this.sessions.get(instanceId);
    this.sessions.delete(instanceId);
    if (s) await s.detach();
    return { detached: !!s };
  }

  // Resume+detach every live session — call on process shutdown so a buddy
  // restart never leaves a device frozen at the kernel debugger.
  async shutdownAll() {
    const all = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.allSettled(all.map((s) => s.detach()));
  }

  _hookProcessExit() {
    if (this._exitHooked) return;
    this._exitHooked = true;
    const cleanup = async () => { try { await this.shutdownAll(); } catch {} };
    process.on("SIGTERM", () => { cleanup().finally(() => process.exit(0)); });
    process.on("SIGINT", () => { cleanup().finally(() => process.exit(0)); });
  }
}

export const gdb = new SessionManager();

// Pull the device's service IP out of the instance object. The public API has
// historically nested this differently across versions, so check the known
// spots and fail loudly with what we actually saw.
export function resolveServiceIp(instance) {
  const candidates = [
    instance?.serviceIp,
    instance?.net?.serviceIp,
    instance?.netInfo?.serviceIp,
    instance?.services?.ip,
    instance?.serviceIP,
  ];
  const ip = candidates.find((v) => typeof v === "string" && v.length);
  if (!ip) {
    const keys = instance && typeof instance === "object" ? Object.keys(instance).join(", ") : typeof instance;
    throw new Error(`could not find serviceIp on instance (top-level keys: ${keys})`);
  }
  return ip;
}
