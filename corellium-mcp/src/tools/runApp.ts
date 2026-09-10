import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerRunAppTool(server: McpServer) {
  server.registerTool(
    'run-app',
    {
      title: 'Run App',
      description: `Launch an app on a device by its bundle ID.

      # Agent Notes
      - Required before creating a MATRIX assessment. MATRIX instruments a running
        process, so an app that was installed but never launched gives monitoring nothing
        to attach to. Allow a few seconds after launch before continuing.
      - Requires the in-guest agent; see 'get-app-install-status' for readiness.
      `,
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device to run the app on.'),
        bundleId: z.string().describe('The bundle ID of the app to run (e.g. com.example.app).'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ instanceId, bundleId }: { instanceId: string; bundleId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.agent.apps.run({ instanceId, bundleId });
        return toolSuccess({ success: true });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
