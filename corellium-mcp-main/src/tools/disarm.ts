import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
	cap,
	dropNoise,
	int,
	MNEMONIC,
	RANGE,
	REGION,
	runDisarmOnDevice,
	TARGET,
	ToolError,
} from "../disarm/run";
import { getAuthFromExtra } from "../utils/getClientFromExtra";

// On-device `disarm` (J's ARM64 disassembler) exposed as MCP tools. The
// appliance is glibc 2.31 (the Linux disarm build won't load there), so disarm
// runs INSIDE the VM — buddy auto-provisions the right-arch build (Android
// bionic / iOS Mach-O) on first use. Every tool takes `instanceId`; `path`
// refers to a binary ON THE DEVICE (e.g. /system/lib64/libc.so, an app binary).
//
// Ported from disarm-mcp-server.mjs: same quick-mode default, output caps, and
// validation. All args are shell-escaped before reaching the device shell.

const ALLOW_PATCH = /^(1|true|yes)$/i.test(
	process.env.DISARM_ALLOW_PATCH || "",
);

function text(s: string) {
	return { content: [{ type: "text" as const, text: s }] };
}

const PROVISION_NOTE =
	"Disarm is auto-provisioned into the VM on first use (Android → /data/local/tmp, " +
	"iOS → /tmp). The device must be powered ON with the agent ready (jailbroken iOS or Android).";

// Shared wrapper: pull auth, run the handler, and turn ToolError / failures into
// readable tool text rather than throwing.
function tool<A extends z.ZodRawShape>(
	server: McpServer,
	name: string,
	meta: { title: string; description: string; inputSchema: A },
	run: (
		args: z.objectOutputType<A, z.ZodTypeAny>,
		ctx: { apiKey: string; apiHost: string; instanceId: string },
	) => Promise<string>,
) {
	const handler = async (args: any, extra: any) => {
		try {
			const { apiKey, apiHost } = getAuthFromExtra(extra);
			const out = await run(args, {
				apiKey,
				apiHost,
				instanceId: args.instanceId,
			});
			return text(out);
		} catch (e: any) {
			const msg =
				e instanceof ToolError
					? e.message
					: `disarm error: ${e?.message || String(e)}`;
			return text(msg);
		}
	};
	server.registerTool(name, meta as any, handler as any);
}

const instanceId = z
	.string()
	.describe("The instance ID of the device to run disarm on.");
const pathArg = z
	.string()
	.describe(
		"Path to a Mach-O/ELF/PE binary ON THE DEVICE (e.g. /system/lib64/libc.so).",
	);

