#!/usr/bin/env node
// disarm MCP server for buddy — exposes J's `disarm` ARM64 disassembler as MCP
// tools over newline-delimited JSON-RPC (stdio transport).
//
// Buddy already reads files off a VM (Corellium agent API); this server lets it
// *understand* those binaries: decode instructions, inspect Mach-O/ELF/PE
// structure, disassemble ranges, hunt ROP gadgets, resolve symbols/xrefs, and
// read code signatures + entitlements. Zero external dependencies (Node 22 via
// the `crlm-node` wrapper on the appliance; system node is v12).
//
// Design constraints (from buddy's MCP host, lib/mcp.mjs):
//   - tools/call must answer within ~30s (REQUEST_TIMEOUT_MS). We cap our own
//     subprocess timeout below that so we can return a clean error first.
//   - host truncates tool output at ~16k chars (MAX_RESULT). We cap a bit under
//     that and emit our own, more actionable truncation notice.
// So: quick mode (-q) is the default (≈30× faster, skips register following),
// every file op is range/region-bounded, and output is line/byte capped.
//
// Config (env):
//   DISARM_BIN          explicit path to a disarm binary (else auto-detected)
//   DISARM_DIR          dir to find a disarm.<variant> binary in
//   DISARM_WORK_DIRS    ':'-separated roots files must live under (sandbox)
//                       default: /var/lib/corellium-buddy/disarm-work:/tmp
//   DISARM_TIMEOUT_MS   per-call subprocess timeout (default 28000)
//   DISARM_MAX_BYTES    output byte cap (default 14000)
//   DISARM_MAX_LINES    output line cap (default 1200)
//   DISARM_ALLOW_PATCH  set to 1/true to enable the destructive `patch` tool

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { realpath, realpathSync } from "node:fs";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const execFileP = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PROTOCOL_VERSION = "2025-06-18";
const TIMEOUT_MS = int(process.env.DISARM_TIMEOUT_MS, 28000);
const MAX_BYTES = int(process.env.DISARM_MAX_BYTES, 14000);
const MAX_LINES = int(process.env.DISARM_MAX_LINES, 1200);
const ALLOW_PATCH = /^(1|true|yes)$/i.test(process.env.DISARM_ALLOW_PATCH || "");

// Sandbox roots, resolved through symlinks (e.g. /tmp -> /private/tmp on macOS)
// so realpath comparisons of target files match.
const WORK_DIRS = (process.env.DISARM_WORK_DIRS || "/var/lib/corellium-buddy/disarm-work:/tmp")
  .split(":")
  .filter(Boolean)
  .map((r) => {
    try {
      return realpathSync(r);
    } catch {
      return path.resolve(r);
    }
  });

function int(v, dflt) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : dflt;
}

class ToolError extends Error {}

// ---- disarm binary resolution ----------------------------------------------

const VARIANTS = {
  "linux-arm64": "disarm.linux.aarch64",
  "linux-x64": "disarm.ELF64",
  "darwin-arm64": "disarm.AAPLSi",
  "darwin-x64": "disarm.x86",
};

let _bin = null;
function disarmBin() {
  if (_bin) return _bin;
  const variant = VARIANTS[`${process.platform}-${process.arch}`];
  const candidates = [
    process.env.DISARM_BIN,
    process.env.DISARM_DIR && variant && path.join(process.env.DISARM_DIR, variant),
    path.join(__dirname, "disarm-bin"), // deployed: single bundled binary
    path.join(__dirname, "disarm", "disarm"), // repo dev: universal Mach-O
    variant && path.join(__dirname, "disarm", "binaries", variant), // repo layout
    variant && path.join(__dirname, "binaries", variant),
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      fs.accessSync(c, fs.constants.X_OK);
      _bin = c;
      return _bin;
    } catch {
      /* try next */
    }
  }
  throw new ToolError(
    `disarm binary not found (platform ${process.platform}/${process.arch}). ` +
      `Set DISARM_BIN to its path. Tried: ${candidates.join(", ")}`
  );
}

// ---- helpers ----------------------------------------------------------------

