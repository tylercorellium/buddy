import type { GpiosState } from '@corellium/sdk';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

// A single named GPIO bank definition, matching the SDK GpioStateDefinition:
// `bitCount` is the number of bits per member, `banks` is an array of banks,
// each an array of bit values.
const gpioStateDefinition = z
  .object({
    bitCount: z.number().describe('Count of bits in members of this bank.'),
    banks: z.array(z.array(z.number())).describe('Bits for each bank of this name, as an array of arrays.'),
  })
  .describe('State of one named GPIO group.');

export function registerSetGpioTool(server: McpServer) {
  server.registerTool(
    'set-gpio',
    {
      title: 'Set GPIO',
      description:
        'Sets GPIO pin values on a device. `gpios` maps a GPIO group name (e.g. "led", "button", "switch") to its state ({ bitCount, banks }). Call get-peripherals first to discover the groups a device exposes.',
      inputSchema: z.object({
        instanceId: z.string(),
        gpios: z
          .record(z.string(), gpioStateDefinition)
          .describe('Map of GPIO group name → { bitCount, banks }, e.g. { "led": { "bitCount": 1, "banks": [[1]] } }.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (
      { instanceId, gpios }: { instanceId: string; gpios: Record<string, { bitCount: number; banks: number[][] }> },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.instances.setGpios({
          instanceId,
          ...(gpios as unknown as GpiosState),
        });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
