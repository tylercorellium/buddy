import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';
import fs from 'fs';

export function registerDownloadMatrixTestResultsTool(server: McpServer) {
  server.registerTool(
    'download-matrix-test-results',
    {
      title: 'Download Matrix Test Results',
      description: `
      Download the results of a matrix test.
      The assessment tests must be completed before results can be downloaded.
      You must call the 'run-matrix-test' tool before calling this tool.
      The assessment ID is the ID of the assessment to retrieve results from. You can find the assessment ID by calling the 'list-assessments' tool.
      `,
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to assess. Must be a valid instance ID.'),
        assessmentId: z.string().describe('The ID of the assessment to retrieve results from. Must be a valid assessment ID.'),
      },
    },
    async ({ instanceId, assessmentId }: { instanceId: string, assessmentId: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/services/matrix/${instanceId}/assessments/${assessmentId}/download?format=json`;
        const response = await axios.get(url, {
          headers: {
            Authorization: `Bearer ${apiKey}`,
          },
        });
        const resultsDir = `${global.__basedir}/../matrix_results`;
        if (!fs.existsSync(resultsDir)) {
          fs.mkdirSync(resultsDir, { recursive: true });
        }
        const file = fs.createWriteStream(`${resultsDir}/${assessmentId}.json`);
        file.write(JSON.stringify(response.data));
        file.end();
        file.close();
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
