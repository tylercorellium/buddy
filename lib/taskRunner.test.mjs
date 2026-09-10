import test from "node:test";
import assert from "node:assert/strict";

import { dispatchToolUses } from "./anthropic.mjs";
import { TaskRunner, normalizeTaskResult, taskNeedsExclusiveDevice } from "./taskRunner.mjs";

const READ = { name: "read_file", description: "Read a device file." };
const WRITE = { name: "write_file", description: "Write a device file." };

function base(overrides = {}) {
  return {
    apiKey: "key",
    model: "model",
    campaignObjective: "Inspect target",
    task: { key: "inspect", title: "Inspect", instructions: "Read the target.", allowedTools: ["read_file"] },
    instanceSummary: "Device one",
    allToolDefs: [READ, WRITE],
    dispatch: async () => ({ ok: true, content: "value" }),
    ...overrides,
  };
}

test("task runner grants only the explicit task tools plus complete_task", async () => {
  let seen;
  const runner = new TaskRunner({
    runModel: async (options) => {
      seen = options;
      const complete = options.tools.find((tool) => tool.name === "complete_task");
      assert.ok(complete);
      await options.dispatch("complete_task", {
        summary: "Found the target",
        findings: ["Target exists"],
        artifacts: [{ id: "artifact-1", type: "file" }],
      });
      return [{ role: "assistant", content: [{ type: "text", text: "done" }] }];
    },
  });
  const output = await runner.run(base());
  assert.deepEqual(seen.tools.map((tool) => tool.name), ["read_file", "complete_task"]);
  assert.equal(output.result.summary, "Found the target");
  assert.deepEqual(output.result.findings, ["Target exists"]);
});

test("complete_task suppresses sibling and later device tool calls", async () => {
  const calls = [];
  const runner = new TaskRunner({
    runModel: async (options) => {
      assert.equal(options.terminalToolName, "complete_task");
      // Model-loop terminal semantics dispatch only complete_task from a mixed
      // response. The dispatch guard independently rejects later calls.
      await options.dispatch("complete_task", { summary: "done", findings: [], artifacts: [] });
      const later = await options.dispatch("write_file", { path: "/a", content: "bad" });
      assert.equal(later.ok, false);
      return [];
    },
  });
  const output = await runner.run(base({
    task: { key: "mutate", title: "Mutate", instructions: "x", allowedTools: ["write_file"] },
    dispatch: async (name) => { calls.push(name); return { ok: true, content: "ok" }; },
  }));
  assert.equal(output.result.summary, "done");
  assert.deepEqual(calls, []);
});

test("model-loop terminal tool suppresses sibling calls in the same response", async () => {
  const calls = [];
  const events = [];
  const output = await dispatchToolUses([
    { id: "write", name: "write_file", input: { path: "/a", content: "bad" } },
    { id: "done", name: "complete_task", input: { summary: "done" } },
  ], {
    terminalToolName: "complete_task",
    dispatch: async (name) => { calls.push(name); return { ok: true, content: "ok" }; },
    onEvent: (event) => events.push(event),
  });
  assert.deepEqual(calls, ["complete_task"]);
  assert.equal(output.terminalSucceeded, true);
  assert.equal(output.toolResults[0].is_error, true);
  assert.match(output.toolResults[0].content, /not executed/);
  assert.equal(events.filter((event) => event.type === "tool_result").length, 2);
});

test("task runner rejects unavailable planned tools before model execution", async () => {
  let called = false;
  const runner = new TaskRunner({ runModel: async () => { called = true; return []; } });
  await assert.rejects(runner.run(base({
    task: { key: "bad", instructions: "x", allowedTools: ["missing_tool"] },
  })), /unavailable tool.*missing_tool/i);
  assert.equal(called, false);
});

test("read calls are memoized and mutation invalidates the cache", async () => {
  const calls = [];
  const runner = new TaskRunner({
    runModel: async (options) => {
      await options.dispatch("read_file", { path: "/a" });
      await options.dispatch("read_file", { path: "/a" });
      await options.dispatch("write_file", { path: "/a", content: "new" });
      await options.dispatch("read_file", { path: "/a" });
      await options.dispatch("complete_task", { summary: "done", findings: [], artifacts: [] });
      return [];
    },
  });
  await runner.run(base({
    task: { key: "mutate", title: "Mutate", instructions: "x", allowedTools: ["read_file", "write_file"] },
    dispatch: async (name, input) => {
      calls.push({ name, input });
      return { ok: true, content: "ok" };
    },
  }));
  assert.deepEqual(calls.map((call) => call.name), ["read_file", "write_file", "read_file"]);
});

test("natural model exit persists final text as structured fallback", async () => {
  const events = [];
  const runner = new TaskRunner({
    runModel: async (options) => {
      options.onEvent({ type: "usage", usage: { input_tokens: 4, output_tokens: 2 } });
      return [{ role: "assistant", content: [{ type: "text", text: "Inconclusive but device is online." }] }];
    },
  });
  const output = await runner.run(base({ onEvent: (event) => events.push(event) }));
  assert.equal(output.result.summary, "Inconclusive but device is online.");
  assert.equal(output.usage.total, 6);
  assert.ok(events.some((event) => event.type === "task_result" && event.fallback));
});

test("structured results are validated and bounded", () => {
  assert.throws(() => normalizeTaskResult({ findings: [], artifacts: [] }), /summary/);
  const output = normalizeTaskResult({
    summary: " summary ",
    findings: Array.from({ length: 120 }, (_, index) => `fact-${index}`),
    artifacts: [null, { id: "a", unexpected: "discarded" }, "path"],
  });
  assert.equal(output.summary, "summary");
  assert.equal(output.findings.length, 100);
  assert.deepEqual(output.artifacts, [{ id: "a" }, "path"]);
});

test("foreground and debugger grants require exclusive device resources", () => {
  assert.equal(taskNeedsExclusiveDevice(["read_file"]), false);
  assert.equal(taskNeedsExclusiveDevice(["device_tap"]), true);
  assert.equal(taskNeedsExclusiveDevice(["kdebug_read_memory"]), true);
});
