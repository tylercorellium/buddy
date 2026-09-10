import type { InstanceBootOptions, PatchInstanceBody } from '@corellium/sdk';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerUpdateDeviceTool(server: McpServer) {
  server.registerTool(
    'update-device',
    {
      title: 'Update Device',
      description: 'Update device properties such as name or boot options.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device to update.'),
        name: z.string().optional().describe('New name for the device.'),
        bootOptions: z
          .record(z.string(), z.unknown())
          .optional()
          .describe('Boot options object (e.g. { wifiMac, ssid0, modelId }).'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (
      { instanceId, name, bootOptions }: { instanceId: string; name?: string; bootOptions?: Record<string, unknown> },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const patchInstanceBody: PatchInstanceBody = {};
        if (name !== undefined) patchInstanceBody.name = name;
        if (bootOptions !== undefined) {
          patchInstanceBody.bootOptions = bootOptions as unknown as InstanceBootOptions;
        }
        const instance = await client.instances.patch({ instanceId, ...patchInstanceBody });
        return toolSuccess(instance);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
