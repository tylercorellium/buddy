#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";

const configPath = process.argv[2];
if (!configPath) {
  console.error("usage: ensure-mcp-config.mjs <config-path>");
  process.exit(2);
}

let config = { servers: [] };
if (fs.existsSync(configPath)) {
  try {
    config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (error) {
    console.error(`refusing to replace malformed MCP config ${configPath}: ${error.message}`);
    process.exit(1);
  }
}

if (!config || typeof config !== "object" || Array.isArray(config)) {
  console.error(`refusing to replace invalid MCP config ${configPath}: expected an object`);
  process.exit(1);
}
if (config.servers !== undefined && !Array.isArray(config.servers)) {
  console.error(`refusing to replace invalid MCP config ${configPath}: servers must be an array`);
  process.exit(1);
}

const corellium = {
  name: "corellium",
  transport: "http",
  url: "http://127.0.0.1:3100/mcp",
  forwardAuth: true,
  enabled: true,
};
const servers = config.servers || [];
const existing = servers.find((server) => server?.name === corellium.name);
const merged = { ...(existing || {}), ...corellium };
delete merged.allowScheduledReadOnly;
config.servers = [
  ...servers.filter((server) => server?.name !== corellium.name),
  merged,
];

fs.mkdirSync(path.dirname(configPath), { recursive: true });
const tempPath = `${configPath}.tmp-${process.pid}`;
try {
  fs.writeFileSync(tempPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tempPath, configPath);
} finally {
  try {
    fs.unlinkSync(tempPath);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
