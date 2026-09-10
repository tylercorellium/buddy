import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerClearHooksTool(server: McpServer) {
  server.registerTool(
    'clear-hooks',
    {
      title: 'Clear Hooks',
      description: 'Clear all hypervisor hooks on an instance.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID to clear hooks on. Must be a valid instance ID.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.hooks.clear({ instanceId });
        return toolSuccess({ success: true, message: 'Hooks cleared successfully' });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerCreateHookTool(server: McpServer) {
  server.registerTool(
    'create-hook',
    {
      title: 'Create Hook',
      description: 'Create a new hypervisor hook for the given instance.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID to create the hook on. Must be a valid instance ID.'),
        label: z.string().describe('Hook label.'),
        address: z.string().describe('Memory address to hook.'),
        patch: z.string().describe('Patch code to execute.'),
        patchType: z.enum(['csmfcc', 'csmfvm']).describe('Patch type.'),
        enabled: z.boolean().optional().describe('Whether the hook is active.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (
      {
        instanceId,
        label,
        address,
        patch,
        patchType,
        enabled,
      }: {
        instanceId: string;
        label: string;
        address: string;
        patch: string;
        patchType: 'csmfcc' | 'csmfvm';
        enabled?: boolean;
      },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const hook = await client.hooks.create({ instanceId, label, address, patch, patchType, enabled });
        return toolSuccess(hook);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerDeleteHookTool(server: McpServer) {
  server.registerTool(
    'delete-hook',
    {
      title: 'Delete Hook',
      description: 'Delete the hypervisor hook identified by the given hook ID.',
      inputSchema: z.object({
        hookId: z.string().describe('The hook ID to delete. Must be a valid hook ID.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ hookId }: { hookId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.hooks.delete({ hookId });
        return toolSuccess({ success: true, message: 'Hook deleted successfully' });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerExecuteHooksTool(server: McpServer) {
  server.registerTool(
    'execute-hooks',
    {
      title: 'Execute Hooks',
      description: 'Execute the hypervisor hooks on an instance.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID to execute hooks on. Must be a valid instance ID.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.hooks.execute({ instanceId });
        return toolSuccess({ success: true, message: 'Hooks executed successfully' });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerGetHookTool(server: McpServer) {
  server.registerTool(
    'get-hook',
    {
      title: 'Get Hook',
      description: 'Get a hypervisor hook by its ID.',
      inputSchema: z.object({
        hookId: z.string().describe('The hook ID to retrieve. Must be a valid hook ID.'),
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ hookId }: { hookId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const hook = await client.hooks.get({ hookId });
        return toolSuccess(hook);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerListHooksTool(server: McpServer) {
  server.registerTool(
    'list-hooks',
    {
      title: 'List Hooks',
      description:
        'List the hypervisor hooks for an instance. Returns a paginated envelope; pass limit/offset to page.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID to list hooks for. Must be a valid instance ID.'),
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
        sort: z.enum(['ASC', 'DESC']).optional().describe('Sort order by creation date.'),
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (
      {
        instanceId,
        limit,
        offset,
        sort,
      }: { instanceId: string; limit?: number; offset?: number; sort?: 'ASC' | 'DESC' },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const hooks = await client.hooks.list({ instanceId, limit, offset, sort });
        return toolSuccess(hooks);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerUpdateHookTool(server: McpServer) {
  server.registerTool(
    'update-hook',
    {
      title: 'Update Hook',
      description: 'Update the hypervisor hook identified by the given hook ID.',
      inputSchema: z.object({
        hookId: z.string().describe('The hook ID to update. Must be a valid hook ID.'),
        label: z.string().optional().describe('Hook label.'),
        address: z.string().optional().describe('Memory address to hook.'),
        patch: z.string().optional().describe('Patch code to execute.'),
        patchType: z.enum(['csmfcc', 'csmfvm']).optional().describe('Patch type.'),
        enabled: z.boolean().optional().describe('Whether the hook is active.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (
      {
        hookId,
        label,
        address,
        patch,
        patchType,
        enabled,
      }: {
        hookId: string;
        label?: string;
        address?: string;
        patch?: string;
        patchType?: 'csmfcc' | 'csmfvm';
        enabled?: boolean;
      },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const hook = await client.hooks.update({ hookId, label, address, patch, patchType, enabled });
        return toolSuccess(hook);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
