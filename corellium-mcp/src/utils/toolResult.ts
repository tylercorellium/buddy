import { FetchError, RequiredError, ResponseError } from '@corellium/sdk';

interface TextContent {
  type: 'text';
  text: string;
  [key: string]: unknown;
}

export interface ToolResult {
  content: TextContent[];
  isError?: boolean;
  [key: string]: unknown;
}

// Cap on the text payload returned to the client. Console logs and files can be
// multiple megabytes; returning them whole risks blowing the client/model
// context and the transport frame. Oversized text is truncated with a marker.
export const MAX_TEXT_BYTES = 1_000_000; // ~1 MB

/**
 * Truncates text to MAX_TEXT_BYTES (measured in UTF-8 bytes), appending a marker
 * describing how much was dropped. Returns the input unchanged when within cap.
 */
export function capText(text: string): string {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= MAX_TEXT_BYTES) {
    return text;
  }
  const truncated = Buffer.from(text, 'utf8').subarray(0, MAX_TEXT_BYTES).toString('utf8');
  return `${truncated}\n…[truncated: ${bytes} bytes exceeded the ${MAX_TEXT_BYTES}-byte limit]`;
}

/**
 * Wraps a successful API result as MCP text content, capping oversized payloads.
 */
export function toolSuccess(data: unknown): ToolResult {
  return {
    content: [{ type: 'text', text: capText(JSON.stringify(data)) }],
  };
}

/**
 * Standard error for a local-filesystem tool invoked over the HTTP transport,
 * where a client-supplied server-side path would be a remote read/write
 * primitive. These tools are only safe for the single local user in stdio mode.
 */
export function httpFilesystemDisabledError(tool: string): ToolResult {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          error: `${tool} accesses the server's local filesystem and is disabled over the HTTP transport. Use stdio mode (local single-user), where the local path is the caller's own machine.`,
        }),
      },
    ],
  };
}

/**
 * Maps an error to MCP error content with `isError: true`.
 *
 * - ResponseError (non-2xx): includes the HTTP status and the response body.
 * - RequiredError (missing required param): includes the field name.
 * - FetchError / anything else: the error message.
 */
export async function toolError(error: unknown): Promise<ToolResult> {
  let payload: Record<string, unknown>;

  if (error instanceof ResponseError) {
    let details: unknown;
    try {
      const text = await error.response.text();
      try {
        details = JSON.parse(text);
      } catch {
        details = text;
      }
    } catch {
      details = undefined;
    }
    payload = {
      error: `HTTP ${error.response.status} ${error.response.statusText}`.trim(),
      status: error.response.status,
      details,
    };
  } else if (error instanceof RequiredError) {
    payload = { error: error.message, field: error.field };
  } else if (error instanceof FetchError) {
    payload = { error: error.cause.message || error.message };
  } else if (error instanceof Error) {
    payload = { error: error.message };
  } else {
    payload = { error: String(error) };
  }

  console.error('Tool call failed:', payload.error);
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(payload) }],
  };
}
