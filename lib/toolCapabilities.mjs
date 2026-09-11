const MAX_DESCRIPTION_CHARS = 600;
const MAX_PROPERTIES = 30;

const DEVICE_READ_TOOLS = new Set([
  "get_instance_info", "get_console_log", "list_apps", "get_system_prop", "read_file",
  "frida_ps", "list_hooks", "device_screenshot",
]);
const DEVICE_MUTATIONS = new Set([
  "app_action", "write_file", "write_frida_script", "frida_attach", "frida_kill",
  "device_tap", "device_swipe", "device_press_button", "device_type_text",
]);
const KERNEL_TOOLS = new Set([
  "kdebug_attach", "kdebug_detach", "kdebug_status", "kdebug_read_registers",
  "kdebug_write_register", "kdebug_read_memory", "kdebug_write_memory", "kdebug_continue",
  "kdebug_step", "kdebug_interrupt", "kdebug_monitor", "kdebug_set_breakpoint",
  "kdebug_remove_breakpoint", "create_hook",
]);
const KERNEL_READS = new Set(["kdebug_status", "kdebug_read_registers", "kdebug_read_memory"]);
const DESTRUCTIVE_TOOLS = new Set(["create_hook", "kdebug_write_register", "kdebug_write_memory"]);
const ARTIFACT_TOOLS = new Set(["create_artifact", "list_artifacts", "read_artifact"]);
const FOREGROUND_TOOLS = new Set([
  "app_action", "device_tap", "device_swipe", "device_press_button", "device_type_text",
  ...KERNEL_TOOLS,
]);

const EVIDENCE_BY_TOOL = Object.freeze({
  get_instance_info: ["device_metadata"],
  get_console_log: ["console_log"],
  list_apps: ["application_inventory"],
  get_system_prop: ["device_metadata"],
  read_file: ["file_content"],
  frida_ps: ["process_inventory"],
  list_hooks: ["hook_inventory"],
  device_screenshot: ["screenshot"],
  kdebug_status: ["debugger_state"],
  kdebug_read_registers: ["register_state"],
  kdebug_read_memory: ["memory_bytes"],
  create_artifact: ["artifact"],
  list_artifacts: ["artifact_metadata"],
  read_artifact: ["artifact_content"],
});

const LIMITS_BY_TOOL = Object.freeze({
  get_console_log: ["Console text alone does not establish root cause, exploitability, or memory corruption."],
  device_screenshot: ["A screenshot establishes visible UI state only."],
  read_file: ["File content establishes only the bytes returned for the requested path and time."],
  kdebug_read_memory: ["Memory bytes require address, target-state, and interpretation context."],
  create_artifact: ["Artifact creation preserves supplied content; it does not validate that content."],
  list_artifacts: ["Artifact metadata does not establish the truth of artifact content."],
  read_artifact: ["Artifact content is prior evidence, not an independently reproduced observation."],
});

