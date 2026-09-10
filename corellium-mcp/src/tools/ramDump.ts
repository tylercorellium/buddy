import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerStartRamDumpTool(server: McpServer) {
  server.registerTool(
    'start-ram-dump',
    {
      title: 'Start RAM Dump',
      description: 'Start a RAM dump for an instance.',
      inputSchema: z.object({
        instanceId: z.string().describe('Instance identifier.'),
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
        const result = await client.ramDump.start({ instanceId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerPreauthorizeRamDumpTool(server: McpServer) {
  server.registerTool(
    'preauthorize-ram-dump',
    {
      title: 'Preauthorize RAM Dump',
      description: 'Preauthorize a RAM dump download for an instance.',
      inputSchema: z.object({
        instanceId: z.string().describe('Instance identifier.'),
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
        const result = await client.ramDump.preauthorize({ instanceId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerClearRamDumpTool(server: McpServer) {
  server.registerTool(
    'clear-ram-dump',
    {
      title: 'Clear RAM Dump',
      description: 'Clear the RAM dump for an instance.',
      inputSchema: z.object({
        instanceId: z.string().describe('Instance identifier.'),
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
        await client.ramDump.clear({ instanceId });
        return toolSuccess({ success: true, message: 'RAM dump cleared successfully' });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