// Resolve a user-supplied path and require it live under an allowed work dir.
// mustExist=false resolves the parent (for output files not yet created).
function resolveInside(p, mustExist = true) {
  return new Promise((resolve, reject) => {
    if (typeof p !== "string" || !p || p.includes("\0")) {
      return reject(new ToolError("invalid path"));
    }
    const abs = path.resolve(p);
    const finish = (resolved) => {
      const ok = WORK_DIRS.some((root) => resolved === root || resolved.startsWith(root + path.sep));
      if (!ok) {
        return reject(
          new ToolError(`path is outside the allowed work dirs (${WORK_DIRS.join(", ")}): ${resolved}`)
        );
      }
      resolve(resolved);
    };
    if (mustExist) {
      realpath(abs, (err, real) => (err ? reject(new ToolError(`no such file: ${abs}`)) : finish(real)));
    } else {
      realpath(path.dirname(abs), (err, parent) =>
        err ? reject(new ToolError(`no such directory: ${path.dirname(abs)}`)) : finish(path.join(parent, path.basename(abs)))
      );
    }
  });
}

async function runDisarm(args, { timeout = TIMEOUT_MS, env = {} } = {}) {
  const bin = disarmBin();
  try {
    const { stdout, stderr } = await execFileP(bin, args, {
      timeout,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, ...env },
    });
    return { stdout: stdout || "", stderr: stderr || "" };
  } catch (e) {
    if (e.killed) {
      throw new ToolError(
        `disarm exceeded the ${timeout}ms interactive limit — narrow the offset/address range, ` +
          `use a single region, or pre-analyze large binaries on the appliance CLI.`
      );
    }
    // disarm often exits non-zero yet still prints useful output; surface it.
    return { stdout: e.stdout || "", stderr: e.stderr || "" };
  }
}

// Drop disarm's benign "Unable to dump <region>???" status line that it prints
// to stdout after a bounded dump — pure noise in tool output.
function dropNoise(text) {
  return (text || "")
    .split("\n")
    .filter((l) => !/^Unable to dump /.test(l))
    .join("\n");
}

function cap(text) {
  text = (text || "").replace(/\s+$/, "");
  let truncated = false;
  const lines = text.split("\n");
  if (lines.length > MAX_LINES) {
    text = lines.slice(0, MAX_LINES).join("\n");
    truncated = true;
  }
  if (text.length > MAX_BYTES) {
    text = text.slice(0, MAX_BYTES);
    truncated = true;
  }
  if (truncated) {
    text += `\n\n…[truncated at ${MAX_LINES} lines / ${MAX_BYTES} bytes — narrow the range/region or paginate]`;
  }
  return text || "(no output)";
}

const RANGE = /^0x[0-9a-fA-F]+(-0x[0-9a-fA-F]+)?$/;
const REGION = /^[A-Za-z0-9_.|, ]+$/;
const TARGET = /^(0x[0-9a-fA-F]+|[A-Za-z_][A-Za-z0-9_.$:]*)$/;
const MNEMONIC = /^[A-Za-z][A-Za-z0-9.]*$/;

function reqStr(args, key) {
  const v = args && args[key];
  if (typeof v !== "string" || !v.trim()) throw new ToolError(`'${key}' is required`);
  return v.trim();
}

// ---- tool catalog -----------------------------------------------------------
// Each tool: { name, description, inputSchema, run(args) -> string }.

const pathProp = { path: { type: "string", description: "Path to a Mach-O/ELF/PE binary inside an allowed work dir." } };

