import { FetchError, RequiredError, ResponseError } from '@corellium/sdk';
import { describe, expect, it, vi } from 'vitest';
import { capText, httpFilesystemDisabledError, MAX_TEXT_BYTES, toolError, toolSuccess } from './toolResult';

vi.spyOn(console, 'error').mockImplementation(() => {});

describe('toolSuccess', () => {
  it('wraps data as JSON text content without isError', () => {
    const result = toolSuccess({ id: 'abc', state: 'on' });
    expect(result.isError).toBeUndefined();
    expect(result.content).toEqual([{ type: 'text', text: '{"id":"abc","state":"on"}' }]);
  });

  it('caps oversized payloads', () => {
    const big = { blob: 'x'.repeat(MAX_TEXT_BYTES + 1000) };
    const result = toolSuccess(big);
    expect(result.content[0].text).toContain('[truncated:');
    expect(Buffer.byteLength(result.content[0].text, 'utf8')).toBeLessThan(MAX_TEXT_BYTES + 200);
  });
});

describe('capText', () => {
  it('returns text unchanged when within the cap', () => {
    expect(capText('short')).toBe('short');
  });

  it('truncates and annotates text over the cap', () => {
    const out = capText('a'.repeat(MAX_TEXT_BYTES + 500));
    expect(out).toContain('[truncated:');
    expect(out.startsWith('a'.repeat(1000))).toBe(true);
  });
});

describe('httpFilesystemDisabledError', () => {
  it('returns an isError result naming the tool and pointing at stdio mode', () => {
    const result = httpFilesystemDisabledError('download-pcap');
    expect(result.isError).toBe(true);
    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toContain('download-pcap');
    expect(payload.error).toContain('stdio');
  });
});

describe('toolError', () => {
  it('maps ResponseError with a JSON body to status + parsed details', async () => {
    const response = new Response(JSON.stringify({ error: 'nope' }), {
      status: 404,
      statusText: 'Not Found',
    });
    const result = await toolError(new ResponseError(response, 'Response returned an error code'));

    expect(result.isError).toBe(true);
    const payload = JSON.parse(result.content[0].text);
    expect(payload.status).toBe(404);
    expect(payload.error).toBe('HTTP 404 Not Found');
    expect(payload.details).toEqual({ error: 'nope' });
  });

  it('maps ResponseError with a non-JSON body to raw text details', async () => {
    const response = new Response('plain failure', { status: 500, statusText: 'Internal Server Error' });
    const result = await toolError(new ResponseError(response));

    const payload = JSON.parse(result.content[0].text);
    expect(payload.status).toBe(500);
    expect(payload.details).toBe('plain failure');
  });

  it('maps RequiredError to the missing field', async () => {
    const result = await toolError(new RequiredError('instanceId', 'instanceId is required'));

    expect(result.isError).toBe(true);
    const payload = JSON.parse(result.content[0].text);
    expect(payload.field).toBe('instanceId');
    expect(payload.error).toBe('instanceId is required');
  });

  it('maps FetchError to the underlying cause message', async () => {
    const result = await toolError(new FetchError(new Error('ECONNREFUSED'), 'fetch failed'));

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('ECONNREFUSED');
  });

  it('maps plain Errors to their message', async () => {
    const result = await toolError(new Error('boom'));

    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual({ error: 'boom' });
  });

  it('stringifies non-Error throwables', async () => {
    const result = await toolError('string failure');

    expect(JSON.parse(result.content[0].text)).toEqual({ error: 'string failure' });
  });
});
