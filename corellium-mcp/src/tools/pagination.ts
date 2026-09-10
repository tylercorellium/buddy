import { z } from 'zod';

/**
 * Shared input-schema fields for tools that call a v3 list endpoint. The v3 API
 * returns paginated envelopes ({ results, count, total, limit, offset, hasMore });
 * exposing limit/offset lets callers page past the first result set.
 */
export const paginationSchema = {
  limit: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Maximum number of results to return (server default applies if omitted).'),
  offset: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Number of results to skip, for paging past the first page.'),
};

/**
 * `paginationSchema` pre-wrapped, for tools whose entire input is the pagination
 * pair. SDK v2 deprecates a raw shape as `inputSchema` in favour of a Standard
 * Schema object; a shape reached through a variable cannot be auto-wrapped at
 * the call site, so it is wrapped once here. Tools that add their own fields
 * keep spreading the raw `paginationSchema` into their own `z.object({ … })`.
 */
export const paginationInputSchema = z.object(paginationSchema);

export interface PaginationArgs {
  limit?: number;
  offset?: number;
}
