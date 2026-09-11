import assert from "node:assert/strict";
import test from "node:test";

import { buildToolCapabilityCatalog, summarizeInputSchema, toolCapability, toolsProducingEvidence } from "./toolCapabilities.mjs";

const schema = {
  type: "object",
  properties: { path: { type: "string" }, mode: { type: "string", enum: ["one", "two"] } },
  required: ["path"],
};

test("input schemas become bounded structured summaries", () => {
  assert.deepEqual(summarizeInputSchema(schema), [
    { name: "path", type: "string", required: true },
    { name: "mode", type: "string", required: false, values: ["one", "two"] },
  ]);
});

test("kernel and elevated tools carry conservative impact and recovery metadata", () => {
  const read = toolCapability({ name: "kdebug_read_memory", description: "Read kernel memory.", input_schema: schema });
  assert.ok(read.capabilityTags.includes("kernel"));
  assert.ok(read.capabilityTags.includes("elevated"));
  assert.equal(read.foregroundRequired, true);
  assert.equal(read.sideEffectLevel, "read_only");
  assert.deepEqual(read.evidenceTypes, ["memory_bytes"]);
  assert.ok(read.recoveryRequirements.some((item) => /Detach or continue/.test(item)));

  const write = toolCapability({ name: "kdebug_write_memory", description: "Write kernel memory.", input_schema: schema });
  assert.equal(write.sideEffectLevel, "destructive");
  assert.equal(write.resourceImplications[0].mode, "exclusive");
});

test("unknown tools default to exclusive untrusted capabilities", () => {
  const unknown = toolCapability({ name: "mcp__custom__do_thing", description: "Does a thing.", input_schema: schema });
  assert.equal(unknown.annotated, false);
  assert.equal(unknown.sideEffectLevel, "unknown");
  assert.equal(unknown.foregroundRequired, true);
  assert.equal(unknown.resourceImplications[0].mode, "exclusive");
  assert.deepEqual(unknown.evidenceTypes, []);
  assert.match(unknown.evidentiaryLimits[0], /cannot satisfy an evidence requirement/);
});

test("catalog exposes evidence producers without relying on descriptions", () => {
  const defs = [
    { name: "get_console_log", description: "Logs.", input_schema: {} },
    { name: "device_screenshot", description: "Screen.", input_schema: {} },
  ];
  const catalog = buildToolCapabilityCatalog(defs);
  assert.deepEqual(catalog.map((tool) => tool.evidenceTypes), [["console_log"], ["screenshot"]]);
  assert.deepEqual(catalog.map((tool) => tool.resourceImplications[0].mode), ["shared", "shared"]);
  assert.deepEqual(toolsProducingEvidence(defs, "screenshot"), ["device_screenshot"]);
});
