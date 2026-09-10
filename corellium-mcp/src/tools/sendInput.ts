import type { InstanceInputBody } from '@corellium/sdk';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerSendInputTool(server: McpServer) {
  server.registerTool(
    'send-input',
    {
      title: 'Send Input',
      description: `Send input events to a device (touch, keyboard, or button events).

      # Agent Notes
      - Coordinates in 'position' are NORMALIZED to 0..1 relative to the screen, not
        pixels, so a script survives a resolution change but not a layout change.
      - Events are applied in order and consume real time: 'wait' delays before an event
        and 'duration' holds it. Budget at least the sum of all waits and durations before
        expecting the sequence to have finished, and size any client timeout accordingly.
      - A tap is a press and a release: emit an event with buttons ["finger"] and a
        position, then an event with buttons [] at the same position. A single press with
        no release leaves the finger down.
      - Requires the in-guest agent; see 'get-app-install-status' for readiness.
      - This is how a MATRIX assessment gets findings. Between 'start-assessment-monitoring'
        and 'stop-assessment-monitoring', drive the flows you want assessed (log in,
        navigate, submit). Monitoring an idle app yields an empty report.
      `,
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device to send input to.'),
        events: z
          .array(z.record(z.string(), z.unknown()))
          .describe(
            'Array of input events. Each event can be a touch event ({buttons:["finger"], position:[[x,y]], wait:0}), keyboard event ({text:"hello"}), or button event ({buttons:["homeButton"]}).',
          ),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ instanceId, events }: { instanceId: string; events: Record<string, unknown>[] }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.instances.sendInput({
          instanceId,
          instanceInputBody: events as unknown as InstanceInputBody[],
        });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
