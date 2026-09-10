import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerGetKernelPanicsTool(server: McpServer) {
  server.registerTool(
    'get-kernel-panics',
    {
      title: 'Get Kernel Panics',
      description: 'Returns kernel panic logs from the device.',
      inputSchema: z.object({
        instanceId: z.string(),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const panics = await client.instances.getPanics({ instanceId });
        return toolSuccess(panics);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
