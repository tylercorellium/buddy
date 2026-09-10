import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpServer } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it } from 'vitest';
import { startHttpServer } from './http';

// createServer is only invoked on a valid initialize request; every test here
// is stopped at the cluster gate or bearer auth first, so it is never called.
const createServer = (() => {
  throw new Error('createServer should not be reached in these tests');
}) as unknown as () => McpServer;

let server: Server | undefined;

async function start(isClusterEnabled: () => boolean): Promise<string> {
  server = await startHttpServer(createServer, { port: 0, isClusterEnabled });
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

function initializeBody(): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'initialize', id: 1 }),
  };
}

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
  }
});

describe('cluster gate', () => {
  it('/health returns 200 and clusterEnabled:true when enabled', async () => {
    const base = await start(() => true);
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok', clusterEnabled: true });
  });

  it('/health returns 200 and clusterEnabled:false when disabled', async () => {
    const base = await start(() => false);
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok', clusterEnabled: false });
  });

  it('POST /mcp returns a 403 JSON-RPC error when disabled (before auth)', async () => {
    const base = await start(() => false);
    // No Authorization header: proves the gate rejects before bearer auth.
    const res = await fetch(`${base}/mcp`, initializeBody());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Corellium MCP is disabled by the cluster administrator' },
      id: null,
    });
  });

  it('POST /mcp clears the gate when enabled and reaches auth (401)', async () => {
    const base = await start(() => true);
    const res = await fetch(`${base}/mcp`, initializeBody());
    expect(res.status).toBe(401);
  });

  it('evaluates the predicate per request (live toggle, no restart)', async () => {
    let enabled = true;
    server = await startHttpServer(createServer, { port: 0, isClusterEnabled: () => enabled });
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    expect(await (await fetch(`${base}/health`)).json()).toMatchObject({ clusterEnabled: true });
    expect((await fetch(`${base}/mcp`, initializeBody())).status).toBe(401); // past the gate

    enabled = false;
    expect(await (await fetch(`${base}/health`)).json()).toMatchObject({ clusterEnabled: false });
    expect((await fetch(`${base}/mcp`, initializeBody())).status).toBe(403); // gated off
  });
});
