import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerRunMatrixTestTool(server: McpServer) {
  server.registerTool(
    'run-matrix-test',
    {
      title: 'Run Matrix Test',
      description: `
      Run a test on a matrix assessment.
      The assessment monitoring must be stopped before tests can be started.
      You must call the 'stop-assessment-monitoring' tool before calling this tool.
      The assessment ID is the ID of the assessment to run tests on. You can find the assessment ID by calling the 'list-assessments' tool.
      `,
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to assess. Must be a valid instance ID.'),
        assessmentId: z.string().describe('The ID of the assessment to monitor. Must be a valid assessment ID.'),
      },
    },
    async ({ instanceId, assessmentId }: { instanceId: string, assessmentId: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/services/matrix/${instanceId}/assessments/${assessmentId}/test`;
        const response = await axios.post(url, {}, {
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
