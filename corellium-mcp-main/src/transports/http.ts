import express from 'express';
import { randomUUID } from 'crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { verifyAccessToken } from '../auth/tokenVerifier';

interface HttpServerOptions {
  port: number;
  allowedOrigins?: string[];
}

/**
 * Starts the MCP server with StreamableHTTP transport.
 * Each authenticated session gets its own transport and McpServer instance.
 */
export async function startHttpServer(
  createServer: () => McpServer,
  options: HttpServerOptions
): Promise<void> {
  const { port, allowedOrigins } = options;
  const app = express();
  app.use(express.json());

  // Map of sessionId → transport (for reconnects)
  const transports = new Map<string, StreamableHTTPServerTransport>();

  // Bearer auth middleware — validates Corellium API tokens
  const authMiddleware = requireBearerAuth({ verifier: { verifyAccessToken } });

  // Health check — no auth required
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', sessions: transports.size });
  });

  // MCP POST — initialize new session or handle existing
  app.post('/mcp', authMiddleware, async (req, res) => {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;

    try {
      if (sessionId && transports.has(sessionId)) {
        // Existing session
        await transports.get(sessionId)!.handleRequest(req, res, req.body);
        return;
      }

      if (!sessionId && isInitializeRequest(req.body)) {
        // New session
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (sid) => {
            transports.set(sid, transport);
          },
          allowedOrigins,
          enableDnsRebindingProtection: !!allowedOrigins?.length,
        });

        transport.onclose = () => {
          if (transport.sessionId) {
            transports.delete(transport.sessionId);
          }
        };

        const server = createServer();
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      }

      res.status(400).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Bad Request: provide mcp-session-id or send initialize' },
        id: null,
      });
    } catch (err: any) {
      console.error('MCP request error:', err.message);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  });

  // MCP GET — SSE stream for an existing session
  app.get('/mcp', authMiddleware, async (req, res) => {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    if (!sessionId || !transports.has(sessionId)) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    await transports.get(sessionId)!.handleRequest(req, res);
  });

  // MCP DELETE — terminate session
  app.delete('/mcp', authMiddleware, async (req, res) => {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    if (sessionId && transports.has(sessionId)) {
      await transports.get(sessionId)!.handleRequest(req, res);
    } else {
      res.status(404).json({ error: 'Session not found' });
    }
  });

  await new Promise<void>((resolve, reject) => {
    const httpServer = app.listen(port, () => {
      console.error(`Corellium MCP server listening on http://0.0.0.0:${port}/mcp`);
      resolve();
    });
    httpServer.on('error', reject);
  });
}
