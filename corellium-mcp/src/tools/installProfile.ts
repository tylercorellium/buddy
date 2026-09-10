import fs from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra, isHttpRequest } from '../utils/getClientFromExtra';
import { httpFilesystemDisabledError, toolError, toolSuccess } from '../utils/toolResult';

export function registerInstallProfileTool(server: McpServer) {
  server.registerTool(
    'install-profile',
    {
      title: 'Install Profile',
      description: 'Installs an MDM/configuration profile (.mobileconfig) on an iOS device.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the iOS device.'),
        profilePath: z
          .string()
          .describe('Local path to the .mobileconfig profile file to install (server filesystem; stdio mode only).'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ instanceId, profilePath }: { instanceId: string; profilePath: string }, ctx) => {
      // profilePath is read from the server filesystem; over HTTP that is a
      // remote read primitive. Only expose it to the local user in stdio mode.
      if (isHttpRequest(ctx)) {
        return httpFilesystemDisabledError('install-profile');
      }
      try {
        if (!fs.existsSync(profilePath)) {
          return toolError(new Error(`File not found: ${profilePath}`));
        }
        const client = getClientFromExtra(ctx);
        await client.agent.profiles.install({
          instanceId,
          body: await fs.openAsBlob(profilePath),
        });
        return toolSuccess({ success: true });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
