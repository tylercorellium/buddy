import { dropAgent, getAgent } from "../agentClient";
import { ensureProvisioned, forgetProvisioned } from "./provision";

// Run the on-device `disarm` binary via the Corellium agent shell and shape its
// output for an MCP tool result. Ported from the appliance-host disarm MCP
// server (disarm-mcp-server.mjs): same quick-mode default, output caps, and
// validation regexes — but the executor is the VM's shell, not a local spawn.

export function int(v: unknown, dflt: number): number {
	const n = parseInt(String(v), 10);
	return Number.isFinite(n) ? n : dflt;
}

// buddy's MCP host truncates tool output at ~16k chars; stay under it and emit
// our own, more actionable notice.
const MAX_BYTES = int(process.env.DISARM_MAX_BYTES, 14000);
const MAX_LINES = int(process.env.DISARM_MAX_LINES, 1200);

export const RANGE = /^0x[0-9a-fA-F]+(-0x[0-9a-fA-F]+)?$/;
export const REGION = /^[A-Za-z0-9_.|, ]+$/;
export const TARGET = /^(0x[0-9a-fA-F]+|[A-Za-z_][A-Za-z0-9_.$:]*)$/;
export const MNEMONIC = /^[A-Za-z][A-Za-z0-9.]*$/;

export class ToolError extends Error {}

/** Single-quote a token for POSIX sh, escaping embedded single quotes. */
function shq(s: string): string {
	return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/** Best-effort string extraction from an agent.shellExec() result. */
function out(result: unknown): string {
	if (typeof result === "string") return result;
	if (result && typeof result === "object") {
		const obj = result as Record<string, unknown>;
		for (const f of ["output", "stdout", "result", "data"]) {
			if (typeof obj[f] === "string") return obj[f] as string;
		}
		return JSON.stringify(result);
	}
	return String(result ?? "");
}

// Drop disarm's benign "Unable to dump <region>???" status line printed after a
// bounded dump — pure noise in tool output.
export function dropNoise(text: string): string {
	return (text || "")
		.split("\n")
		.filter((l) => !/^Unable to dump /.test(l))
		.join("\n");
}

export function cap(text: string): string {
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

/**
 * Provision (if needed) and run disarm on the device with the given argv.
 * `env` entries are exported inline before the binary (e.g. {OBJDUMP:'1'}).
 * Returns the combined stdout/stderr text (disarm often exits non-zero but
 * still prints useful output, and shellExec merges streams).
 */
export async function runDisarmOnDevice(
	token: string,
	apiHost: string,
	instanceId: string,
	argv: string[],
	opts: { env?: Record<string, string> } = {},
): Promise<string> {
	const exec = async () => {
		const { binPath } = await ensureProvisioned(token, apiHost, instanceId);
		const envPrefix = Object.entries(opts.env || {})
			.map(([k, v]) => `${k}=${shq(v)} `)
			.join("");
		const cmd = envPrefix + [shq(binPath), ...argv.map(shq)].join(" ");
		const agent = await getAgent(token, apiHost, instanceId);
		return out(await agent.shellExec(cmd));
	};

	try {
		return await exec();
	} catch {
		// Dropped websocket or stale provisioning (device reset wiped /tmp); reset
		// both and retry once.
		dropAgent(token, apiHost, instanceId);
		forgetProvisioned(token, apiHost, instanceId);
		return await exec();
	}
}
