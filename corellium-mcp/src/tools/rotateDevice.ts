import type { RotateBodyOrientationEnum } from '@corellium/sdk';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerRotateDeviceTool(server: McpServer) {
  server.registerTool(
    'rotate-device',
    {
      title: 'Rotate Device',
      description: 'Rotate the device to a specified orientation.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device to rotate.'),
        orientation: z
          .number()
          .int()
          .min(0)
          .max(3)
          .describe('Rotation: 0=portrait, 1=landscape-left, 2=portrait-upside-down, 3=landscape-right.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId, orientation }: { instanceId: string; orientation: number }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const sdkOrientation: Record<number, RotateBodyOrientationEnum> = {
          0: 1,
          1: 3,
          2: 2,
          3: 4,
        };
        await client.instances.rotate({ instanceId, orientation: sdkOrientation[orientation] });
        return toolSuccess({ success: true });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
