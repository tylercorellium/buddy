import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// config.ts resolves MCP_ALLOWED_ORIGINS at module load and mtime-caches the
// clusterEnabled read in module state, so each scenario points MCP_CONFIG_FILE
// at a fresh temp file and re-imports the module.

let tmpDir: string;
let cfgPath: string;

function writeConfig(obj: unknown, mtime?: Date): void {
  fs.writeFileSync(cfgPath, JSON.stringify(obj));
  if (mtime) fs.utimesSync(cfgPath, mtime, mtime);
}

async function loadConfig(): Promise<typeof import('./config.js')> {
  vi.resetModules();
  return import('./config.js');
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-cfg-'));
  cfgPath = path.join(tmpDir, 'corellium-mcp.json');
  process.env.MCP_CONFIG_FILE = cfgPath;
  delete process.env.MCP_CLUSTER_ENABLED;
  delete process.env.MCP_ALLOWED_ORIGINS;
});

afterEach(() => {
  delete process.env.MCP_CONFIG_FILE;
  delete process.env.MCP_CLUSTER_ENABLED;
  delete process.env.MCP_ALLOWED_ORIGINS;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('isClusterEnabled', () => {
  it('is true when clusterEnabled is true', async () => {
    writeConfig({ clusterEnabled: true });
    const { isClusterEnabled } = await loadConfig();
    expect(isClusterEnabled()).toBe(true);
  });

  it('is false when clusterEnabled is false', async () => {
    writeConfig({ clusterEnabled: false });
    const { isClusterEnabled } = await loadConfig();
    expect(isClusterEnabled()).toBe(false);
  });

  it('fails open (true) when the file is missing', async () => {
    // no file written
    const { isClusterEnabled } = await loadConfig();
    expect(isClusterEnabled()).toBe(true);
  });

  it('fails open (true) when the file is malformed', async () => {
    fs.writeFileSync(cfgPath, '{ not valid json');
    const { isClusterEnabled } = await loadConfig();
    expect(isClusterEnabled()).toBe(true);
  });

  it('re-reads live when the file changes on disk (no restart)', async () => {
    // Distinct mtimes force the mtime cache to re-parse; production writes are
    // seconds apart so this only matters for a synthetic same-tick rewrite.
    writeConfig({ clusterEnabled: true }, new Date(2020, 0, 1));
    const { isClusterEnabled } = await loadConfig();
    expect(isClusterEnabled()).toBe(true);

    writeConfig({ clusterEnabled: false }, new Date(2020, 0, 2));
    expect(isClusterEnabled()).toBe(false);

    writeConfig({ clusterEnabled: true }, new Date(2020, 0, 3));
    expect(isClusterEnabled()).toBe(true);
  });

  it('recovers after a transient malformed write', async () => {
    writeConfig({ clusterEnabled: false }, new Date(2020, 0, 1));
    const { isClusterEnabled } = await loadConfig();
    expect(isClusterEnabled()).toBe(false);

    fs.writeFileSync(cfgPath, '{ half-written');
    fs.utimesSync(cfgPath, new Date(2020, 0, 2), new Date(2020, 0, 2));
    expect(isClusterEnabled()).toBe(true); // fail open on malformed

    writeConfig({ clusterEnabled: false }, new Date(2020, 0, 3));
    expect(isClusterEnabled()).toBe(false); // picked up once valid again
  });

  it('honors MCP_CLUSTER_ENABLED=0 over an enabled file', async () => {
    writeConfig({ clusterEnabled: true });
    process.env.MCP_CLUSTER_ENABLED = '0';
    const { isClusterEnabled } = await loadConfig();
    expect(isClusterEnabled()).toBe(false);
  });

  it('honors MCP_CLUSTER_ENABLED=1 over a disabled file', async () => {
    writeConfig({ clusterEnabled: false });
    process.env.MCP_CLUSTER_ENABLED = '1';
    const { isClusterEnabled } = await loadConfig();
    expect(isClusterEnabled()).toBe(true);
  });
});

describe('MCP_ALLOWED_ORIGINS', () => {
  it('is undefined when neither env nor file sets it', async () => {
    writeConfig({ clusterEnabled: true });
    const { MCP_ALLOWED_ORIGINS } = await loadConfig();
    expect(MCP_ALLOWED_ORIGINS).toBeUndefined();
  });

  it('falls back to the file mcpAllowedOrigins', async () => {
    writeConfig({ mcpAllowedOrigins: 'https://ctest-2.corellium.co', clusterEnabled: true });
    const { MCP_ALLOWED_ORIGINS } = await loadConfig();
    expect(MCP_ALLOWED_ORIGINS).toEqual(['https://ctest-2.corellium.co']);
  });

  it('prefers env over the file and splits comma-separated lists', async () => {
    writeConfig({ mcpAllowedOrigins: 'https://from-file.example', clusterEnabled: true });
    process.env.MCP_ALLOWED_ORIGINS = 'https://a.example, https://b.example';
    const { MCP_ALLOWED_ORIGINS } = await loadConfig();
    expect(MCP_ALLOWED_ORIGINS).toEqual(['https://a.example', 'https://b.example']);
  });
});
