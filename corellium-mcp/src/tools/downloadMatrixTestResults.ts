import fs from 'node:fs';
import { V3DownloadReportFormatEnum } from '@corellium/sdk';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra, isHttpRequest } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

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
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device to assess. Must be a valid instance ID.'),
        assessmentId: z
          .string()
          .describe('The ID of the assessment to retrieve results from. Must be a valid assessment ID.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId, assessmentId }: { instanceId: string; assessmentId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const report = await client.matrix.assessments.downloadReport({
          instanceId,
          assessmentId,
          format: V3DownloadReportFormatEnum.Json,
        });
        /*
         * `downloadReport` is declared `Promise<string>` but returns a parsed object for
         * format: Json. The generated client picks JSONApiResponse whenever the server
         * answers with content-type: application/json, so `.value()` has already parsed
         * it; the declared type is wrong rather than the runtime being surprising.
         *
         * Serialize before writing. Passing the object straight to writeFileSync throws
         * `The "data" argument must be of type string or an instance of Buffer,
         * TypedArray, or DataView. Received an instance of Object`, which failed the last
         * step of an otherwise complete MATRIX assessment — the whole run wasted on the
         * download.
         */
        const reportText = typeof report === 'string' ? report : JSON.stringify(report);
        // The report is always returned in the tool result. Also cache it to the
        // server's local results dir in stdio (local) mode; skip the disk write
        // over HTTP, where the server filesystem is not the caller's machine.
        if (!isHttpRequest(ctx)) {
          const resultsDir = `${global.__basedir}/../matrix_results`;
          if (!fs.existsSync(resultsDir)) {
            fs.mkdirSync(resultsDir, { recursive: true });
          }
          fs.writeFileSync(`${resultsDir}/${assessmentId}.json`, reportText);
        }
        return toolSuccess(report);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
