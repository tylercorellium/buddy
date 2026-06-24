// Anthropic tool definitions + dispatch to the Corellium API.
//
// Each tool maps to one (or a couple of) corellium.mjs calls. Handlers receive
// ({ token, instanceId, input }) and return a JSON-serializable result that is
// fed back to the model as the tool_result. Output is size-capped to keep the
// context manageable.

import { corellium } from "./corellium.mjs";
import { ALLOWED_TYPES } from "./artifactStore.mjs";
import { gdb, resolveServiceIp } from "./gdb.mjs";

const MAX_TEXT = 16000; // cap large blobs (console logs, file reads)

// Input event encoding (mirrors @corellium/corellium-api src/input.js).
const TOUCH_BIT = 1;
const BUTTON_BITS = { home: 4, power: 8, "volume-up": 16, "volume-down": 32, ringer: 64 };

// Device native screen dimensions per instance, populated on every screenshot
// and used to convert normalized (0–1) tap/swipe coordinates into the native
// pixels the input API expects. Letting the model work in fractions removes the
// error-prone "estimate pixels then multiply by the scale factor" step.
const screenDims = new Map(); // instanceId -> { w, h }

// PNG IHDR: 8-byte sig + 4-byte len + "IHDR" + 4-byte width + 4-byte height.
function readPngSize(png) {
  return { w: png.readUInt32BE(16), h: png.readUInt32BE(20) };
}

// Resolve native dimensions for an instance, fetching a tiny probe screenshot
// if we haven't seen one yet (normal flow screenshots before tapping, so this
// is almost always a cache hit).
async function getNativeDims(t, id) {
  const cached = screenDims.get(id);
  if (cached) return cached;
  const probeScale = 4; // smallest useful image; dims scale back up by probeScale
  const buf = Buffer.from(await corellium.takeScreenshot(t, id, probeScale));
  const { w, h } = readPngSize(buf);
  const dims = { w: w * probeScale, h: h * probeScale };
  screenDims.set(id, dims);
  return dims;
}

// Map a normalized fraction (0–1) to a native pixel coordinate, clamped to the
// screen so an out-of-range estimate lands on the edge rather than erroring.
function toNative(frac, extent) {
  const f = Math.max(0, Math.min(1, Number(frac)));
  return Math.round(f * extent);
}

function cap(text) {
  const s = typeof text === "string" ? text : JSON.stringify(text, null, 2);
  if (s.length <= MAX_TEXT) return s;
  return (
    s.slice(0, MAX_TEXT) +
    `\n\n…[truncated ${s.length - MAX_TEXT} chars; ask for a narrower slice]`
  );
}