const TOOLS = [
  {
    name: "decode_instruction",
    description:
      "Decode one or more ARM64 opcode words to assembly — no file needed. Accepts a hex word " +
      "(e.g. '0xd2800000') or objdump-style space-separated bytes (e.g. '00 00 80 d2'). With " +
      "verbose=true also shows decimal/binary/float/ASCII views and flags feature instructions " +
      "(PAC, MTE, HBC, …).",
    inputSchema: {
      type: "object",
      properties: {
        instruction: { type: "string", description: "Hex opcode word '0x...' or space-separated bytes." },
        verbose: { type: "boolean", description: "Show alternate representations and feature tags." },
      },
      required: ["instruction"],
    },
    async run(args) {
      const raw = reqStr(args, "instruction");
      const tokens = raw.split(/\s+/);
      for (const t of tokens) {
        if (!/^(0x)?[0-9a-fA-F]{1,8}$/.test(t)) throw new ToolError(`not a hex opcode value: '${t}'`);
      }
      const { stdout } = await runDisarm(args.verbose ? ["-v", ...tokens] : tokens, { timeout: 10000 });
      return cap(stdout);
    },
  },
  {
    name: "file_info",
    description:
      "Summarize a binary: type, format (Mach-O/ELF/PE), target OS, arch, text/data/string regions, " +
      "entry point, UUID/BuildID, linker. format_specific=true uses the richer format-specific view (-I).",
    inputSchema: {
      type: "object",
      properties: { ...pathProp, format_specific: { type: "boolean" } },
      required: ["path"],
    },
    async run(args) {
      const p = await resolveInside(reqStr(args, "path"));
      const { stdout, stderr } = await runDisarm([args.format_specific ? "-I" : "-i", p]);
      return cap(stdout || stderr);
    },
  },
  {
    name: "list_regions",
    description:
      "List the binary's regions (Mach-O segments/sections, ELF sections, PE sections) with file " +
      "offsets, virtual addresses, and sizes. Use these names/ranges with `disassemble` and `extract`. " +
      "format_specific=true uses the format-specific listing (-L).",
    inputSchema: {
      type: "object",
      properties: { ...pathProp, format_specific: { type: "boolean" } },
      required: ["path"],
    },
    async run(args) {
      const p = await resolveInside(reqStr(args, "path"));
      const { stdout, stderr } = await runDisarm([args.format_specific ? "-L" : "-l", p]);
      return cap(stdout || stderr);
    },
  },
  {
    name: "list_symbols",
    description:
      "List symbols (nm-style: address, type, name) from the symbol table. Supports a substring " +
      "filter and offset/limit pagination since tables can be large.",
    inputSchema: {
      type: "object",
      properties: {
        ...pathProp,
        filter: { type: "string", description: "Only show lines containing this substring." },
        offset: { type: "integer", description: "Skip this many matching lines (default 0)." },
        limit: { type: "integer", description: "Max lines to return (default 500, max 5000)." },
      },
      required: ["path"],
    },
    async run(args) {
      const p = await resolveInside(reqStr(args, "path"));
      const { stdout } = await runDisarm(["-S", p]);
      let lines = stdout.split("\n").filter((l) => l.trim());
      if (args.filter) lines = lines.filter((l) => l.includes(String(args.filter)));
      const total = lines.length;
      const off = Math.max(0, int(args.offset, 0));
      const lim = Math.min(Math.max(1, int(args.limit, 500)), 5000);
      const page = lines.slice(off, off + lim);
      const head = `# ${total} symbol line(s)${args.filter ? ` matching "${args.filter}"` : ""}` +
        ` — showing ${off}…${off + page.length}`;
      return cap([head, ...page].join("\n"));
    },
  },
  {
    name: "disassemble",
    description:
      "Disassemble a BOUNDED slice of a binary to ARM64. Specify exactly one of: offset_range " +
      "('0x1800-0x1820' file offsets), address_range ('0x401800-0x401810' virtual addresses), or " +
      "region (a name from list_regions, e.g. '__TEXT' or '.text'). Quick mode by default; set " +
      "follow_registers=true for slower symbolic execution that resolves register values & call " +
      "targets. show_opcodes adds raw bytes; suppress_nops hides padding; objdump_format emits " +
      "objdump-compatible opcode bytes.",
    inputSchema: {
      type: "object",
      properties: {
        ...pathProp,
        offset_range: { type: "string", description: "File offset or range, '0x..' or '0x..-0x..'." },
        address_range: { type: "string", description: "Virtual address or range, '0x..' or '0x..-0x..'." },
        region: { type: "string", description: "Region name from list_regions." },
        follow_registers: { type: "boolean", description: "Symbolic execution (slower; resolves values/targets)." },
        show_opcodes: { type: "boolean", description: "Include raw opcode bytes." },
        suppress_nops: {
          type: "string",
          enum: ["none", "nops", "nops_and_zeros"],
          description: "Hide NOP padding ('nops') and optionally DCD 0x0 ('nops_and_zeros').",
        },
        objdump_format: { type: "boolean", description: "Emit opcodes objdump-style (sets OBJDUMP=1)." },
      },
      required: ["path"],
    },
    async run(args) {
      const p = await resolveInside(reqStr(args, "path"));
      const sel = [
        ["offset_range", "-o", RANGE],
        ["address_range", "-a", RANGE],
        ["region", "-r", REGION],
      ].filter(([k]) => args[k] != null && String(args[k]).trim() !== "");
      if (sel.length !== 1) {
        throw new ToolError("specify exactly one of: offset_range, address_range, region");
      }
      const [key, flag, re] = sel[0];
      const val = String(args[key]).trim();
      if (!re.test(val)) throw new ToolError(`invalid ${key}: '${val}'`);

      const cmd = [flag, val];
      if (!args.follow_registers) cmd.push("-q");
      if (args.show_opcodes) cmd.push("-opcodes");
      if (args.suppress_nops === "nops") cmd.push("-n");
      else if (args.suppress_nops === "nops_and_zeros") cmd.push("-nn");
      cmd.push(p);

      const env = {};
      if (args.objdump_format) env.OBJDUMP = "1";
      const { stdout, stderr } = await runDisarm(cmd, { env });
      return cap(dropNoise(stdout || stderr));
    },
  },
  {
    name: "find_gadgets",
    description:
      "Find ROP/JOP gadgets: sequences matching the given mnemonics (no operands), e.g. " +
      "['ADRP','ADD','RET'] or ['BLR'] or ['LDP','RET']. Returns matching addresses with the " +
      "disassembled gadget. Useful for exploit research on the device's own binaries.",
    inputSchema: {
      type: "object",
      properties: {
        ...pathProp,
        mnemonics: {
          oneOf: [{ type: "array", items: { type: "string" } }, { type: "string" }],
          description: "Mnemonic sequence as an array or comma-separated string.",
        },
        limit: { type: "integer", description: "Max gadgets to return (default 500)." },
      },
      required: ["path", "mnemonics"],
    },
    async run(args) {
      const p = await resolveInside(reqStr(args, "path"));
      let mn = Array.isArray(args.mnemonics) ? args.mnemonics.join(",") : String(args.mnemonics || "");
      mn = mn.trim();
      if (!mn) throw new ToolError("'mnemonics' is required (e.g. ['ADRP','ADD','RET'])");
      const parts = mn.split(",").map((m) => m.trim());
      for (const m of parts) {
        if (!MNEMONIC.test(m)) throw new ToolError(`invalid mnemonic: '${m}'`);
      }
      if (parts.length < 2) {
        throw new ToolError(
          "find_gadgets needs a sequence of at least two mnemonics (disarm requires a " +
            "comma-delimited list, e.g. ['ADRP','ADD','RET'] or ['LDP','RET'])"
        );
      }
      const { stdout, stderr } = await runDisarm(["-g", mn, p]);
      let lines = dropNoise(stdout).split("\n").filter((l) => l.trim());
      if (!lines.length && stderr.trim()) return cap(stderr.trim());
      const lim = Math.min(Math.max(1, int(args.limit, 500)), 5000);
      const shown = lines.slice(0, lim);
      const head = `# ${lines.length} gadget line(s) for [${mn}]${lines.length > lim ? ` — showing ${lim}` : ""}`;
      return cap([head, ...shown].join("\n"));
    },
  },
  {
    name: "find",
    description:
      "Find a string or byte pattern in a binary and report its file offset and containing region. " +
      "query is a literal string, or a hex byte pattern as '0x...'.",
    inputSchema: {
      type: "object",
      properties: { ...pathProp, query: { type: "string", description: "Literal string or '0x..' byte pattern." } },
      required: ["path", "query"],
    },
    async run(args) {
      const p = await resolveInside(reqStr(args, "path"));
      const q = reqStr(args, "query");
      const { stdout, stderr } = await runDisarm(["-f", q, p]);
      return cap(stdout || stderr || "(not found)");
    },
  },
  {
    name: "xrefs",
    description:
      "Show cross-references (callers/accessors) of a symbol or address. target is a symbol name or " +
      "'0x...' address. Needs register following, so this is slower — large binaries may exceed the " +
      "interactive limit (analyze them on the CLI first, or set follow_registers=false for a quick, " +
      "less complete pass).",
    inputSchema: {
      type: "object",
      properties: {
        ...pathProp,
        target: { type: "string", description: "Symbol name or '0x...' address." },
        follow_registers: { type: "boolean", description: "Default true; false is faster but misses register-based refs." },
      },
      required: ["path", "target"],
    },
    async run(args) {
      const p = await resolveInside(reqStr(args, "path"));
      const t = reqStr(args, "target");
      if (!TARGET.test(t)) throw new ToolError(`invalid target: '${t}'`);
      const cmd = ["--refs", t];
      if (args.follow_registers === false) cmd.push("-q");
      cmd.push(p);
      const { stdout, stderr } = await runDisarm(cmd);
      return cap([stdout, stderr].filter(Boolean).join("\n").trim() || "(no references found)");
    },
  },
  {
    name: "code_signature",
    description:
      "Show a Mach-O code signature: Code Directory, flags, CDHash, identifier, team, certificate " +
      "chain / Developer ID, launch constraints. Mach-O only.",
    inputSchema: { type: "object", properties: { ...pathProp }, required: ["path"] },
    async run(args) {
      const p = await resolveInside(reqStr(args, "path"));
      const { stdout, stderr } = await runDisarm(["--signature", p]);
      return cap((stdout || stderr).trim() || "(no code signature / not a Mach-O)");
    },
  },
  {
    name: "entitlements",
    description:
      "Dump a Mach-O binary's entitlements (the 'entitlements' region) as text. Mach-O only.",
    inputSchema: { type: "object", properties: { ...pathProp }, required: ["path"] },
    async run(args) {
      const p = await resolveInside(reqStr(args, "path"));
      const { stdout, stderr } = await runDisarm(["-r", "entitlements", p]);
      return cap((stdout || stderr).trim() || "(no entitlements / not a Mach-O)");
    },
  },
  {
    name: "extract",
    description:
      "Extract a named region's bytes to a file next to the source (named '<source>.<region>'), " +
      "staying inside the work dir. Use a region name from list_regions (e.g. '__TEXT', '.rodata'). " +
      "Returns the path written.",
    inputSchema: {
      type: "object",
      properties: { ...pathProp, region: { type: "string", description: "Region name from list_regions." } },
      required: ["path", "region"],
    },
    async run(args) {
      const p = await resolveInside(reqStr(args, "path"));
      const region = reqStr(args, "region");
      if (!REGION.test(region)) throw new ToolError(`invalid region: '${region}'`);
      const { stdout, stderr } = await runDisarm(["-e", region, p]);
      return cap((stdout || stderr).trim() || "(nothing extracted — check the region name with list_regions)");
    },
  },
  {
    name: "analyze",
    description:
      "Create a companion analysis file for a binary (disarm --analyze) so later disassembly/xref " +
      "calls are much faster. One-time cost; will not overwrite an existing companion file. Large " +
      "binaries (full kernelcaches) may exceed the interactive limit — run on the appliance CLI for those.",
    inputSchema: { type: "object", properties: { ...pathProp }, required: ["path"] },
    async run(args) {
      const p = await resolveInside(reqStr(args, "path"));
      const { stdout, stderr } = await runDisarm(["--analyze", p]);
      return cap([stdout, stderr].filter(Boolean).join("\n").trim() || "(analysis complete)");
    },
  },
];