function bounded(value, max = MAX_DESCRIPTION_CHARS) {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function schemaType(schema) {
  if (!schema || typeof schema !== "object") return "unknown";
  if (typeof schema.type === "string") return schema.type;
  if (Array.isArray(schema.type)) return schema.type.join("|");
  if (Array.isArray(schema.enum)) return "enum";
  if (Array.isArray(schema.anyOf)) return "union";
  return "unknown";
}

export function summarizeInputSchema(schema) {
  const source = schema && typeof schema === "object" ? schema : {};
  const required = new Set(Array.isArray(source.required) ? source.required : []);
  return Object.entries(source.properties || {}).slice(0, MAX_PROPERTIES).map(([name, definition]) => ({
    name,
    type: schemaType(definition),
    required: required.has(name),
    ...(Array.isArray(definition?.enum) ? { values: definition.enum.slice(0, 20).map(String) } : {}),
  }));
}

function unknownCapability(tool) {
  return {
    name: bounded(tool?.name, 128) || "unknown_tool",
    description: bounded(tool?.description || tool?.name),
    inputSchema: summarizeInputSchema(tool?.input_schema),
    capabilityTags: ["unknown"],
    sideEffectLevel: "unknown",
    foregroundRequired: true,
    prerequisites: ["Capability metadata must be reviewed before execution."],
    resourceImplications: [{ key: "device:<instance-id>", mode: "exclusive" }],
    evidenceTypes: [],
    evidentiaryLimits: ["Unannotated tool output cannot satisfy an evidence requirement."],
    recoveryRequirements: ["Define recovery or accept irreversibility before approval."],
    annotated: false,
  };
}

export function toolCapability(tool) {
  const name = typeof tool?.name === "string" ? tool.name : "";
  const known = DEVICE_READ_TOOLS.has(name) || DEVICE_MUTATIONS.has(name) || KERNEL_TOOLS.has(name) || ARTIFACT_TOOLS.has(name);
  if (!known) return unknownCapability(tool);

  const kernel = KERNEL_TOOLS.has(name);
  const artifact = ARTIFACT_TOOLS.has(name);
  const destructive = DESTRUCTIVE_TOOLS.has(name);
  const mutating = DEVICE_MUTATIONS.has(name) || (kernel && !KERNEL_READS.has(name)) || name === "create_artifact";
  const capabilityTags = [artifact ? "artifact" : "device"];
  if (kernel) capabilityTags.push("kernel", "debugging", "elevated");
  else if (name.startsWith("frida_") || name === "write_frida_script") capabilityTags.push("instrumentation");
  else if (name.startsWith("device_")) capabilityTags.push("ui");
  else if (["read_file", "write_file"].includes(name)) capabilityTags.push("filesystem");
  else capabilityTags.push("inspection");
  if (mutating) capabilityTags.push("mutation");

  const prerequisites = [];
  if (kernel) prerequisites.push("Dedicated campaign credential", "Attached kernel debugger session and stable device state");
  if (name === "kdebug_attach") prerequisites.splice(1, 1, "Debugger endpoint available; device halt is authorized");
  if (name === "frida_attach") prerequisites.push("Target process identified and running");
  if (name.startsWith("device_") && name !== "device_screenshot") prerequisites.push("Current screenshot or equivalent UI state");

  const recoveryRequirements = [];
  if (kernel) recoveryRequirements.push("Detach or continue the debugger so the device is not left halted.");
  if (name === "write_file") recoveryRequirements.push("Preserve or declare how to restore overwritten content.");
  if (name === "app_action") recoveryRequirements.push("Declare recovery for kill or uninstall actions.");
  if (name === "create_hook") recoveryRequirements.push("Remove or disable the kernel patch and verify device health.");

  return {
    name,
    description: bounded(tool.description || name),
    inputSchema: summarizeInputSchema(tool.input_schema),
    capabilityTags: [...new Set(capabilityTags)],
    sideEffectLevel: destructive ? "destructive" : mutating ? "mutating" : "read_only",
    foregroundRequired: FOREGROUND_TOOLS.has(name),
    prerequisites,
    resourceImplications: [{
      key: artifact ? "artifact-store:<owner>" : "device:<instance-id>",
      mode: FOREGROUND_TOOLS.has(name) || mutating ? "exclusive" : "shared",
    }],
    evidenceTypes: EVIDENCE_BY_TOOL[name] || [],
    evidentiaryLimits: LIMITS_BY_TOOL[name] || (mutating ? ["Tool activity alone is not evidence that the research objective was satisfied."] : []),
    recoveryRequirements,
    annotated: true,
  };
}

export function buildToolCapabilityCatalog(toolDefs = [], { maxTools = 200 } = {}) {
  return (Array.isArray(toolDefs) ? toolDefs : []).slice(0, maxTools).map(toolCapability);
}

export function toolsProducingEvidence(toolDefs, evidenceType) {
  return buildToolCapabilityCatalog(toolDefs)
    .filter((tool) => tool.evidenceTypes.includes(evidenceType))
    .map((tool) => tool.name);
}