// Tool schemas advertised to the model.
export const TOOL_DEFS = [
  {
    name: "get_instance_info",
    description:
      "Get full details about the current device: name, type/OS, flavor, state, agent/networking status, and exposed ports (console, frida).",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_console_log",
    description:
      "Fetch the device's console / kernel log (most recent output). Use this to investigate crashes, boot issues, and runtime behavior.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_apps",
    description: "List installed applications with their bundle IDs and names.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "app_action",
    description: "Launch, kill, or uninstall an installed app by bundle ID.",
    input_schema: {
      type: "object",
      properties: {
        bundle_id: { type: "string", description: "The app's bundle identifier." },
        action: { type: "string", enum: ["run", "kill", "uninstall"] },
      },
      required: ["bundle_id", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "get_system_prop",
    description:
      "Read a system property from the device (e.g. ro.build.version.release on Android).",
    input_schema: {
      type: "object",
      properties: { property: { type: "string" } },
      required: ["property"],
      additionalProperties: false,
    },
  },
  {
    name: "read_file",
    description: "Read a file from the device filesystem at an absolute path.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string", description: "Absolute device path." } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "write_file",
    description: "Write/overwrite a text file on the device at an absolute path.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute device path." },
        contents: { type: "string" },
      },
      required: ["path", "contents"],
      additionalProperties: false,
    },
  },
  {
    name: "write_frida_script",
    description:
      "Write a Frida JavaScript hook to the device's Frida scripts directory so it can be run from the Frida tab. Provide a filename ending in .js and the script body. Specify platform to pick the right directory.",
    input_schema: {
      type: "object",
      properties: {
        filename: { type: "string", description: "e.g. trace-open.js" },
        script: { type: "string", description: "Frida JavaScript source." },
        platform: { type: "string", enum: ["ios", "android"], default: "ios" },
      },
      required: ["filename", "script"],
      additionalProperties: false,
    },
  },
  {
    name: "frida_ps",
    description: "List running processes on the device (Frida process list).",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "frida_attach",
    description:
      "Attach Frida to a target process by pid or name. After attaching, scripts placed via write_frida_script can be run from the Frida tab.",
    input_schema: {
      type: "object",
      properties: {
        target_pid: { type: "number" },
        target_name: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "frida_kill",
    description: "Detach / kill the current Frida session on the device.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_hooks",
    description: "List kernel CodeHooks configured on this device.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "create_hook",
    description:
      "Create a kernel CodeHook: a binary patch applied at a memory address. Provide the address (hex), the patch, and patch type.",
    input_schema: {
      type: "object",
      properties: {
        label: { type: "string" },
        address: { type: "string", description: 'Hex address, e.g. "0xfffffff007".' },
        patch: { type: "string" },
        patch_type: { type: "string", description: "Patch type understood by CodeHooks." },
        enabled: { type: "boolean", default: true },
      },
      required: ["label", "address", "patch", "patch_type"],
      additionalProperties: false,
    },
  },
  {
    name: "device_screenshot",
    description:
      "Capture a screenshot of the device screen, returned as an image. device_tap and device_swipe use NORMALIZED coordinates (fractions 0.0–1.0 of width/height), so you do NOT need the resolution or any pixel math — just estimate where a target is as a fraction across and down the image.",
    input_schema: {
      type: "object",
      properties: {
        scale: {
          type: "number",
          description: "Resolution divisor — 1 = full native, 2 = half (default). Use 1 for fine detail, 2 to save tokens.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "device_tap",
    description:
      "Tap the screen at a NORMALIZED position: x and y are fractions from 0.0 to 1.0 (x: 0=left edge, 1=right edge; y: 0=top, 1=bottom). Center of screen is x=0.5, y=0.5. No pixel math or resolution needed — estimate the target's position as a fraction of the screenshot. For a long press, set hold_ms to 500+.",
    input_schema: {
      type: "object",
      properties: {
        x: { type: "number", description: "Horizontal position, fraction 0.0–1.0 (0=left, 1=right)." },
        y: { type: "number", description: "Vertical position, fraction 0.0–1.0 (0=top, 1=bottom)." },
        hold_ms: {
          type: "number",
          description: "Touch duration in milliseconds (default 100; use 500+ for long press).",
        },
      },
      required: ["x", "y"],
      additionalProperties: false,
    },
  },
  {
    name: "device_swipe",
    description:
      "Swipe from (x1, y1) to (x2, y2) using NORMALIZED coordinates — all values are fractions 0.0–1.0 of the screen (x: 0=left, 1=right; y: 0=top, 1=bottom). Use for scrolling (e.g. swipe from y=0.7 to y=0.3 to scroll down), dismissing, and drag gestures. No pixel math needed.",
    input_schema: {
      type: "object",
      properties: {
        x1: { type: "number", description: "Start horizontal fraction 0.0–1.0." },
        y1: { type: "number", description: "Start vertical fraction 0.0–1.0." },
        x2: { type: "number", description: "End horizontal fraction 0.0–1.0." },
        y2: { type: "number", description: "End vertical fraction 0.0–1.0." },
        duration_ms: { type: "number", description: "Swipe duration in milliseconds (default 300)." },
      },
      required: ["x1", "y1", "x2", "y2"],
      additionalProperties: false,
    },
  },
  {
    name: "device_press_button",
    description:
      "Press a hardware button on the device. Buttons: home, power, volume-up, volume-down, ringer (iOS only).",
    input_schema: {
      type: "object",
      properties: {
        button: {
          type: "string",
          enum: ["home", "power", "volume-up", "volume-down", "ringer"],
        },
        hold_ms: { type: "number", description: "Hold duration in milliseconds (default 100)." },
      },
      required: ["button"],
      additionalProperties: false,
    },
  },
  {
    name: "device_type_text",
    description:
      "Type text into the focused field on the device. Tap the target input first to focus it, then call this tool.",
    input_schema: {
      type: "object",
      properties: {
        text: { type: "string" },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "kdebug_attach",
    description:
      "Attach to the device's kernel debugger (GDB stub on the service IP). IMPORTANT: attaching HALTS the entire device — the kernel is frozen until you kdebug_continue or kdebug_detach. Use this for live kernel debugging: inspecting/modifying registers and memory, and setting breakpoints. Returns the halt state, PC, and register count. Always kdebug_detach when finished so the device resumes.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "kdebug_detach",
    description:
      "Detach from the kernel debugger and RESUME the device. Always call this when done debugging — leaving a session attached keeps the device frozen.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "kdebug_status",
    description:
      "Report the kernel debugger session: whether it is attached, whether the target is stopped or running, the last stop reason, current PC, and any buffered kernel console output.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "kdebug_read_registers",
    description:
      "Read all CPU registers from the halted kernel (x0–x30, sp, pc, cpsr, and FP/SIMD). The target must be stopped.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "kdebug_write_register",
    description:
      "Write a value to a single CPU register on the halted kernel. DANGEROUS — corrupting kernel state can panic the device. Requires confirm:true.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: 'Register name, e.g. "x0", "pc", "sp", "cpsr".' },
        value: { type: "string", description: 'New value as hex (e.g. "0xfffffff007004000") or decimal.' },
        confirm: { type: "boolean", description: "Must be true to perform the write." },
      },
      required: ["name", "value", "confirm"],
      additionalProperties: false,
    },
  },
  {
    name: "kdebug_read_memory",
    description:
      "Read kernel memory at an address. Returns hex bytes. Useful for inspecting kernel structures and code; the hex can be saved as an artifact and disassembled. The target must be stopped.",
    input_schema: {
      type: "object",
      properties: {
        address: { type: "string", description: 'Address as hex (e.g. "0xfffffff007004000").' },
        length: { type: "number", description: "Number of bytes to read (e.g. 64, 256)." },
      },
      required: ["address", "length"],
      additionalProperties: false,
    },
  },
  {
    name: "kdebug_write_memory",
    description:
      "Write bytes to kernel memory at an address. DANGEROUS — patching kernel memory can panic or corrupt the device. Requires confirm:true.",
    input_schema: {
      type: "object",
      properties: {
        address: { type: "string", description: 'Address as hex (e.g. "0xfffffff007004000").' },
        bytes: { type: "string", description: "Hex byte string to write, e.g. 'c0035fd6' (little-endian as laid out in memory)." },
        confirm: { type: "boolean", description: "Must be true to perform the write." },
      },
      required: ["address", "bytes", "confirm"],
      additionalProperties: false,
    },
  },
  {
    name: "kdebug_continue",
    description:
      "Resume kernel execution after a halt. The device runs (unfrozen) until it hits a breakpoint or is interrupted. Returns immediately; use kdebug_status to see if it has stopped again.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "kdebug_step",
    description: "Single-step one kernel instruction. The target must be stopped. Returns the new stop state and PC.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "kdebug_interrupt",
    description: "Halt a running kernel (equivalent to Ctrl-C in gdb) so you can inspect it. Returns the stop state.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "kdebug_monitor",
    description:
      "Run a Corellium hypervisor 'monitor' command on the kernel debug stub (GDB qRcmd) — introspection beyond standard GDB. Run 'help' to list commands. Read-only/useful: 'info' (VM model, cores, RAM), 'sr' (EL1 system registers: ttbr0/1_el1, tcr_el1, vbar_el1…), 'bt' (iOS backtrace), 'pt' (pagetable dump), 'v2p <vaddr>' / 'p2v <paddr>' (address translation), 'slide <addr>' / 'unslide <addr>' (KASLR), 'thread', 'pamap', 'iommu'. State-changing (use deliberately): 'phys'/'virt' (switch memory access mode — affects later reads), 'ioaccess', 'autoresume', 'patch' (hypervisor kernel patches), 'minisave'. Requires an attached session.",
    input_schema: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "The monitor command line, e.g. 'info', 'sr', 'v2p 0xfffffff007004000', 'unslide 0xfffffff009d61ad0'.",
        },
      },
      required: ["command"],
      additionalProperties: false,
    },
  },
  {
    name: "kdebug_set_breakpoint",
    description:
      "Set a breakpoint at a kernel address. Software breakpoints (default) patch the instruction; hardware breakpoints use a debug register. The target must be stopped.",
    input_schema: {
      type: "object",
      properties: {
        address: { type: "string", description: 'Address as hex (e.g. "0xfffffff007004000").' },
        hardware: { type: "boolean", description: "Use a hardware breakpoint instead of software (default false)." },
      },
      required: ["address"],
      additionalProperties: false,
    },
  },
  {
    name: "kdebug_remove_breakpoint",
    description: "Remove a previously set breakpoint at a kernel address.",
    input_schema: {
      type: "object",
      properties: {
        address: { type: "string", description: 'Address as hex (e.g. "0xfffffff007004000").' },
        hardware: { type: "boolean", description: "Whether it was a hardware breakpoint (default false)." },
      },
      required: ["address"],
      additionalProperties: false,
    },
  },
  {
    name: "create_artifact",
    description:
      "Save a script, disassembly listing, analysis report, or file dump as a named artifact that appears in the user's Artifacts panel. Use this instead of pasting large content into chat — especially for Frida scripts, long disassembly, multi-section reports, and raw file dumps. Returns the artifact id and a /buddy/artifacts/:id URL the user can open full-screen.",
    input_schema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Filename or title, e.g. 'trace-open.js' or 'springboard-report.md'.",
        },
        type: {
          type: "string",
          enum: ALLOWED_TYPES,
          description: "frida_script | disassembly | report | file_dump | other",
        },
        content: { type: "string", description: "Full text content of the artifact." },
      },
      required: ["name", "type", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "list_artifacts",
    description:
      "List artifacts previously saved with create_artifact for this device. Returns id, name, type, size, and createdAt for each. Use this to find an artifact id before calling read_artifact.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "read_artifact",
    description:
      "Read the full content of a previously saved artifact by its id. Use list_artifacts first to find the id. Useful for loading a Frida script written in an earlier step, or reviewing a prior report.",
    input_schema: {
      type: "object",
      properties: {
        artifact_id: { type: "string", description: "The artifact id returned by create_artifact or list_artifacts." },
      },
      required: ["artifact_id"],
      additionalProperties: false,
    },
  },
];

