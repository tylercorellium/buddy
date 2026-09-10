import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerGetDeviceStatusTool(server: McpServer) {
  server.registerTool(
    'get-device-status',
    {
      title: 'Get Device Status',
      description: `Get the status of the device.

      # Agent Notes
      - Returns a bare status string (e.g. "on", "off", "creating"), not an object.
      - "on" means the VM is running. It does NOT mean the in-guest agent is accepting
        traffic, which can lag by minutes on a freshly created device. Agent-backed tools
        (upload-file, install-app, run-app, send-input, unlock-device) fail with
        500/502/503/504 during that window. Poll 'get-app-install-status' as the readiness
        gate, and retry those statuses instead of treating them as the call failing.
      `,
      inputSchema: z.object({
        instanceId: z
          .string()
          .describe('The instance ID of the device to get the status of. Must be a valid instance ID.'),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const state = await client.instances.getState({ instanceId });
        return toolSuccess(state);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
