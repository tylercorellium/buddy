import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerStopAssessmentMonitoringTool(server: McpServer) {
  server.registerTool(
    'stop-assessment-monitoring',
    {
      title: 'Stop Assessment Monitoring',
      description: `
      Stop monitoring an assessment.
      The assessment must be created before monitoring can be started.
      The assessment ID is the ID of the assessment to monitor. You can find the assessment ID by calling the 'list-assessments' tool.
      After stopping monitoring, you can get the results of the assessment by calling the 'run-assessment-tests' tool.
      `,
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to assess. Must be a valid instance ID.'),
        assessmentId: z.string().describe('The ID of the assessment to monitor. Must be a valid assessment ID.'),
      },
    },
    async ({ instanceId, assessmentId }: { instanceId: string, assessmentId: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/services/matrix/${instanceId}/assessments/${assessmentId}/stop`;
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
