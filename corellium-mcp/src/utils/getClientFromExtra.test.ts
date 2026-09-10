import { CorelliumClient } from '@corellium/sdk';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../config', () => ({
  CORELLIUM_API_KEY: '',
  CORELLIUM_API_HOST: '',
}));

import { getClientFromExtra, getConfigFromExtra } from './getClientFromExtra';

// SDK v2 nests the authenticated principal under ctx.http. The bearer-auth
// middleware attaches AuthInfo to req.auth and the transport surfaces it here.
const authExtra = {
  http: { authInfo: { token: 'user-token', clientId: 'user-1', scopes: [] } },
};

// The pre-v2 shape, kept as a regression guard: ToolExtra deliberately has no
// index signature, so a top-level authInfo must fail to compile rather than
// read as undefined and silently fall back to the server's global API key.
const legacyAuthExtra = {
  authInfo: { token: 'user-token', clientId: 'user-1', scopes: [] },
};

describe('getClientFromExtra', () => {
  it('returns a CorelliumClient for an HTTP-mode auth token', () => {
    expect(getClientFromExtra(authExtra)).toBeInstanceOf(CorelliumClient);
  });

  it('throws without auth context when env vars are unset', () => {
    expect(() => getClientFromExtra(undefined)).toThrow(/No authentication context/);
  });

  it('does not silently accept the pre-v2 top-level authInfo shape', () => {
    // @ts-expect-error - the v1 shape must not satisfy ToolExtra. If this stops
    // erroring, the index signature is back and a stale ctx read would compile.
    expect(() => getClientFromExtra(legacyAuthExtra)).toThrow(/No authentication context/);
  });
});

describe('getConfigFromExtra', () => {
  it('returns a Configuration with the default host basePath in HTTP mode', () => {
    expect(getConfigFromExtra(authExtra).basePath).toBe('http://localhost:1111/api');
  });

  it('throws without auth context when env vars are unset', () => {
    expect(() => getConfigFromExtra(undefined)).toThrow(/No authentication context/);
  });
});
