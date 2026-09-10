import type { Server } from 'node:http';
import { requireBearerAuth } from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { type McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import express from 'express';
import { verifyAccessToken } from '../auth/tokenVerifier';
import { isClusterEnabled as defaultIsClusterEnabled } from '../config';

interface HttpServerOptions {
  port: number;
  bindHost?: string;
  allowedOrigins?: string[];
  // Evaluated per request so a cluster can be toggled without a restart.
  // Defaults to the mtime-cached file reader in ../config.
  isClusterEnabled?: () => boolean;
}

// Sliding-window per-IP rate limit for /mcp requests.
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 300;

/**
 * Starts the MCP server over Streamable HTTP.
 *
 * Serving is stateless and per-request, which is what protocol revision
 * 2026-07-28 requires: it removed protocol-level sessions and the
 * `Mcp-Session-Id` header entirely. `createMcpHandler` builds a fresh
 * `McpServer` from the factory for each request, so there is no session map,
 * no reconnect bookkeeping, and no idle reaper to bound — a client that
 * connects once and disappears leaves nothing behind.
 *
 * 2025-era clients still work: the default `legacy: 'stateless'` mode answers
 * them per request through the established stateless idiom, and replies to the
 * GET/DELETE session operations they might attempt with `405`. That is why this
 * module no longer registers its own GET or DELETE route.
 *
 * A server that needs cross-call state under this revision mints its own
 * handle and takes it back as an ordinary tool argument (SEP-2567) rather than
 * leaning on a transport session.
 */
export async function startHttpServer(createServer: () => McpServer, options: HttpServerOptions): Promise<Server> {
  const { port, bindHost = '127.0.0.1', allowedOrigins, isClusterEnabled = defaultIsClusterEnabled } = options;
  const app = express();
  app.use(express.json());

  // Turn body-parser JSON syntax errors into a JSON-RPC parse error rather than
  // Express's default HTML error page, so clients get a well-formed response.
  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null });
      return;
    }
    next(err);
  });

  // Origin validation (DNS-rebinding protection): a browser-initiated request
  // carries an Origin header — reject it unless explicitly allowlisted.
  // Non-browser MCP clients send no Origin and pass through.
  //
  // This stays in front of the handler rather than moving into transport
  // options: the per-request transport is constructed inside createMcpHandler,
  // so the allowlist has no constructor to be passed to.
  const originGuard: express.RequestHandler = (req, res, next) => {
    const origin = req.headers.origin;
    if (!origin || allowedOrigins?.includes(origin)) {
      next();
      return;
    }
    res.status(403).json({ error: 'Origin not allowed' });
  };

  // Per-IP sliding-window rate limit.
  const requestLog = new Map<string, number[]>();
  const rateLimit: express.RequestHandler = (req, res, next) => {
    const ip = req.ip ?? 'unknown';
    const now = Date.now();
    const windowStart = now - RATE_LIMIT_WINDOW_MS;
    const timestamps = (requestLog.get(ip) ?? []).filter((t) => t > windowStart);
    if (timestamps.length >= RATE_LIMIT_MAX_REQUESTS) {
      res.status(429).json({ error: 'Too many requests' });
      return;
    }
    timestamps.push(now);
    requestLog.set(ip, timestamps);
    // Drop stale IPs so the map doesn't grow unbounded
    if (requestLog.size > 10000) {
      for (const [key, ts] of requestLog) {
        if (!ts.some((t) => t > windowStart)) {
          requestLog.delete(key);
        }
      }
    }
    next();
  };

  // Per-cluster kill switch. Checked live (before auth) so disabling a cluster
  // takes effect on in-flight traffic without a restart, and an unauthenticated
  // probe learns the cluster is off rather than being asked for a token. 403
  // (not 503) signals a deliberate operator disable, so clients don't retry.
  const clusterGate: express.RequestHandler = (_req, res, next) => {
    if (isClusterEnabled()) {
      next();
      return;
    }
    res.status(403).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Corellium MCP is disabled by the cluster administrator' },
      id: null,
    });
  };

  // Bearer auth middleware — validates Corellium API tokens. Attaches AuthInfo
  // to req.auth, which toNodeHandler forwards as the handler's authInfo and the
  // transport surfaces to tool handlers as ctx.http.authInfo.
  const bearerAuth = requireBearerAuth({ verifier: { verifyAccessToken } });
  const mcpMiddleware = [clusterGate, originGuard, rateLimit, bearerAuth];

  // Health check — no auth required. Reports the live cluster flag. There is no
  // longer a session count to report: serving is stateless per request.
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', clusterEnabled: isClusterEnabled() });
  });

  const mcpHandler = createMcpHandler(createServer, {
    onerror: (error) => {
      console.error('MCP handler error:', error.message);
    },
  });
  const nodeMcpHandler = toNodeHandler(mcpHandler, {
    onerror: (error) => {
      console.error('MCP adapter error:', error.message);
    },
  });

  // One route for every method: the handler classifies the request era itself
  // and answers legacy session verbs with 405.
  //
  // req.body is passed explicitly. express.json() has already consumed the
  // request stream, and the adapter ignores a function third argument (Express's
  // next), so mounting it bare would leave it re-reading a drained stream.
  app.all('/mcp', ...mcpMiddleware, (req: express.Request, res: express.Response) => {
    void nodeMcpHandler(req, res, req.body);
  });

  return await new Promise<Server>((resolve, reject) => {
    const httpServer = app.listen(port, bindHost, () => {
      console.error(`Corellium MCP server listening on http://${bindHost}:${port}/mcp`);
      resolve(httpServer);
    });
    httpServer.on('error', reject);
  });
}
