import { createHash } from 'crypto';
import { Corellium, type Agent } from '@corellium/corellium-api';

// Cached on-device agent connections, keyed by (token, endpoint, instanceId).
//
// The `@corellium/corellium-api` Agent is a stateful websocket to the device's
// on-VM agent — establishing it (connect + ready()) is expensive, so we reuse
// it across tool calls. buddy forwards a fresh per-user bearer token on every
// request; the short TTL means we rebuild with the latest token well before any
// real token expiry matters, while back-to-back calls in a single chat reuse
// the warm connection.

interface CachedAgent {
  corellium: Corellium;
  agent: Agent;
  createdAt: number;
}

const cache = new Map<string, CachedAgent>();
const TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 50;

function cacheKey(token: string, endpoint: string, instanceId: string): string {
  return createHash('sha256').update(`${token}|${endpoint}|${instanceId}`).digest('hex').slice(0, 24);
}

// The SDK's getToken() uses a supplied token verbatim (no username/password
// login round-trip) as long as its expiration is more than 15 minutes out. We
// stamp a 1-hour synthetic expiration; the per-call cache rebuild keeps the
// actual forwarded token current.
function buildClient(token: string, endpoint: string): Corellium {
  return new Corellium({
    endpoint,
    token: { token, expiration: new Date(Date.now() + 60 * 60 * 1000) },
  });
}

function prune(now: number) {
  if (cache.size <= MAX_ENTRIES) return;
  for (const [k, v] of cache) {
    if (now - v.createdAt >= TTL_MS) {
      try {
        v.agent.disconnect();
      } catch {
        /* best effort */
      }
      cache.delete(k);
    }
  }
}

/** Get a connected, ready agent for the given device, building one if needed. */
export async function getAgent(token: string, endpoint: string, instanceId: string): Promise<Agent> {
  const key = cacheKey(token, endpoint, instanceId);
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.createdAt < TTL_MS) return hit.agent;

  const corellium = buildClient(token, endpoint);
  const instance = await corellium.getInstance(instanceId);
  const agent = await instance.agent();
  await agent.ready();
  cache.set(key, { corellium, agent, createdAt: now });
  prune(now);
  return agent;
}

/** Drop a cached agent (e.g. after a dropped websocket) so the next call rebuilds. */
export function dropAgent(token: string, endpoint: string, instanceId: string): void {
  const key = cacheKey(token, endpoint, instanceId);
  const hit = cache.get(key);
  if (!hit) return;
  try {
    hit.agent.disconnect();
  } catch {
    /* best effort */
  }
  cache.delete(key);
}
