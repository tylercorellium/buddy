import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  McpServer,
  PROTOCOL_VERSION_META_KEY,
} from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MCP_CACHE_HINTS } from '../config';

// Bearer auth calls the coordinator through coordinatorFetch; stub it so the
// token verifies without network. Must be hoisted above the import of ./http.
const fetchMock = vi.fn();
vi.mock('../utils/tls', () => ({
  coordinatorFetch: (...args: unknown[]) => fetchMock(...args),
}));

import { startHttpServer } from './http';

const TOKEN = 'caller-token';

// The revision createMcpHandler's modern path serves. Deliberately a literal:
// the SDK's exported LATEST_PROTOCOL_VERSION is '2025-11-25' and
// SUPPORTED_PROTOCOL_VERSIONS lists only 2024/2025 revisions — those constants
// describe the legacy era, not this one, and using them here yields
// "Unsupported protocol version".
const PROTOCOL_REVISION = '2026-07-28';

/**
 * A server exposing one tool that reports the token the request was
 * authenticated with. That is the assertion target: v2 moved the principal to
 * ctx.http.authInfo, and reading the pre-v2 location would silently yield the
 * server's global key instead of this caller's token.
 */
function createServer(): McpServer {
  // Built with the real cache hints so the assertions below cover the shipped
  // values, not a copy of them.
  const server = new McpServer({ name: 'test-server', version: '0.0.0' }, { cacheHints: MCP_CACHE_HINTS });
  server.registerTool(
    'whoami',
    { title: 'Who am I', description: 'Echoes the authenticated caller token.' },
    // No inputSchema, so v2 hands the handler a single context argument.
    async (ctx) => ({
      content: [{ type: 'text' as const, text: String(ctx.http?.authInfo?.token) }],
    }),
  );
  return server;
}

let server: Server | undefined;
let baseUrl = '';

beforeEach(async () => {
  fetchMock.mockReset();
  // Any number of verifications may happen across a test.
  fetchMock.mockResolvedValue(new Response('[]', { status: 200, headers: { 'x-user-id': 'u-1' } }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  process.env.CORELLIUM_API_HOST = 'https://example.test';
  server = await startHttpServer(createServer, { port: 0, isClusterEnabled: () => true });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterEach(async () => {
  delete process.env.CORELLIUM_API_HOST;
  if (server) {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
  }
});

/**
 * A 2026-07-28 request. There is no initialize handshake any more, so every
 * request carries its own envelope: the protocol version and the client
 * capabilities are both mandatory (the server rejects the request with -32602
 * if either is absent), and clientInfo is sent as the spec recommends.
 */
function modernRpc(method: string, params: Record<string, unknown> = {}, name?: string) {
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${TOKEN}`,
      // SEP-2243: a modern POST must declare its method in a header, and the
      // server rejects a request whose header and body disagree (-32020). This
      // lets an intermediary route without parsing the body.
      'mcp-method': method,
      ...(name ? { 'mcp-name': name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: PROTOCOL_REVISION,
          [CLIENT_CAPABILITIES_META_KEY]: {},
          [CLIENT_INFO_META_KEY]: { name: 'http-mcp-test', version: '0.0.0' },
        },
      },
    }),
  } satisfies RequestInit;
}

describe('stateless MCP serving', () => {
  it('serves tools/list for a 2026-07-28 request', async () => {
    const res = await fetch(`${baseUrl}/mcp`, modernRpc('tools/list'));
    const raw = await res.text();
    // Pass the body as the assertion message so a rejection reports why.
    expect(res.status, raw).toBe(200);
    const body = JSON.parse(raw);
    // Proves the express.json()-parsed body actually reaches the handler. If it
    // were re-reading the already-drained stream, there would be no result here.
    expect(body.result?.tools?.map((t: { name: string }) => t.name)).toContain('whoami');
  });

  it('surfaces the calling token to tools as ctx.http.authInfo', async () => {
    const res = await fetch(`${baseUrl}/mcp`, modernRpc('tools/call', { name: 'whoami', arguments: {} }, 'whoami'));
    const raw = await res.text();
    expect(res.status, raw).toBe(200);
    const body = JSON.parse(raw);
    expect(body.result?.content?.[0]?.text).toBe(TOKEN);
  });

  it('advertises the configured cache hints on tools/list (SEP-2549)', async () => {
    const res = await fetch(`${baseUrl}/mcp`, modernRpc('tools/list'));
    const raw = await res.text();
    expect(res.status, raw).toBe(200);
    const body = JSON.parse(raw);
    // Without cacheHints these would be the conservative defaults (0 / private),
    // so asserting the configured values is what proves the wiring.
    expect(body.result?.ttlMs).toBe(MCP_CACHE_HINTS['tools/list']?.ttlMs);
    expect(body.result?.cacheScope).toBe('public');
    expect(body.result?.ttlMs).toBeGreaterThan(0);
  });

  it('rejects an unauthenticated request with 401', async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
  });
});

describe('subscriptions/listen', () => {
  // 2026-07-28 replaced the GET stream with a long-lived subscriptions/listen
  // POST response. The RPC is implemented entirely by the SDK; this server
  // registers no listChanged capability and publishes no change events, because
  // its tool list is fixed at startup. These tests exist to prove the transport
  // wiring serves it, and in particular that the Node adapter streams a
  // response rather than only returning single JSON bodies.
  it('opens an event stream for a valid subscription filter', async () => {
    const controller = new AbortController();
    try {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${TOKEN}`,
          'mcp-method': 'subscriptions/listen',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'subscriptions/listen',
          params: {
            notifications: { toolsListChanged: true },
            _meta: {
              [PROTOCOL_VERSION_META_KEY]: PROTOCOL_REVISION,
              [CLIENT_CAPABILITIES_META_KEY]: {},
              [CLIENT_INFO_META_KEY]: { name: 'http-mcp-test', version: '0.0.0' },
            },
          },
        }),
        signal: controller.signal,
      });
      expect(res.status).toBe(200);
      // The stream stays open, so assert on headers and never read to completion.
      expect(res.headers.get('content-type')).toContain('text/event-stream');
    } finally {
      controller.abort();
    }
  });

  it('rejects a malformed subscription filter with -32602', async () => {
    const res = await fetch(`${baseUrl}/mcp`, modernRpc('subscriptions/listen', { notifications: 'not-a-filter' }));
    const raw = await res.text();
    const body = JSON.parse(raw);
    expect(body.error?.code, raw).toBe(-32602);
  });
});

describe('legacy session verbs', () => {
  // 2026-07-28 removed protocol sessions, so there is no GET stream to resume
  // and no session to DELETE. Stateless serving answers both with 405 rather
  // than this module routing them itself.
  it('answers GET /mcp with 405', async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'GET',
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(405);
  });

  it('answers DELETE /mcp with 405', async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(405);
  });
});
