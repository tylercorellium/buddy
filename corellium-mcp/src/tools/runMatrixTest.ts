import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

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
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device to assess. Must be a valid instance ID.'),
        assessmentId: z.string().describe('The ID of the assessment to monitor. Must be a valid assessment ID.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ instanceId, assessmentId }: { instanceId: string; assessmentId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.matrix.assessments.runTests({ instanceId, assessmentId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