function fridaDir(platform) {
  return platform === "android"
    ? "/data/vendor/corellium/frida/scripts/"
    : "/data/corellium/frida/scripts/";
}

// Dispatch a single tool call. Returns { ok, content } where content is a string
// fed back to the model. Errors are returned as content (is_error) rather than
// thrown so the model can recover.
export async function runTool(name, input, ctx) {
  const { token, instanceId } = ctx;
  const t = token;
  const id = instanceId;
  try {
    switch (name) {
      case "get_instance_info": {
        const d = await corellium.getInstance(t, id);
        return ok(cap(d));
      }
      case "get_console_log": {
        const d = await corellium.getConsoleLog(t, id);
        const text = typeof d === "string" ? d : d?.log || d?.logs || JSON.stringify(d);
        return ok(cap(text || "(empty console log)"));
      }
      case "list_apps": {
        const d = await corellium.listApps(t, id);
        const apps = (d?.apps || d || []).map((a) => ({
          bundleID: a.bundleID || a.bundleId,
          name: a.name || a.applicationName,
        }));
        return ok(cap(apps));
      }
      case "app_action": {
        await corellium.appAction(t, id, input.bundle_id, input.action);
        return ok(`App ${input.bundle_id}: ${input.action} requested.`);
      }
      case "get_system_prop": {
        const d = await corellium.getProp(t, id, input.property);
        return ok(cap(d));
      }
      case "read_file": {
        const d = await corellium.readFile(t, id, input.path);
        return ok(cap(d));
      }
      case "write_file": {
        await corellium.writeFile(t, id, input.path, input.contents);
        return ok(`Wrote ${input.contents.length} bytes to ${input.path}.`);
      }
      case "write_frida_script": {
        const dir = fridaDir(input.platform || "ios");
        const fname = input.filename.endsWith(".js")
          ? input.filename
          : `${input.filename}.js`;
        const path = dir + fname;
        await corellium.writeFile(t, id, path, input.script);
        return ok(`Frida script written to ${path}. Run it from the device's Frida tab.`);
      }
      case "frida_ps": {
        const d = await corellium.fridaPs(t, id);
        return ok(cap(d));
      }
      case "frida_attach": {
        if (!input.target_pid && !input.target_name) {
          return err("Provide target_pid or target_name.");
        }
        const d = await corellium.fridaAttach(t, id, {
          target_pid: input.target_pid,
          target_name: input.target_name,
        });
        return ok(cap(d || "Attached."));
      }
      case "frida_kill": {
        await corellium.fridaKill(t, id);
        return ok("Frida session terminated.");
      }
      case "list_hooks": {
        const d = await corellium.listHooks(t, id);
        return ok(cap(d));
      }
      case "create_hook": {
        const d = await corellium.createHook(t, id, {
          label: input.label,
          address: input.address,
          patch: input.patch,
          patchType: input.patch_type,
          enabled: input.enabled !== false,
        });
        return ok(cap(d));
      }
      case "device_screenshot": {
        const scale = input.scale || 2;
        const buf = await corellium.takeScreenshot(t, id, scale);
        const png = Buffer.from(buf);
        const { w: imgW, h: imgH } = readPngSize(png);
        const nativeW = imgW * scale;
        const nativeH = imgH * scale;
        screenDims.set(id, { w: nativeW, h: nativeH });
        const b64 = png.toString("base64");
        return {
          ok: true,
          content: [
            {
              type: "text",
              text: `Screenshot captured. device_tap and device_swipe use NORMALIZED coordinates — fractions 0.0–1.0 of width/height. Estimate where a target sits as a fraction across (x) and down (y): top-left is (0,0), center is (0.5,0.5), bottom-right is (1,1). No pixel values or resolution math.`,
            },
            { type: "image", source: { type: "base64", media_type: "image/png", data: b64 } },
          ],
        };
      }
      case "device_tap": {
        const { x, y, hold_ms = 100 } = input;
        const { w, h } = await getNativeDims(t, id);
        const nx = toNative(x, w);
        const ny = toNative(y, h);
        await corellium.sendInput(t, id, [
          { buttons: TOUCH_BIT, pos: [nx, ny] },
          { buttons: 0, delay: hold_ms },
        ]);
        return ok(`Tapped x=${x}, y=${y} (native ${nx},${ny})${hold_ms > 100 ? ` held ${hold_ms}ms` : ""}. Take a screenshot to confirm the screen changed as expected.`);
      }
      case "device_swipe": {
        const { x1, y1, x2, y2, duration_ms = 300 } = input;
        const { w, h } = await getNativeDims(t, id);
        const nx1 = toNative(x1, w), ny1 = toNative(y1, h);
        const nx2 = toNative(x2, w), ny2 = toNative(y2, h);
        await corellium.sendInput(t, id, [
          { buttons: TOUCH_BIT, pos: [nx1, ny1] },
          { buttons: TOUCH_BIT, pos: [nx2, ny2], delay: duration_ms },
          { buttons: 0 },
        ]);
        return ok(`Swiped (${x1},${y1}) → (${x2},${y2}) [native (${nx1},${ny1})→(${nx2},${ny2})] over ${duration_ms}ms.`);
      }
      case "device_press_button": {
        const { button, hold_ms = 100 } = input;
        const bid = BUTTON_BITS[button];
        if (!bid) return err(`Unknown button: ${button}`);
        await corellium.sendInput(t, id, [
          { buttons: bid },
          { buttons: 0, delay: hold_ms },
        ]);
        return ok(`Pressed ${button}${hold_ms > 100 ? ` for ${hold_ms}ms` : ""}.`);
      }
      case "device_type_text": {
        await corellium.sendInput(t, id, [{ text: input.text }]);
        return ok(`Typed: ${JSON.stringify(input.text)}`);
      }
      case "kdebug_attach": {
        if (gdb.has(id)) return ok(cap({ alreadyAttached: true, ...gdb.get(id).status() }));
        const instance = await corellium.getInstance(t, id);
        const serviceIp = resolveServiceIp(instance);
        const session = await gdb.attach(serviceIp, { instanceId: id, identity: ctx.identity });
        return ok(cap({
          attached: true,
          serviceIp,
          note: "Device is HALTED while attached. Call kdebug_detach to resume.",
          ...session.status(),
        }));
      }
      case "kdebug_detach": {
        return ok(cap(await gdb.detach(id)));
      }
      case "kdebug_status": {
        if (!gdb.has(id)) return ok("Not attached to the kernel debugger.");
        return ok(cap(gdb.get(id).status()));
      }
      case "kdebug_read_registers": {
        return ok(cap(await gdb.get(id).readRegisters()));
      }
      case "kdebug_write_register": {
        if (input.confirm !== true) return err("Refusing to write register without confirm:true (kernel writes can panic the device).");
        return ok(cap(await gdb.get(id).writeRegister(input.name, input.value)));
      }
      case "kdebug_read_memory": {
        const hex = await gdb.get(id).readMemory(input.address, input.length);
        return ok(cap({ address: input.address, length: input.length, hex }));
      }
      case "kdebug_write_memory": {
        if (input.confirm !== true) return err("Refusing to write memory without confirm:true (kernel patches can panic the device).");
        return ok(cap(await gdb.get(id).writeMemory(input.address, input.bytes)));
      }
      case "kdebug_continue": {
        return ok(cap(await gdb.get(id).cont()));
      }
      case "kdebug_step": {
        return ok(cap(await gdb.get(id).step()));
      }
      case "kdebug_interrupt": {
        return ok(cap(await gdb.get(id).interrupt()));
      }
      case "kdebug_monitor": {
        return ok(cap(await gdb.get(id).monitor(input.command)));
      }
      case "kdebug_set_breakpoint": {
        return ok(cap(await gdb.get(id).setBreakpoint(input.address, input.hardware === true)));
      }
      case "kdebug_remove_breakpoint": {
        return ok(cap(await gdb.get(id).removeBreakpoint(input.address, input.hardware === true)));
      }
      case "create_artifact": {
        if (!ctx.identity) return err("create_artifact requires identity context.");
        const { saveArtifact, generateId } = await import("./artifactStore.mjs");
        const artId = generateId();
        saveArtifact(ctx.identity, {
          id: artId,
          instanceId: id,
          name: input.name,
          type: input.type,
          content: input.content,
        });
        return ok(`Artifact saved: "${input.name}" (${artId}). The user can view it in the Artifacts panel or open /buddy/artifacts/${artId} full-screen.`);
      }
      case "list_artifacts": {
        if (!ctx.identity) return err("list_artifacts requires identity context.");
        const { listArtifacts } = await import("./artifactStore.mjs");
        const arts = listArtifacts(ctx.identity, id);
        if (!arts.length) return ok("No artifacts saved for this device yet.");
        return ok(cap(arts.map((a) =>
          `${a.id}  ${a.type.padEnd(14)}  ${a.name}  (${a.size} chars, ${new Date(a.createdAt).toISOString()})`
        ).join("\n")));
      }
      case "read_artifact": {
        if (!ctx.identity) return err("read_artifact requires identity context.");
        const { loadArtifact } = await import("./artifactStore.mjs");
        const art = loadArtifact(ctx.identity, input.artifact_id);
        if (!art) return err(`Artifact not found: ${input.artifact_id}`);
        return ok(cap(`# ${art.name} (${art.type})\n\n${art.content}`));
      }
      default:
        return err(`Unknown tool: ${name}`);
    }
  } catch (e) {
    return err(`${name} failed: ${e.message}${e.status ? ` (HTTP ${e.status})` : ""}`);
  }
}

function ok(content) {
  return { ok: true, content };
}
function err(content) {
  return { ok: false, content };
}
