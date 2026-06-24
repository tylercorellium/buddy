import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import axios from "axios";
import { dropAgent, getAgent } from "../agentClient";

// Self-provisioning of the native `disarm` ARM64 disassembler INTO a Corellium
// VM. The appliance is glibc 2.31 so the Linux disarm build won't load there —
// but the VMs are native ARM64 (Android = bionic ELF, iOS = Mach-O), so we run
// disarm *on the device* instead. This module gets the right-arch binary onto
// the device once (cached), leaving it ready for `runDisarmOnDevice`.

export type DeviceOs = "android" | "ios";

interface Provisioned {
	os: DeviceOs;
	/** Absolute path to the disarm binary on the device. */
	binPath: string;
	at: number;
}

// Where the device builds live ON THE APPLIANCE (next to the compiled server by
// default; overridable for dev/test). global.__basedir is set to the compiled
// dist dir in index.ts.
function binDir(): string {
	if (process.env.DISARM_BIN_DIR) return process.env.DISARM_BIN_DIR;
	const base = (globalThis as any).__basedir || __dirname;
	return path.resolve(base, "..", "disarm-bins");
}

// Per-OS: the appliance-side source build, and where it lands on the device.
const SPEC: Record<
	DeviceOs,
	{ srcEnv: string; srcName: string; devicePath: string }
> = {
	// /data/local/tmp is the canonical writable+executable spot for the shell user.
	android: {
		srcEnv: "DISARM_ANDROID_BIN",
		srcName: "disarm.android.arm64",
		devicePath: "/data/local/tmp/disarm",
	},
	// Already ad-hoc fakesigned, so it loads on a jailbroken instance as-is.
	ios: {
		srcEnv: "DISARM_IOS_BIN",
		srcName: "disarm.iOS",
		devicePath: "/tmp/disarm",
	},
};

function sourceBinPath(os: DeviceOs): string {
	const spec = SPEC[os];
	const override = process.env[spec.srcEnv];
	return override || path.join(binDir(), spec.srcName);
}

const cache = new Map<string, Provisioned>();
const TTL_MS = 10 * 60 * 1000;

function key(token: string, endpoint: string, instanceId: string): string {
	return createHash("sha256")
		.update(`${token}|${endpoint}|${instanceId}`)
		.digest("hex")
		.slice(0, 24);
}

/** Best-effort string extraction from an agent.shellExec() result. */
function out(result: unknown): string {
	if (typeof result === "string") return result;
	if (result && typeof result === "object") {
		const obj = result as Record<string, unknown>;
		for (const f of ["output", "stdout", "result", "data"]) {
			if (typeof obj[f] === "string") return obj[f] as string;
		}
	}
	return String(result ?? "");
}

async function sh(
	token: string,
	endpoint: string,
	instanceId: string,
	command: string,
): Promise<string> {
	const run = async () => {
		const agent = await getAgent(token, endpoint, instanceId);
		return out(await agent.shellExec(command));
	};
	try {
		return await run();
	} catch {
		// Cached websocket may have dropped; rebuild once and retry.
		dropAgent(token, endpoint, instanceId);
		return await run();
	}
}

async function detectOs(
	token: string,
	endpoint: string,
	instanceId: string,
): Promise<DeviceOs> {
	// One round trip: Darwin => iOS; else look for the bionic linker => Android.
	const probe =
		'if [ "$(uname -s)" = Darwin ]; then echo ios; ' +
		"elif [ -e /system/bin/linker64 ]; then echo android; else echo other; fi";
	const res = (await sh(token, endpoint, instanceId, probe)).trim();
	const tag = res.split(/\s+/).pop() || "";
	if (tag === "ios") return "ios";
	if (tag === "android") return "android";
	throw new Error(
		`unsupported VM OS for on-device disarm (uname/linker probe returned "${res}"). ` +
			"Only jailbroken iOS and Android instances are supported.",
	);
}

/** Upload the binary to the device via the agent file REST endpoint. */
async function uploadBinary(
	token: string,
	apiHost: string,
	instanceId: string,
	localPath: string,
	devicePath: string,
): Promise<void> {
	let bytes: Buffer;
	try {
		bytes = readFileSync(localPath);
	} catch {
		throw new Error(
			`disarm device build not found at ${localPath}. Place the VM builds in ${binDir()} ` +
				"(disarm.android.arm64 / disarm.iOS) or set DISARM_BIN_DIR / DISARM_ANDROID_BIN / DISARM_IOS_BIN.",
		);
	}
	const url = `${apiHost}/api/v1/instances/${instanceId}/agent/v1/file/device/${encodeURIComponent(devicePath)}`;
	await axios.put(url, bytes, {
		headers: {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/octet-stream",
		},
		maxBodyLength: Infinity,
		maxContentLength: Infinity,
	});
}

/**
 * Ensure the correct disarm build is present + executable on the device, and
 * return where it lives. Idempotent: detects OS, skips upload when an
 * identically-sized binary is already in place, then chmods.
 */
export async function ensureProvisioned(
	token: string,
	apiHost: string,
	instanceId: string,
): Promise<Provisioned> {
	const k = key(token, apiHost, instanceId);
	const now = Date.now();
	const hit = cache.get(k);
	if (hit && now - hit.at < TTL_MS) return hit;

	const os = await detectOs(token, apiHost, instanceId);
	const { devicePath } = SPEC[os];
	const localPath = sourceBinPath(os);

	const localSize = statSync(localPath).size; // throws clearly if the build is missing locally
	// If a binary of the right size is already on the device, skip the upload.
	const sizeOut = (
		await sh(
			token,
			apiHost,
			instanceId,
			`wc -c < '${devicePath}' 2>/dev/null || echo -1`,
		)
	).trim();
	const deviceSize = parseInt(sizeOut.split(/\s+/).pop() || "-1", 10);
	if (deviceSize !== localSize) {
		await uploadBinary(token, apiHost, instanceId, localPath, devicePath);
	}
	await sh(token, apiHost, instanceId, `chmod 755 '${devicePath}'`);

	const rec: Provisioned = { os, binPath: devicePath, at: now };
	cache.set(k, rec);
	return rec;
}

/** Forget a device's provisioning state (e.g. after a reset wiped /tmp). */
export function forgetProvisioned(
	token: string,
	apiHost: string,
	instanceId: string,
): void {
	cache.delete(key(token, apiHost, instanceId));
}
