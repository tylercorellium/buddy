import test from "node:test";
import assert from "node:assert/strict";

import { applyTaskGraphPatch, validateTaskGraph } from "./campaignGraph.mjs";

function task(key, overrides = {}) {
  return {
    key,
    title: key,
    instructions: `Perform ${key}`,
    allowedTools: ["read_file"],
    dependencies: [],
    resources: [],
    ...overrides,
  };
}

test("normalizes a valid DAG and infers device resource modes", () => {
  const result = validateTaskGraph([
    task("inspect"),
    task("interact", {
      allowedTools: ["device_tap"],
      dependencies: ["inspect"],
      resources: [{ key: "device:vm-1", mode: "shared" }],
    }),
  ], { instanceId: "vm-1", knownTools: ["read_file", "device_tap"] });

  assert.equal(result.valid, true);
  assert.deepEqual(result.order, ["inspect", "interact"]);
  assert.deepEqual(result.tasks[0].resources, [{ key: "device:vm-1", mode: "shared" }]);
  assert.deepEqual(result.tasks[1].resources, [{ key: "device:vm-1", mode: "exclusive" }]);
});

test("rejects cycles, missing dependencies, duplicate keys, and unknown tools", () => {
  const result = validateTaskGraph([
    task("a", { dependencies: ["b"], allowedTools: ["missing"] }),
    task("a"),
    task("b", { dependencies: ["a", "gone"] }),
  ], { knownTools: ["read_file"] });

  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.code === "task_duplicate"));
  assert.ok(result.errors.some((error) => error.code === "unknown_tool"));
  assert.ok(result.errors.some((error) => error.code === "missing_dependency"));
  assert.ok(result.errors.some((error) => error.code === "cycle"));
});

test("rejects active dependencies on excluded tasks", () => {
  const result = validateTaskGraph([
    task("discarded", { status: "rejected" }),
    task("active", { dependencies: ["discarded"] }),
  ]);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.code === "excluded_dependency"));
});

test("checkpoint patches cannot rewrite completed work", () => {
  assert.throws(
    () => applyTaskGraphPatch([task("done", { status: "succeeded" })], {
      update: [{ key: "done", title: "rewritten" }],
    }),
    (error) => error.code === "IMMUTABLE_TASK"
  );

  const result = applyTaskGraphPatch([task("next", { status: "pending" })], {
    update: [{ key: "next", title: "updated" }],
    add: [task("later", { dependencies: ["next"] })],
  });
  assert.equal(result.valid, true);
  assert.deepEqual(result.order, ["next", "later"]);
});
