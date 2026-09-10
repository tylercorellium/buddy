import { CorelliumClient } from '@corellium/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCorelliumConfig, getCorelliumClient, getCorelliumConfig, rewriteInstanceCreateOsField } from './client';

describe('createCorelliumConfig', () => {
  it('appends /api to the host', () => {
    const config = createCorelliumConfig('tok', 'https://example.corellium.com');
    expect(config.basePath).toBe('https://example.corellium.com/api');
  });

  it('strips trailing slashes before appending /api', () => {
    const config = createCorelliumConfig('tok', 'https://example.corellium.com/');
    expect(config.basePath).toBe('https://example.corellium.com/api');
  });

  it('carries the token as the bearer accessToken', async () => {
    const config = createCorelliumConfig('secret-token', 'https://x');
    const accessToken = config.accessToken;
    expect(accessToken).toBeDefined();
    await expect(accessToken?.('BearerAuth', [])).resolves.toBe('secret-token');
  });
});

describe('getCorelliumClient', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns a CorelliumClient', () => {
    const client = getCorelliumClient('tok-a', 'https://host-a');
    expect(client).toBeInstanceOf(CorelliumClient);
  });

  it('caches per token+host within the TTL', () => {
    const first = getCorelliumClient('tok-b', 'https://host-b');
    const second = getCorelliumClient('tok-b', 'https://host-b');
    expect(second).toBe(first);
  });

  it('isolates clients across tokens', () => {
    const a = getCorelliumClient('tok-c', 'https://host-c');
    const b = getCorelliumClient('tok-d', 'https://host-c');
    expect(b).not.toBe(a);
  });

  it('isolates clients across hosts', () => {
    const a = getCorelliumClient('tok-e', 'https://host-e1');
    const b = getCorelliumClient('tok-e', 'https://host-e2');
    expect(b).not.toBe(a);
  });

  it('expires cached clients after the TTL', () => {
    const first = getCorelliumClient('tok-f', 'https://host-f');
    vi.advanceTimersByTime(5 * 60 * 1000 + 1);
    const second = getCorelliumClient('tok-f', 'https://host-f');
    expect(second).not.toBe(first);
  });
});

describe('getCorelliumConfig', () => {
  it('caches per token+host', () => {
    const first = getCorelliumConfig('tok-g', 'https://host-g');
    const second = getCorelliumConfig('tok-g', 'https://host-g');
    expect(second).toBe(first);
    expect(first.basePath).toBe('https://host-g/api');
  });
});

describe('rewriteInstanceCreateOsField', () => {
  const url = 'https://host.corellium.com/api/v3/instances';

  it('renames os to osVersion on POST /v3/instances', () => {
    const body = JSON.stringify({ project: 'p', flavor: 'ranchu', os: '15.0.0', osBuild: 'r36 userdebug' });
    const result = rewriteInstanceCreateOsField(url, { method: 'POST', body });
    expect(result).toBeDefined();
    const rewritten = JSON.parse(result?.body as string);
    expect(rewritten).not.toHaveProperty('os');
    expect(rewritten.osVersion).toBe('15.0.0');
    // Every other field is preserved untouched.
    expect(rewritten).toMatchObject({ project: 'p', flavor: 'ranchu', osBuild: 'r36 userdebug' });
  });

  it('matches the endpoint with a trailing slash or query string', () => {
    const body = JSON.stringify({ os: '14.0.0' });
    expect(rewriteInstanceCreateOsField(`${url}/`, { method: 'POST', body })).toBeDefined();
    expect(rewriteInstanceCreateOsField(`${url}?returnAttr=id`, { method: 'POST', body })).toBeDefined();
  });

  it('is case-insensitive on the HTTP method', () => {
    const body = JSON.stringify({ os: '15.0.0' });
    expect(rewriteInstanceCreateOsField(url, { method: 'post', body })).toBeDefined();
  });

  it('leaves non-create endpoints untouched', () => {
    const body = JSON.stringify({ os: '15.0.0' });
    expect(
      rewriteInstanceCreateOsField('https://host/api/v3/instances/abc/start', { method: 'POST', body }),
    ).toBeUndefined();
    expect(rewriteInstanceCreateOsField('https://host/api/v3/projects', { method: 'POST', body })).toBeUndefined();
  });

  it('leaves non-POST requests untouched', () => {
    const body = JSON.stringify({ os: '15.0.0' });
    expect(rewriteInstanceCreateOsField(url, { method: 'GET', body })).toBeUndefined();
  });

  it('is a no-op when os is absent', () => {
    const body = JSON.stringify({ project: 'p', flavor: 'ranchu', osVersion: '15.0.0' });
    expect(rewriteInstanceCreateOsField(url, { method: 'POST', body })).toBeUndefined();
  });

  it('is a no-op when osVersion is already present', () => {
    const body = JSON.stringify({ os: '15.0.0', osVersion: '15.0.0' });
    expect(rewriteInstanceCreateOsField(url, { method: 'POST', body })).toBeUndefined();
  });

  it('is a no-op for a non-string or unparseable body', () => {
    expect(rewriteInstanceCreateOsField(url, { method: 'POST', body: undefined })).toBeUndefined();
    expect(rewriteInstanceCreateOsField(url, { method: 'POST', body: 'not json' })).toBeUndefined();
  });
});

describe('instances.create wiring (middleware is applied to real SDK calls)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('puts osVersion (not os) on the wire for a real client.instances.create call', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify({ id: 'inst-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const client = getCorelliumClient('tok-wire', 'https://host-wire.example.com');
    try {
      await client.instances.create({
        projectId: 'proj',
        name: 'dev',
        flavor: 'ranchu',
        osVersion: '15.0.0',
      });
    } catch {
      // The mock returns a minimal body; response parsing is irrelevant here —
      // we only assert on the request that went out.
    }

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toMatch(/\/v3\/instances$/);
    const sent = JSON.parse(calls[0]?.init.body as string);
    expect(sent).not.toHaveProperty('os');
    expect(sent.osVersion).toBe('15.0.0');
    expect(sent).toMatchObject({ projectId: 'proj', name: 'dev', flavor: 'ranchu' });
  });
});