if (ALLOW_PATCH) {
  TOOLS.push({
    name: "patch",
    description:
      "DESTRUCTIVE: patch raw bytes into a binary in place at a file offset (disarm -P@<off>=<bytes>). " +
      "Enabled because DISARM_ALLOW_PATCH is set. offset is '0x...'; bytes is a contiguous hex string " +
      "(e.g. 'd503201f'). Make a copy first.",
    inputSchema: {
      type: "object",
      properties: {
        ...pathProp,
        offset: { type: "string", description: "File offset, '0x...'." },
        bytes: { type: "string", description: "Replacement bytes as a contiguous hex string." },
      },
      required: ["path", "offset", "bytes"],
    },
    async run(args) {
      const p = await resolveInside(reqStr(args, "path"));
      const offset = reqStr(args, "offset");
      const bytes = reqStr(args, "bytes").replace(/^0x/i, "");
      if (!/^0x[0-9a-fA-F]+$/.test(offset)) throw new ToolError(`invalid offset: '${offset}'`);
      if (!/^[0-9a-fA-F]+$/.test(bytes) || bytes.length % 2) throw new ToolError(`invalid bytes: '${bytes}'`);
      const { stdout, stderr } = await runDisarm([`-P@${offset}=${bytes}`, p]);
      return cap([`patched ${p} @${offset} = ${bytes}`, stdout, stderr].filter(Boolean).join("\n").trim());
    },
  });
}

const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

// ---- JSON-RPC over stdio ----------------------------------------------------

let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    handle(msg);
  }
});

function send(o) {
  process.stdout.write(JSON.stringify(o) + "\n");
}

async function handle({ id, method, params }) {
  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "disarm", version: "1.0" },
      },
    });
  } else if (method === "notifications/initialized") {
    // notification: no reply
  } else if (method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
      },
    });
  } else if (method === "tools/call") {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    const tool = TOOL_BY_NAME.get(name);
    if (!tool) {
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `unknown tool: ${name}` } });
      return;
    }
    try {
      const text = await tool.run(args);
      send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
    } catch (e) {
      const msg = e instanceof ToolError ? e.message : `disarm error: ${e.message}`;
      send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: msg }], isError: true } });
    }
  } else if (id !== undefined) {
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } });
  }
}