export function registerDisarmTools(server: McpServer) {
	// ---- decode_instruction (no file) ----------------------------------------
	tool(
		server,
		"disarm-decode-instruction",
		{
			title: "Disarm: Decode Instruction",
			description:
				"Decode one or more ARM64 opcode words to assembly — no file needed. Accepts a hex word " +
				"(e.g. '0xd2800000') or objdump-style space-separated bytes (e.g. '00 00 80 d2'). With " +
				"verbose=true also shows decimal/binary/float/ASCII views and flags feature instructions " +
				"(PAC, MTE, HBC, …). " +
				PROVISION_NOTE,
			inputSchema: {
				instanceId,
				instruction: z
					.string()
					.describe("Hex opcode word '0x...' or space-separated bytes."),
				verbose: z
					.boolean()
					.optional()
					.describe("Show alternate representations and feature tags."),
			},
		},
		async (args, ctx) => {
			const raw = String(args.instruction || "").trim();
			if (!raw) throw new ToolError("'instruction' is required");
			const tokens = raw.split(/\s+/);
			for (const t of tokens) {
				if (!/^(0x)?[0-9a-fA-F]{1,8}$/.test(t))
					throw new ToolError(`not a hex opcode value: '${t}'`);
			}
			const argv = args.verbose ? ["-v", ...tokens] : tokens;
			return cap(
				await runDisarmOnDevice(ctx.apiKey, ctx.apiHost, ctx.instanceId, argv),
			);
		},
	);

	// ---- file_info -----------------------------------------------------------
	tool(
		server,
		"disarm-file-info",
		{
			title: "Disarm: File Info",
			description:
				"Summarize a binary: type, format (Mach-O/ELF/PE), target OS, arch, text/data/string regions, " +
				"entry point, UUID/BuildID, linker. format_specific=true uses the richer format-specific view (-I). " +
				PROVISION_NOTE,
			inputSchema: {
				instanceId,
				path: pathArg,
				format_specific: z.boolean().optional(),
			},
		},
		async (args, ctx) => {
			const p = String(args.path || "").trim();
			if (!p) throw new ToolError("'path' is required");
			return cap(
				await runDisarmOnDevice(ctx.apiKey, ctx.apiHost, ctx.instanceId, [
					args.format_specific ? "-I" : "-i",
					p,
				]),
			);
		},
	);

	// ---- list_regions --------------------------------------------------------
	tool(
		server,
		"disarm-list-regions",
		{
			title: "Disarm: List Regions",
			description:
				"List the binary's regions (Mach-O segments/sections, ELF sections, PE sections) with file " +
				"offsets, virtual addresses, and sizes. Use these names/ranges with disarm-disassemble and " +
				"disarm-extract. format_specific=true uses the format-specific listing (-L). " +
				PROVISION_NOTE,
			inputSchema: {
				instanceId,
				path: pathArg,
				format_specific: z.boolean().optional(),
			},
		},
		async (args, ctx) => {
			const p = String(args.path || "").trim();
			if (!p) throw new ToolError("'path' is required");
			return cap(
				await runDisarmOnDevice(ctx.apiKey, ctx.apiHost, ctx.instanceId, [
					args.format_specific ? "-L" : "-l",
					p,
				]),
			);
		},
	);

	// ---- list_symbols --------------------------------------------------------
	tool(
		server,
		"disarm-list-symbols",
		{
			title: "Disarm: List Symbols",
			description:
				"List symbols (nm-style: address, type, name) from the symbol table. Supports a substring " +
				"filter and offset/limit pagination since tables can be large. " +
				PROVISION_NOTE,
			inputSchema: {
				instanceId,
				path: pathArg,
				filter: z
					.string()
					.optional()
					.describe("Only show lines containing this substring."),
				offset: z
					.number()
					.int()
					.optional()
					.describe("Skip this many matching lines (default 0)."),
				limit: z
					.number()
					.int()
					.optional()
					.describe("Max lines to return (default 500, max 5000)."),
			},
		},
		async (args, ctx) => {
			const p = String(args.path || "").trim();
			if (!p) throw new ToolError("'path' is required");
			const stdout = await runDisarmOnDevice(
				ctx.apiKey,
				ctx.apiHost,
				ctx.instanceId,
				["-S", p],
			);
			let lines = stdout.split("\n").filter((l) => l.trim());
			if (args.filter)
				lines = lines.filter((l) => l.includes(String(args.filter)));
			const total = lines.length;
			const off = Math.max(0, int(args.offset, 0));
			const lim = Math.min(Math.max(1, int(args.limit, 500)), 5000);
			const page = lines.slice(off, off + lim);
			const head =
				`# ${total} symbol line(s)${args.filter ? ` matching "${args.filter}"` : ""}` +
				` — showing ${off}…${off + page.length}`;
			return cap([head, ...page].join("\n"));
		},
	);

	// ---- disassemble ---------------------------------------------------------
	tool(
		server,
		"disarm-disassemble",
		{
			title: "Disarm: Disassemble",
			description:
				"Disassemble a BOUNDED slice of a binary to ARM64. Specify exactly one of: offset_range " +
				"('0x1800-0x1820' file offsets), address_range ('0x401800-0x401810' virtual addresses), or " +
				"region (a name from disarm-list-regions, e.g. '__TEXT' or '.text'). Quick mode by default; set " +
				"follow_registers=true for slower symbolic execution that resolves register values & call " +
				"targets. show_opcodes adds raw bytes; suppress_nops hides padding; objdump_format emits " +
				"objdump-compatible opcode bytes. " +
				PROVISION_NOTE,
			inputSchema: {
				instanceId,
				path: pathArg,
				offset_range: z
					.string()
					.optional()
					.describe("File offset or range, '0x..' or '0x..-0x..'."),
				address_range: z
					.string()
					.optional()
					.describe("Virtual address or range, '0x..' or '0x..-0x..'."),
				region: z
					.string()
					.optional()
					.describe("Region name from disarm-list-regions."),
				follow_registers: z
					.boolean()
					.optional()
					.describe("Symbolic execution (slower; resolves values/targets)."),
				show_opcodes: z
					.boolean()
					.optional()
					.describe("Include raw opcode bytes."),
				suppress_nops: z
					.enum(["none", "nops", "nops_and_zeros"])
					.optional()
					.describe(
						"Hide NOP padding ('nops') and optionally DCD 0x0 ('nops_and_zeros').",
					),
				objdump_format: z
					.boolean()
					.optional()
					.describe("Emit opcodes objdump-style (sets OBJDUMP=1)."),
			},
		},
		async (args, ctx) => {
			const p = String(args.path || "").trim();
			if (!p) throw new ToolError("'path' is required");
			const candidates: Array<[string, string, RegExp]> = [
				["offset_range", "-o", RANGE],
				["address_range", "-a", RANGE],
				["region", "-r", REGION],
			];
			const sel = candidates.filter(
				([k]) =>
					(args as any)[k] != null && String((args as any)[k]).trim() !== "",
			);
			if (sel.length !== 1) {
				throw new ToolError(
					"specify exactly one of: offset_range, address_range, region",
				);
			}
			const [key, flag, re] = sel[0];
			const val = String((args as any)[key]).trim();
			if (!re.test(val)) throw new ToolError(`invalid ${key}: '${val}'`);

			const argv = [flag, val];
			if (!args.follow_registers) argv.push("-q");
			if (args.show_opcodes) argv.push("-opcodes");
			if (args.suppress_nops === "nops") argv.push("-n");
			else if (args.suppress_nops === "nops_and_zeros") argv.push("-nn");
			argv.push(p);

			const env: Record<string, string> = {};
			if (args.objdump_format) env.OBJDUMP = "1";
			return cap(
				dropNoise(
					await runDisarmOnDevice(
						ctx.apiKey,
						ctx.apiHost,
						ctx.instanceId,
						argv,
						{ env },
					),
				),
			);
		},
	);

	// ---- find_gadgets --------------------------------------------------------
	tool(
		server,
		"disarm-find-gadgets",
		{
			title: "Disarm: Find Gadgets",
			description:
				"Find ROP/JOP gadgets: sequences matching the given mnemonics (no operands), e.g. " +
				"['ADRP','ADD','RET'] or ['LDP','RET']. Returns matching addresses with the disassembled " +
				"gadget. Useful for exploit research on the device's own binaries. " +
				PROVISION_NOTE,
			inputSchema: {
				instanceId,
				path: pathArg,
				mnemonics: z
					.union([z.array(z.string()), z.string()])
					.describe("Mnemonic sequence as an array or comma-separated string."),
				limit: z
					.number()
					.int()
					.optional()
					.describe("Max gadgets to return (default 500)."),
			},
		},
		async (args, ctx) => {
			const p = String(args.path || "").trim();
			if (!p) throw new ToolError("'path' is required");
			let mn = Array.isArray(args.mnemonics)
				? args.mnemonics.join(",")
				: String(args.mnemonics || "");
			mn = mn.trim();
			if (!mn)
				throw new ToolError(
					"'mnemonics' is required (e.g. ['ADRP','ADD','RET'])",
				);
			const parts = mn.split(",").map((m) => m.trim());
			for (const m of parts) {
				if (!MNEMONIC.test(m)) throw new ToolError(`invalid mnemonic: '${m}'`);
			}
			if (parts.length < 2) {
				throw new ToolError(
					"find_gadgets needs a sequence of at least two mnemonics (disarm requires a " +
						"comma-delimited list, e.g. ['ADRP','ADD','RET'] or ['LDP','RET'])",
				);
			}
			const result = dropNoise(
				await runDisarmOnDevice(ctx.apiKey, ctx.apiHost, ctx.instanceId, [
					"-g",
					mn,
					p,
				]),
			);
			const lines = result.split("\n").filter((l) => l.trim());
			const lim = Math.min(Math.max(1, int(args.limit, 500)), 5000);
			const shown = lines.slice(0, lim);
			const head = `# ${lines.length} gadget line(s) for [${mn}]${lines.length > lim ? ` — showing ${lim}` : ""}`;
			return cap([head, ...shown].join("\n"));
		},
	);

	// ---- find ----------------------------------------------------------------
	tool(
		server,
		"disarm-find",
		{
			title: "Disarm: Find",
			description:
				"Find a string or byte pattern in a binary and report its file offset and containing region. " +
				"query is a literal string, or a hex byte pattern as '0x...'. " +
				PROVISION_NOTE,
			inputSchema: {
				instanceId,
				path: pathArg,
				query: z.string().describe("Literal string or '0x..' byte pattern."),
			},
		},
		async (args, ctx) => {
			const p = String(args.path || "").trim();
			if (!p) throw new ToolError("'path' is required");
			const q = String(args.query || "").trim();
			if (!q) throw new ToolError("'query' is required");
			const r = await runDisarmOnDevice(
				ctx.apiKey,
				ctx.apiHost,
				ctx.instanceId,
				["-f", q, p],
			);
			return cap(r.trim() || "(not found)");
		},
	);

	// ---- xrefs ---------------------------------------------------------------
	tool(
		server,
		"disarm-xrefs",
		{
			title: "Disarm: Xrefs",
			description:
				"Show cross-references (callers/accessors) of a symbol or address. target is a symbol name or " +
				"'0x...' address. Needs register following, so this is slower — large binaries may exceed the " +
				"interactive limit (set follow_registers=false for a quick, less complete pass). " +
				PROVISION_NOTE,
			inputSchema: {
				instanceId,
				path: pathArg,
				target: z.string().describe("Symbol name or '0x...' address."),
				follow_registers: z
					.boolean()
					.optional()
					.describe(
						"Default true; false is faster but misses register-based refs.",
					),
			},
		},
		async (args, ctx) => {
			const p = String(args.path || "").trim();
			if (!p) throw new ToolError("'path' is required");
			const t = String(args.target || "").trim();
			if (!t) throw new ToolError("'target' is required");
			if (!TARGET.test(t)) throw new ToolError(`invalid target: '${t}'`);
			const argv = ["--refs", t];
			if (args.follow_registers === false) argv.push("-q");
			argv.push(p);
			const r = await runDisarmOnDevice(
				ctx.apiKey,
				ctx.apiHost,
				ctx.instanceId,
				argv,
			);
			return cap(r.trim() || "(no references found)");
		},
	);

	// ---- code_signature ------------------------------------------------------
	tool(
		server,
		"disarm-code-signature",
		{
			title: "Disarm: Code Signature",
			description:
				"Show a Mach-O code signature: Code Directory, flags, CDHash, identifier, team, certificate " +
				"chain / Developer ID, launch constraints. Mach-O only. " +
				PROVISION_NOTE,
			inputSchema: { instanceId, path: pathArg },
		},
		async (args, ctx) => {
			const p = String(args.path || "").trim();
			if (!p) throw new ToolError("'path' is required");
			const r = await runDisarmOnDevice(
				ctx.apiKey,
				ctx.apiHost,
				ctx.instanceId,
				["--signature", p],
			);
			return cap(r.trim() || "(no code signature / not a Mach-O)");
		},
	);

	// ---- entitlements --------------------------------------------------------
	tool(
		server,
		"disarm-entitlements",
		{
			title: "Disarm: Entitlements",
			description:
				"Dump a Mach-O binary's entitlements (the 'entitlements' region) as text. Mach-O only. " +
				PROVISION_NOTE,
			inputSchema: { instanceId, path: pathArg },
		},
		async (args, ctx) => {
			const p = String(args.path || "").trim();
			if (!p) throw new ToolError("'path' is required");
			const r = await runDisarmOnDevice(
				ctx.apiKey,
				ctx.apiHost,
				ctx.instanceId,
				["-r", "entitlements", p],
			);
			return cap(r.trim() || "(no entitlements / not a Mach-O)");
		},
	);

	// ---- extract -------------------------------------------------------------
	tool(
		server,
		"disarm-extract",
		{
			title: "Disarm: Extract Region",
			description:
				"Extract a named region's bytes to a file next to the source on the device (named " +
				"'<source>.<region>'). Use a region name from disarm-list-regions (e.g. '__TEXT', '.rodata'). " +
				"Returns the path written. " +
				PROVISION_NOTE,
			inputSchema: {
				instanceId,
				path: pathArg,
				region: z.string().describe("Region name from disarm-list-regions."),
			},
		},
		async (args, ctx) => {
			const p = String(args.path || "").trim();
			if (!p) throw new ToolError("'path' is required");
			const region = String(args.region || "").trim();
			if (!region) throw new ToolError("'region' is required");
			if (!REGION.test(region))
				throw new ToolError(`invalid region: '${region}'`);
			const r = await runDisarmOnDevice(
				ctx.apiKey,
				ctx.apiHost,
				ctx.instanceId,
				["-e", region, p],
			);
			return cap(
				r.trim() ||
					"(nothing extracted — check the region name with disarm-list-regions)",
			);
		},
	);

	// ---- analyze -------------------------------------------------------------
	tool(
		server,
		"disarm-analyze",
		{
			title: "Disarm: Analyze",
			description:
				"Create a companion analysis file for a binary (disarm --analyze) so later disassembly/xref " +
				"calls are much faster. One-time cost; will not overwrite an existing companion file. Large " +
				"binaries (full kernelcaches) may exceed the interactive limit. " +
				PROVISION_NOTE,
			inputSchema: { instanceId, path: pathArg },
		},
		async (args, ctx) => {
			const p = String(args.path || "").trim();
			if (!p) throw new ToolError("'path' is required");
			const r = await runDisarmOnDevice(
				ctx.apiKey,
				ctx.apiHost,
				ctx.instanceId,
				["--analyze", p],
			);
			return cap(r.trim() || "(analysis complete)");
		},
	);

	// ---- patch (destructive, gated) ------------------------------------------
	if (ALLOW_PATCH) {
		tool(
			server,
			"disarm-patch",
			{
				title: "Disarm: Patch (destructive)",
				description:
					"DESTRUCTIVE: patch raw bytes into a binary in place at a file offset (disarm -P@<off>=<bytes>). " +
					"Enabled because DISARM_ALLOW_PATCH is set. offset is '0x...'; bytes is a contiguous hex string " +
					"(e.g. 'd503201f'). Make a copy first. " +
					PROVISION_NOTE,
				inputSchema: {
					instanceId,
					path: pathArg,
					offset: z.string().describe("File offset, '0x...'."),
					bytes: z
						.string()
						.describe("Replacement bytes as a contiguous hex string."),
				},
			},
			async (args, ctx) => {
				const p = String(args.path || "").trim();
				if (!p) throw new ToolError("'path' is required");
				const offset = String(args.offset || "").trim();
				const bytes = String(args.bytes || "")
					.trim()
					.replace(/^0x/i, "");
				if (!/^0x[0-9a-fA-F]+$/.test(offset))
					throw new ToolError(`invalid offset: '${offset}'`);
				if (!/^[0-9a-fA-F]+$/.test(bytes) || bytes.length % 2)
					throw new ToolError(`invalid bytes: '${bytes}'`);
				const r = await runDisarmOnDevice(
					ctx.apiKey,
					ctx.apiHost,
					ctx.instanceId,
					[`-P@${offset}=${bytes}`, p],
				);
				return cap(
					[`patched ${p} @${offset} = ${bytes}`, r]
						.filter(Boolean)
						.join("\n")
						.trim(),
				);
			},
		);
	}
}
