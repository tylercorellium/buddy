import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerCreateAssessmentTool(server: McpServer) {
  server.registerTool(
    'create-assessment',
    {
      title: 'Create Assessment',
      description: `
      Create a new assessment (a MATRIX report). A device must be created before an assessment can be created.

      # Agent Notes
      - The device must be in a running state and unlocked before an assessment can be created.
      - You can get the device status by calling the 'get-device-status' tool.
      - You can unlock the device by calling the 'unlock-device' tool.
      - The bundle ID is the bundle ID of the app to assess. You can find the bundle ID by calling the 'list-apps' tool.
      - After creating an assessment, you can start monitoring it by calling the 'start-assessment-monitoring' tool.
      - When monitoring an assessment, you can interact with the device to record the user's actions.
      - When you are done, you can stop monitoring the assessment by calling the 'stop-assessment-monitoring' tool.
      - After stopping monitoring, you can get the results of the assessment by calling the 'run-assessment-tests' tool.
      `,
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to assess. Must be a valid instance ID.'),
        bundleId: z.string().describe('The bundle to use for the assessment. Must be a valid bundle ID. E.g. `com.android.egg`.'),
        wordlistId: z
          .string()
          .optional()
          .describe('The wordlist to use for the assessment. If not provided, no wordlist will be used.'),
      },
    },
    async ({ instanceId, bundleId, wordlistId }: { instanceId: string, bundleId: string, wordlistId?: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/services/matrix/${instanceId}/assessments`;
        const form = new FormData();
        form.append("instanceId", instanceId);
        form.append("bundleId", bundleId);
        if (wordlistId) { form.append("wordlistId", wordlistId); }
        const response = await axios.post(url, form, {
          headers: {
            Authorization: `Bearer ${apiKey}`,
          },
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(response.data) }],
        };
      } catch (error: any) {
        console.error(error);
        return {
          content: [{ success: false, type: 'text', text: JSON.stringify({ error: error.message }) }],
        };
      }
    }
  );
}
