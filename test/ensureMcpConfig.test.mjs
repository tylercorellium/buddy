import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "ensure-mcp-config.mjs");

test("ensure-mcp-config enables bundled Corellium MCP without replacing custom config", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-ensure-mcp-"));
  const configPath = path.join(dir, "mcp-servers.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      custom: "preserved",
      servers: [
        { name: "other", transport: "stdio", enabled: false },
        {
          name: "corellium",
          headers: { "X-Custom": "preserved" },
          allowScheduledReadOnly: true,
        },
      ],
    })
  );

  try {
    execFileSync(process.execPath, [SCRIPT, configPath]);
    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
    assert.equal(config.custom, "preserved");
    assert.equal(config.servers.filter((server) => server.name === "corellium").length, 1);
    assert.deepEqual(config.servers.find((server) => server.name === "other"), {
      name: "other",
      transport: "stdio",
      enabled: false,
    });
    assert.deepEqual(config.servers.find((server) => server.name === "corellium"), {
      name: "corellium",
      headers: { "X-Custom": "preserved" },
      transport: "http",
      url: "http://127.0.0.1:3100/mcp",
      forwardAuth: true,
      enabled: true,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("example config documents the bundled Corellium connection", () => {
  const example = JSON.parse(fs.readFileSync(path.join(ROOT, "mcp-servers.example.json"), "utf8"));
  const corellium = example.servers.find((server) => server.name === "corellium");
  assert.deepEqual({
    transport: corellium.transport,
    url: corellium.url,
    forwardAuth: corellium.forwardAuth,
    enabled: corellium.enabled,
  }, {
    transport: "http",
    url: "http://127.0.0.1:3100/mcp",
    forwardAuth: true,
    enabled: true,
  });
  assert.equal(Object.hasOwn(corellium, "allowScheduledReadOnly"), false);
});
